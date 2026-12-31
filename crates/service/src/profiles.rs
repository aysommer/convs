use crate::{
    http::{self, AppState, Code},
    identity,
    policy::Viewer,
};
use axum::{
    Extension, Json, Router,
    extract::{OriginalUri, Path, State, rejection::JsonRejection},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use convs_core::ids::RequestId;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use std::collections::BTreeMap;
use uuid::Uuid;

type Result<T> = std::result::Result<T, Code>;
type Tx = Transaction<'static, Postgres>;
fn db(_: sqlx::Error) -> Code {
    Code::Unavailable
}
fn result(value: Result<Value>, id: RequestId) -> Response {
    value
        .map(|v| Json(v).into_response())
        .unwrap_or_else(|e| http::error(e, id, None))
}
pub fn reserved_handle(handle: &str) -> bool {
    matches!(
        handle,
        "admin"
            | "root"
            | "support"
            | "api"
            | "assets"
            | "account"
            | "appearance"
            | "settings"
            | "profile"
            | "profiles"
            | "friends"
            | "connections"
            | "moderation"
            | "staff"
            | "me"
            | "system"
            | "moderator"
            | "help"
            | "login"
            | "signup"
            | "convs"
    )
}
const FIELD_NAMES: [&str; 10] = [
    "display_name",
    "status",
    "biography",
    "city",
    "birthday",
    "education",
    "work",
    "interests",
    "contacts",
    "portrait",
];
const COLLECTION_NAMES: [&str; 3] = ["friends", "albums", "posts"];
const ACTION_NAMES: [&str; 6] = ["write", "comment", "invite", "message", "tag", "call"];
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Audience {
    Private,
    Friends,
    Members,
    Public,
}
#[derive(Clone, Copy, PartialEq, Eq, Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Role {
    Owner,
    Guest,
    Member,
    Friend,
}
fn visible(audience: Audience, role: Role) -> bool {
    role == Role::Owner
        || match audience {
            Audience::Private => false,
            Audience::Friends => role == Role::Friend,
            Audience::Members => matches!(role, Role::Member | Role::Friend),
            Audience::Public => true,
        }
}
#[derive(Clone, Default, Debug, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Fields {
    status: String,
    biography: String,
    city: String,
    birthday: String,
    education: String,
    work: String,
    interests: String,
    contacts: String,
}
impl Fields {
    fn validate(&self) -> Result<()> {
        for (text, max) in [
            (&self.status, 160),
            (&self.biography, 4096),
            (&self.city, 120),
            (&self.education, 512),
            (&self.work, 512),
            (&self.interests, 1024),
            (&self.contacts, 512),
        ] {
            if text.len() > max || text.chars().any(|c| c.is_control() && c != '\n') {
                return Err(Code::InvalidValue);
            }
        }
        if !self.birthday.is_empty() && !valid_date(&self.birthday) {
            return Err(Code::InvalidValue);
        }
        Ok(())
    }
}
fn valid_date(value: &str) -> bool {
    let b = value.as_bytes();
    if b.len() != 10
        || b[4] != b'-'
        || b[7] != b'-'
        || b.iter()
            .enumerate()
            .any(|(i, c)| i != 4 && i != 7 && !c.is_ascii_digit())
    {
        return false;
    }
    let Ok(year) = value[..4].parse::<u32>() else {
        return false;
    };
    let Ok(month) = value[5..7].parse::<u32>() else {
        return false;
    };
    let Ok(day) = value[8..].parse::<u32>() else {
        return false;
    };
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => 0,
    };
    year >= 1900 && day > 0 && day <= days
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Privacy {
    guest_visible: bool,
    directory_visible: bool,
    audiences: BTreeMap<String, Audience>,
    interactions: BTreeMap<String, Audience>,
    #[serde(default)]
    list_rules: BTreeMap<String, Uuid>,
}
impl Privacy {
    fn validate(&self) -> Result<()> {
        if self.audiences.keys().any(|key| {
            !FIELD_NAMES.contains(&key.as_str()) && !COLLECTION_NAMES.contains(&key.as_str())
        }) || self
            .interactions
            .iter()
            .any(|(key, value)| !ACTION_NAMES.contains(&key.as_str()) || *value == Audience::Public)
        {
            return Err(Code::InvalidValue);
        }
        for key in self.list_rules.keys() {
            let valid = if let Some(field) = key.strip_prefix("field:") {
                (FIELD_NAMES.contains(&field) || COLLECTION_NAMES.contains(&field))
                    && self
                        .audiences
                        .get(field)
                        .is_none_or(|a| *a == Audience::Private)
            } else if let Some(action) = key.strip_prefix("action:") {
                ACTION_NAMES.contains(&action)
                    && self
                        .interactions
                        .get(action)
                        .is_none_or(|a| *a == Audience::Private)
            } else {
                false
            };
            if !valid {
                return Err(Code::InvalidValue);
            }
        }
        Ok(())
    }
    async fn validate_lists(&self, tx: &mut Tx, owner: Uuid) -> Result<()> {
        self.validate()?;
        let ids: Vec<Uuid> = self.list_rules.values().copied().collect();
        if !ids.is_empty() {
            let count: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM convs.friend_lists WHERE owner_id=$1 AND id=ANY($2)",
            )
            .bind(owner)
            .bind(&ids)
            .fetch_one(&mut **tx)
            .await
            .map_err(db)?;
            let unique: std::collections::BTreeSet<_> = ids.iter().collect();
            if count as usize != unique.len() {
                return Err(Code::InvalidValue);
            }
        }
        Ok(())
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Preferences {
    theme: Theme,
    message_alerts: bool,
    social_alerts: bool,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Theme {
    Light,
    Dark,
    System,
}
#[derive(sqlx::FromRow)]
struct Stored {
    id: Uuid,
    handle: String,
    display_name: String,
    fields: sqlx::types::Json<Fields>,
    audiences: sqlx::types::Json<BTreeMap<String, Audience>>,
    interactions: sqlx::types::Json<BTreeMap<String, Audience>>,
    guest_visible: bool,
    directory_visible: bool,
    revision: i64,
    settings: sqlx::types::Json<Preferences>,
    settings_revision: i64,
    list_rules: sqlx::types::Json<BTreeMap<String, Uuid>>,
    friend: bool,
    member_rule_keys: Vec<String>,
}
impl Stored {
    fn owner(&self) -> Value {
        json!({"id":self.id,"handle":self.handle,"display_name":self.display_name,"fields":self.fields.0,"revision":self.revision,"privacy":{"guest_visible":self.guest_visible,"directory_visible":self.directory_visible,"audiences":self.audiences.0,"interactions":self.interactions.0,"list_rules":self.list_rules.0}})
    }
    fn project(&self, role: Role) -> Option<Value> {
        if role == Role::Guest && !self.guest_visible {
            return None;
        }
        let allowed = |key: &str| {
            let list_key = format!("field:{key}");
            if role != Role::Owner && self.list_rules.contains_key(&list_key) {
                role == Role::Friend && self.member_rule_keys.contains(&list_key)
            } else {
                visible(*self.audiences.get(key).unwrap_or(&Audience::Private), role)
            }
        };
        let mut projected = serde_json::Map::new();
        if allowed("display_name") {
            projected.insert("display_name".into(), json!(self.display_name));
        }
        let value = serde_json::to_value(&self.fields.0).ok()?;
        for (key, value) in value.as_object()? {
            if allowed(key) && value.as_str().is_some_and(|s| !s.is_empty()) {
                projected.insert(key.clone(), value.clone());
            }
        }
        Some(json!({"id":self.id,"handle":self.handle,"fields":projected}))
    }
}
const BY_ID: &str = "SELECT a.id,a.handle,a.display_name,p.fields,p.audiences,p.interactions,p.guest_visible,p.directory_visible,p.revision,p.settings,p.settings_revision,p.list_rules,false AS friend,ARRAY[]::text[] AS member_rule_keys FROM convs.accounts a JOIN convs.profiles p ON p.account_id=a.id WHERE a.id=$1 AND a.verified_at IS NOT NULL";
const BY_HANDLE: &str = "SELECT a.id,a.handle,a.display_name,p.fields,p.audiences,p.interactions,p.guest_visible,p.directory_visible,p.revision,p.settings,p.settings_revision,p.list_rules,convs.are_friends(a.id,$2::uuid) AS friend,ARRAY(SELECT key FROM jsonb_each_text(p.list_rules) WHERE convs.in_friend_list(a.id,$2::uuid,value)) AS member_rule_keys FROM convs.profile_handles h JOIN convs.accounts a ON a.id=h.account_id JOIN convs.profiles p ON p.account_id=a.id WHERE h.handle=$1 AND a.verified_at IS NOT NULL AND ($2::uuid IS NOT NULL OR p.guest_visible) AND ($2 IS NULL OR NOT convs.is_blocked(a.id,$2)) AND (a.id=$2 OR convs.profile_available(a.id)) AND NOT convs.has_sanction($2,'suspend')";
async fn own(tx: &mut Tx, viewer: Viewer) -> Result<Stored> {
    let (id, _) = identity::member(viewer)?;
    sqlx::query_as(BY_ID)
        .bind(id)
        .fetch_optional(&mut **tx)
        .await
        .map_err(db)?
        .ok_or(Code::NotFound)
}
async fn public(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    Path(handle): Path<String>,
) -> Response {
    result(
        async {
            let handle = identity::handle(&handle).map_err(|_| Code::NotFound)?;
            let stored: Stored = sqlx::query_as(BY_HANDLE)
                .bind(handle)
                .bind(viewer.account().map(|a| a.as_uuid()))
                .fetch_optional(state.db.pool())
                .await
                .map_err(db)?
                .ok_or(Code::NotFound)?;
            let role = if viewer.account().is_some_and(|a| a.as_uuid() == stored.id) {
                Role::Owner
            } else if stored.friend {
                Role::Friend
            } else if viewer.account().is_some() {
                Role::Member
            } else {
                Role::Guest
            };
            stored.project(role).ok_or(Code::NotFound)
        }
        .await,
        id,
    )
}
async fn read(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    OriginalUri(uri): OriginalUri,
) -> Response {
    result(
        async {
            let mut tx = state.db.begin().await.map_err(db)?;
            identity::active_session(&mut tx, viewer, false).await?;
            let stored = own(&mut tx, viewer).await?;
            let value = if uri.path() == "/api/v1/me/settings" {
                json!({"revision":stored.settings_revision,"preferences":stored.settings.0})
            } else {
                stored.owner()
            };
            tx.commit().await.map_err(db)?;
            Ok(value)
        }
        .await,
        id,
    )
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateProfile {
    revision: i64,
    handle: String,
    display_name: String,
    fields: Fields,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdatePrivacy {
    revision: i64,
    privacy: Privacy,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateSettings {
    revision: i64,
    preferences: Preferences,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Preview {
    role: Role,
    privacy: Option<Privacy>,
    list: Option<Uuid>,
}
fn parse<T: for<'a> Deserialize<'a>>(value: Value) -> Result<T> {
    serde_json::from_value(value).map_err(|_| Code::InvalidValue)
}
async fn profile_update(tx: &mut Tx, viewer: Viewer, input: UpdateProfile) -> Result<Value> {
    let stored = own(tx, viewer).await?;
    crate::moderation::new_social_write(tx, stored.id).await?;
    if !crate::moderation::controls(tx).await?.profile_edits_enabled {
        return Err(Code::Denied);
    }
    if stored.revision != input.revision {
        return Err(Code::Conflict);
    }
    input.fields.validate()?;
    let handle = identity::handle(&input.handle)?;
    let name = input.display_name.trim();
    if reserved_handle(&handle) && handle != stored.handle
        || name.is_empty()
        || name.len() > 160
        || name.chars().any(char::is_control)
    {
        return Err(Code::InvalidValue);
    }
    if handle != stored.handle {
        let existing: Option<Uuid> =
            sqlx::query_scalar("SELECT account_id FROM convs.profile_handles WHERE handle=$1")
                .bind(&handle)
                .fetch_optional(&mut **tx)
                .await
                .map_err(db)?;
        if existing.is_some_and(|id| id != stored.id) {
            return Err(Code::Conflict);
        }
        let count: i64 =
            sqlx::query_scalar("SELECT count(*) FROM convs.profile_handles WHERE account_id=$1")
                .bind(stored.id)
                .fetch_one(&mut **tx)
                .await
                .map_err(db)?;
        if count >= 20 && existing.is_none() {
            return Err(Code::Conflict);
        }
        sqlx::query("INSERT INTO convs.profile_handles(handle,account_id) VALUES($1,$2) ON CONFLICT DO NOTHING").bind(&handle).bind(stored.id).execute(&mut **tx).await.map_err(db)?;
        let owner: Option<Uuid> =
            sqlx::query_scalar("SELECT account_id FROM convs.profile_handles WHERE handle=$1")
                .bind(&handle)
                .fetch_optional(&mut **tx)
                .await
                .map_err(db)?;
        if owner != Some(stored.id) {
            return Err(Code::Conflict);
        }
    }
    sqlx::query("UPDATE convs.accounts SET handle=$2,display_name=$3,policy_revision=policy_revision+1 WHERE id=$1").bind(stored.id).bind(handle).bind(name).execute(&mut **tx).await.map_err(db)?;
    sqlx::query("UPDATE convs.profiles SET fields=$2,revision=revision+1 WHERE account_id=$1 AND revision=$3").bind(stored.id).bind(sqlx::types::Json(input.fields)).bind(input.revision).execute(&mut **tx).await.map_err(db)?;
    Ok(own(tx, viewer).await?.owner())
}
async fn privacy_update(tx: &mut Tx, viewer: Viewer, input: UpdatePrivacy) -> Result<Value> {
    let stored = own(tx, viewer).await?;
    if stored.revision != input.revision {
        return Err(Code::Conflict);
    }
    input.privacy.validate_lists(tx, stored.id).await?;
    sqlx::query("UPDATE convs.profiles SET audiences=$2,interactions=$3,guest_visible=$4,directory_visible=$5,revision=revision+1,list_rules=$7 WHERE account_id=$1 AND revision=$6").bind(stored.id).bind(sqlx::types::Json(input.privacy.audiences)).bind(sqlx::types::Json(input.privacy.interactions)).bind(input.privacy.guest_visible).bind(input.privacy.directory_visible).bind(input.revision).bind(sqlx::types::Json(input.privacy.list_rules)).execute(&mut **tx).await.map_err(db)?;
    sqlx::query("UPDATE convs.accounts SET policy_revision=policy_revision+1 WHERE id=$1")
        .bind(stored.id)
        .execute(&mut **tx)
        .await
        .map_err(db)?;
    Ok(own(tx, viewer).await?.owner())
}
async fn settings_update(tx: &mut Tx, viewer: Viewer, input: UpdateSettings) -> Result<Value> {
    let stored = own(tx, viewer).await?;
    if stored.settings_revision != input.revision {
        return Err(Code::Conflict);
    }
    sqlx::query("UPDATE convs.profiles SET settings=$2,settings_revision=settings_revision+1 WHERE account_id=$1 AND settings_revision=$3").bind(stored.id).bind(sqlx::types::Json(input.preferences)).bind(input.revision).execute(&mut **tx).await.map_err(db)?;
    let stored = own(tx, viewer).await?;
    Ok(json!({"revision":stored.settings_revision,"preferences":stored.settings.0}))
}
async fn mutate(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    OriginalUri(uri): OriginalUri,
    body: std::result::Result<Json<Value>, JsonRejection>,
) -> Response {
    result(
        async {
            let Json(body) = body.map_err(|_| Code::InvalidValue)?;
            let mut tx = state.db.begin().await.map_err(db)?;
            identity::active_session(&mut tx, viewer, false).await?;
            let value = match uri.path() {
                "/api/v1/me/profile" => profile_update(&mut tx, viewer, parse(body)?).await?,
                "/api/v1/me/privacy" => privacy_update(&mut tx, viewer, parse(body)?).await?,
                "/api/v1/me/settings" => settings_update(&mut tx, viewer, parse(body)?).await?,
                "/api/v1/me/privacy/preview" => {
                    let preview: Preview = parse(body)?;
                    if preview.role == Role::Owner {
                        return Err(Code::InvalidValue);
                    }
                    let mut stored = own(&mut tx, viewer).await?;
                    if let Some(list)=preview.list {
                        if preview.role!=Role::Friend{return Err(Code::InvalidValue);}
                        let exists:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM convs.friend_lists WHERE owner_id=$1 AND id=$2)").bind(stored.id).bind(list).fetch_one(&mut *tx).await.map_err(db)?;
                        if !exists{return Err(Code::InvalidValue);}
                    }
                    stored.member_rule_keys=stored.list_rules.0.iter().filter(|(_,id)|Some(**id)==preview.list).map(|(key,_)|key.clone()).collect();
                    let available:bool=sqlx::query_scalar("SELECT convs.profile_available($1)").bind(stored.id).fetch_one(&mut *tx).await.map_err(db)?;
                    let current = if available{stored.project(preview.role)}else{None};
                    if let Some(privacy) = preview.privacy {
                        privacy.validate_lists(&mut tx,stored.id).await?;
                        stored.guest_visible = privacy.guest_visible;
                        stored.directory_visible = privacy.directory_visible;
                        stored.audiences = sqlx::types::Json(privacy.audiences);
                        stored.interactions = sqlx::types::Json(privacy.interactions);
                        stored.list_rules = sqlx::types::Json(privacy.list_rules);
                        stored.member_rule_keys=stored.list_rules.0.iter().filter(|(_,id)|Some(**id)==preview.list).map(|(key,_)|key.clone()).collect();
                    }
                    json!({"current":current,"profile":if available{stored.project(preview.role)}else{None}})
                }
                _ => return Err(Code::NotFound),
            };
            tx.commit().await.map_err(db)?;
            Ok(value)
        }
        .await,
        id,
    )
}
pub fn routes(router: Router<AppState>) -> Router<AppState> {
    router
        .route("/api/v1/profiles/{handle}", get(public))
        .route("/api/v1/me/profile", get(read).patch(mutate))
        .route("/api/v1/me/privacy", get(read).patch(mutate))
        .route("/api/v1/me/privacy/preview", post(mutate))
        .route("/api/v1/me/settings", get(read).patch(mutate))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn default_privacy_and_dates() {
        assert!(!visible(Audience::Private, Role::Guest));
        assert!(!visible(Audience::Friends, Role::Member));
        assert!(visible(Audience::Friends, Role::Friend));
        assert!(valid_date("2000-02-29"));
        assert!(!valid_date("2001-02-29"));
        assert!(!valid_date("💡2020-01"));
        assert!(!valid_date("2020-13-01"));
        assert!(reserved_handle("admin"));
    }
}
