use crate::{
    http::{self, AppState, Code},
    identity,
    policy::Viewer,
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query, State, rejection::JsonRejection},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use convs_core::ids::RequestId;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

type Tx = Transaction<'static, Postgres>;
type Result<T> = std::result::Result<T, Code>;
fn db(_: sqlx::Error) -> Code {
    Code::Unavailable
}
fn result(value: Result<Value>, id: RequestId) -> Response {
    value
        .map(|v| Json(v).into_response())
        .unwrap_or_else(|e| http::error(e, id, None))
}
fn input<T: for<'a> Deserialize<'a>>(
    body: std::result::Result<Json<Value>, JsonRejection>,
) -> Result<T> {
    serde_json::from_value(body.map_err(|_| Code::InvalidValue)?.0).map_err(|_| Code::InvalidValue)
}
fn pair(a: Uuid, b: Uuid) -> (Uuid, Uuid) {
    if a < b { (a, b) } else { (b, a) }
}
async fn lock_pair(tx: &mut Tx, viewer: Viewer, target: Uuid) -> Result<Uuid> {
    let (actor, _) = identity::member(viewer)?;
    if actor == target {
        return Err(Code::InvalidValue);
    }
    // All pair mutations take the two account locks in the same order.
    let ids:Vec<Uuid>=sqlx::query_scalar("SELECT id FROM convs.accounts WHERE id IN ($1,$2) AND verified_at IS NOT NULL ORDER BY id FOR UPDATE")
        .bind(actor).bind(target).fetch_all(&mut **tx).await.map_err(db)?;
    if ids.len() != 2 {
        return Err(Code::NotFound);
    }
    identity::active_session(tx, viewer, false).await?;
    Ok(actor)
}
async fn bump(tx: &mut Tx, a: Uuid, b: Uuid) -> Result<()> {
    sqlx::query("UPDATE convs.accounts SET policy_revision=policy_revision+1 WHERE id IN ($1,$2)")
        .bind(a)
        .bind(b)
        .execute(&mut **tx)
        .await
        .map_err(db)?;
    Ok(())
}
#[derive(sqlx::FromRow)]
struct PairState {
    requested_by: Option<Uuid>,
    accepted: Option<bool>,
    following: bool,
    muted: bool,
    blocked: bool,
    blocked_by_other: bool,
}
impl PairState {
    fn relation(&self, actor: Uuid) -> &'static str {
        if self.accepted == Some(true) {
            "friends"
        } else if self.requested_by == Some(actor) {
            "outgoing"
        } else if self.requested_by.is_some() {
            "incoming"
        } else {
            "none"
        }
    }
    fn value(&self, actor: Uuid) -> Result<Value> {
        if self.blocked_by_other && !self.blocked {
            return Err(Code::NotFound);
        }
        Ok(
            json!({"relationship":if self.blocked{"none"}else{self.relation(actor)},"following":!self.blocked&&self.following,"muted":!self.blocked&&self.muted,"blocked":self.blocked}),
        )
    }
}
async fn state(tx: &mut Tx, a: Uuid, b: Uuid) -> Result<PairState> {
    sqlx::query_as("SELECT f.requested_by,f.accepted, EXISTS(SELECT 1 FROM convs.follows WHERE actor_id=$1 AND target_id=$2) following, EXISTS(SELECT 1 FROM convs.mutes WHERE actor_id=$1 AND target_id=$2) muted, EXISTS(SELECT 1 FROM convs.blocks WHERE actor_id=$1 AND target_id=$2) blocked, EXISTS(SELECT 1 FROM convs.blocks WHERE actor_id=$2 AND target_id=$1) blocked_by_other FROM convs.accounts t LEFT JOIN convs.friendships f ON f.low_id=least($1,$2) AND f.high_id=greatest($1,$2) WHERE t.id=$2 AND t.verified_at IS NOT NULL")
        .bind(a).bind(b).fetch_optional(&mut **tx).await.map_err(db)?.ok_or(Code::NotFound)
}
async fn remove_memberships(tx: &mut Tx, a: Uuid, b: Uuid) -> Result<()> {
    sqlx::query("DELETE FROM convs.friend_list_members m USING convs.friend_lists l WHERE m.list_id=l.id AND ((l.owner_id=$1 AND m.member_id=$2) OR (l.owner_id=$2 AND m.member_id=$1))")
        .bind(a).bind(b).execute(&mut **tx).await.map_err(db)?;
    Ok(())
}
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Action {
    Request,
    Accept,
    Decline,
    Cancel,
    Remove,
    Follow,
    Unfollow,
    Block,
    Unblock,
    Mute,
    Unmute,
    Dismiss,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    action: Action,
    #[serde(default)]
    follow: bool,
}
async fn apply(tx: &mut Tx, actor: Uuid, target: Uuid, change: Change) -> Result<Value> {
    use Action::*;
    let before = state(tx, actor, target).await?;
    if change.follow && !matches!(change.action, Request) {
        return Err(Code::InvalidValue);
    }
    if (before.blocked || before.blocked_by_other) && !matches!(change.action, Block | Unblock) {
        return Err(Code::NotFound);
    }
    let (lo, hi) = pair(actor, target);
    let relation = before.relation(actor);
    let controls = if matches!(change.action, Request | Accept | Follow) {
        crate::moderation::new_social_write(tx, actor).await?;
        let available: bool = sqlx::query_scalar("SELECT convs.profile_available($1)")
            .bind(target)
            .fetch_one(&mut **tx)
            .await
            .map_err(db)?;
        if !available {
            return Err(Code::NotFound);
        }
        let controls = crate::moderation::controls(tx).await?;
        if !controls.new_connections_enabled {
            return Err(Code::Denied);
        }
        Some(controls)
    } else {
        None
    };
    match change.action {
        Request => {
            if relation == "none" {
                let count: i64 = sqlx::query_scalar(
                    "SELECT count(*) FROM convs.friendships WHERE requested_by=$1 AND NOT accepted",
                )
                .bind(actor)
                .fetch_one(&mut **tx)
                .await
                .map_err(db)?;
                if count >= i64::from(controls.as_ref().ok_or(Code::Denied)?.pending_requests) {
                    return Err(Code::Conflict);
                }
                sqlx::query(
                    "INSERT INTO convs.friendships(low_id,high_id,requested_by) VALUES($1,$2,$3)",
                )
                .bind(lo)
                .bind(hi)
                .bind(actor)
                .execute(&mut **tx)
                .await
                .map_err(db)?;
            }
            if change.follow {
                add_follow(
                    tx,
                    actor,
                    target,
                    controls.as_ref().ok_or(Code::Denied)?.follows,
                )
                .await?;
            }
        }
        Accept => {
            if relation != "incoming" && relation != "friends" {
                return Err(Code::Conflict);
            }
            sqlx::query(
                "UPDATE convs.friendships SET accepted=true WHERE low_id=$1 AND high_id=$2",
            )
            .bind(lo)
            .bind(hi)
            .execute(&mut **tx)
            .await
            .map_err(db)?;
        }
        Decline | Cancel | Remove => {
            let expected = match change.action {
                Decline => "incoming",
                Cancel => "outgoing",
                _ => "friends",
            };
            if relation != "none" && relation != expected {
                return Err(Code::Conflict);
            }
            if relation == expected {
                sqlx::query("DELETE FROM convs.friendships WHERE low_id=$1 AND high_id=$2")
                    .bind(lo)
                    .bind(hi)
                    .execute(&mut **tx)
                    .await
                    .map_err(db)?;
                if matches!(change.action, Remove) {
                    remove_memberships(tx, actor, target).await?;
                }
            }
        }
        Follow => {
            add_follow(
                tx,
                actor,
                target,
                controls.as_ref().ok_or(Code::Denied)?.follows,
            )
            .await?
        }
        Unfollow => {
            sqlx::query("DELETE FROM convs.follows WHERE actor_id=$1 AND target_id=$2")
                .bind(actor)
                .bind(target)
                .execute(&mut **tx)
                .await
                .map_err(db)?;
        }
        Block => {
            sqlx::query(
                "INSERT INTO convs.blocks(actor_id,target_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
            )
            .bind(actor)
            .bind(target)
            .execute(&mut **tx)
            .await
            .map_err(db)?;
            sqlx::query("DELETE FROM convs.friendships WHERE low_id=$1 AND high_id=$2")
                .bind(lo)
                .bind(hi)
                .execute(&mut **tx)
                .await
                .map_err(db)?;
            sqlx::query("DELETE FROM convs.follows WHERE (actor_id=$1 AND target_id=$2) OR (actor_id=$2 AND target_id=$1)").bind(actor).bind(target).execute(&mut **tx).await.map_err(db)?;
            sqlx::query("DELETE FROM convs.mutes WHERE (actor_id=$1 AND target_id=$2) OR (actor_id=$2 AND target_id=$1)").bind(actor).bind(target).execute(&mut **tx).await.map_err(db)?;
            remove_memberships(tx, actor, target).await?;
        }
        Unblock => {
            sqlx::query("DELETE FROM convs.blocks WHERE actor_id=$1 AND target_id=$2")
                .bind(actor)
                .bind(target)
                .execute(&mut **tx)
                .await
                .map_err(db)?;
        }
        Mute => {
            sqlx::query(
                "INSERT INTO convs.mutes(actor_id,target_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
            )
            .bind(actor)
            .bind(target)
            .execute(&mut **tx)
            .await
            .map_err(db)?;
        }
        Unmute => {
            sqlx::query("DELETE FROM convs.mutes WHERE actor_id=$1 AND target_id=$2")
                .bind(actor)
                .bind(target)
                .execute(&mut **tx)
                .await
                .map_err(db)?;
        }
        Dismiss => {
            sqlx::query("INSERT INTO convs.dismissed_people(actor_id,target_id) VALUES($1,$2) ON CONFLICT DO NOTHING").bind(actor).bind(target).execute(&mut **tx).await.map_err(db)?;
        }
    }
    let policy_changed = match change.action {
        Request => relation == "none",
        Accept => relation == "incoming",
        Decline => relation == "incoming",
        Cancel => relation == "outgoing",
        Remove => relation == "friends",
        Block => !before.blocked,
        Unblock => before.blocked,
        _ => false,
    };
    if policy_changed {
        bump(tx, actor, target).await?;
    }
    // An unblock may leave an incoming block in place. Do not reveal it.
    if matches!(change.action, Unblock) {
        return Ok(json!({"relationship":"none","following":false,"muted":false,"blocked":false}));
    }
    state(tx, actor, target).await?.value(actor)
}
async fn add_follow(tx: &mut Tx, a: Uuid, b: Uuid, limit: i32) -> Result<()> {
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM convs.follows WHERE actor_id=$1 AND target_id=$2)",
    )
    .bind(a)
    .bind(b)
    .fetch_one(&mut **tx)
    .await
    .map_err(db)?;
    if exists {
        return Ok(());
    }
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM convs.follows WHERE actor_id=$1")
        .bind(a)
        .fetch_one(&mut **tx)
        .await
        .map_err(db)?;
    if count >= i64::from(limit) {
        return Err(Code::Conflict);
    }
    sqlx::query(
        "INSERT INTO convs.follows(actor_id,target_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
    )
    .bind(a)
    .bind(b)
    .execute(&mut **tx)
    .await
    .map_err(db)?;
    Ok(())
}
async fn relationship(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    Path(target): Path<Uuid>,
) -> Response {
    result(
        async {
            let (actor, _) = identity::member(viewer)?;
            if actor == target {
                return Err(Code::InvalidValue);
            }
            let mut tx = app.db.begin().await.map_err(db)?;
            identity::active_session(&mut tx, viewer, false).await?;
            let value = state(&mut tx, actor, target).await?.value(actor)?;
            tx.commit().await.map_err(db)?;
            Ok(value)
        }
        .await,
        id,
    )
}
async fn change(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    Path(target): Path<Uuid>,
    body: std::result::Result<Json<Value>, JsonRejection>,
) -> Response {
    result(
        async {
            let change = input(body)?;
            let mut tx = app.db.begin().await.map_err(db)?;
            let actor = lock_pair(&mut tx, viewer, target).await?;
            let value = apply(&mut tx, actor, target, change).await?;
            tx.commit().await.map_err(db)?;
            Ok(value)
        }
        .await,
        id,
    )
}
#[derive(Clone, Copy, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
enum Kind {
    #[default]
    Friends,
    Incoming,
    Outgoing,
    Followers,
    Following,
    Blocked,
    Muted,
    Recommendations,
    Mutual,
}
#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
struct Filter {
    kind: Kind,
    q: String,
    offset: u32,
}
#[derive(sqlx::FromRow, Serialize)]
struct Person {
    id: Uuid,
    handle: String,
    display_name: Option<String>,
}
async fn people(tx: &mut Tx, actor: Uuid, owner: Uuid, filter: Filter) -> Result<Value> {
    if filter.q.len() > 120 || filter.offset > 10000 {
        return Err(Code::InvalidValue);
    }
    if owner != actor || matches!(filter.kind, Kind::Recommendations) {
        crate::moderation::social_read(tx, actor).await?;
    }
    if owner != actor && !matches!(filter.kind, Kind::Friends | Kind::Mutual) {
        return Err(Code::NotFound);
    }
    let kind = match filter.kind {
        Kind::Friends => "friends",
        Kind::Mutual => "mutual",
        Kind::Incoming => "incoming",
        Kind::Outgoing => "outgoing",
        Kind::Followers => "followers",
        Kind::Following => "following",
        Kind::Blocked => "blocked",
        Kind::Muted => "muted",
        Kind::Recommendations => "recommendations",
    };
    let blocked = matches!(filter.kind, Kind::Blocked);
    let mutual = matches!(filter.kind, Kind::Mutual);
    let recommendations = matches!(filter.kind, Kind::Recommendations);
    let sql = "WITH candidates AS (
        SELECT CASE WHEN low_id=$2 THEN high_id ELSE low_id END AS id FROM convs.friendships WHERE (low_id=$2 OR high_id=$2) AND accepted AND $8 IN ('friends','mutual')
        UNION ALL SELECT requested_by FROM convs.friendships WHERE (low_id=$2 OR high_id=$2) AND NOT accepted AND requested_by<>$2 AND $8='incoming'
        UNION ALL SELECT CASE WHEN low_id=$2 THEN high_id ELSE low_id END FROM convs.friendships WHERE (low_id=$2 OR high_id=$2) AND NOT accepted AND requested_by=$2 AND $8='outgoing'
        UNION ALL SELECT actor_id FROM convs.follows WHERE target_id=$2 AND $8='followers'
        UNION ALL SELECT target_id FROM convs.follows WHERE actor_id=$2 AND $8='following'
        UNION ALL SELECT target_id FROM convs.blocks WHERE actor_id=$2 AND $8='blocked'
        UNION ALL SELECT target_id FROM convs.mutes WHERE actor_id=$2 AND $8='muted'
        UNION ALL SELECT account_id FROM convs.profiles WHERE directory_visible AND account_id<>$2 AND $8='recommendations'
    ), projected AS (
       SELECT a.id,a.handle,CASE WHEN NOT $5 AND convs.can_see_field(a.id,$1,'display_name') THEN a.display_name END AS display_name
       FROM candidates c JOIN convs.accounts a ON a.id=c.id
       WHERE a.verified_at IS NOT NULL AND ($5 OR NOT convs.is_blocked(a.id,$1))
       AND ($2=$1 OR (convs.profile_available(a.id) AND convs.can_see_field($2,$1,'friends') AND convs.can_see_field(a.id,$1,'friends') AND NOT convs.is_blocked($2,a.id)))
       AND (NOT $6 OR convs.are_friends(a.id,$1))
       AND (NOT $7 OR (convs.can_see_field(a.id,$1,'display_name') AND NOT EXISTS(SELECT 1 FROM convs.friendships f WHERE f.low_id=least(a.id,$1) AND f.high_id=greatest(a.id,$1)) AND NOT EXISTS(SELECT 1 FROM convs.follows WHERE actor_id=$1 AND target_id=a.id) AND NOT EXISTS(SELECT 1 FROM convs.dismissed_people WHERE actor_id=$1 AND target_id=a.id)))
       ) SELECT id,handle,display_name FROM projected WHERE strpos(lower(coalesce(display_name,'')||' '||handle),lower($3))>0 OR $3=''
       ORDER BY lower(coalesce(display_name,handle)),id LIMIT 51 OFFSET $4";
    if owner != actor {
        let visible: bool = sqlx::query_scalar(
            "SELECT convs.can_see_field($1,$2,'friends') AND NOT convs.is_blocked($1,$2)",
        )
        .bind(owner)
        .bind(actor)
        .fetch_one(&mut **tx)
        .await
        .map_err(db)?;
        if !visible {
            return Err(Code::NotFound);
        }
    }
    let mut items: Vec<Person> = sqlx::query_as(sql)
        .bind(actor)
        .bind(owner)
        .bind(filter.q.trim())
        .bind(i64::from(filter.offset))
        .bind(blocked)
        .bind(mutual)
        .bind(recommendations)
        .bind(kind)
        .fetch_all(&mut **tx)
        .await
        .map_err(db)?;
    let more = items.len() > 50 && filter.offset < 10000;
    items.truncate(50);
    let mut value = json!({"items":items,"next_offset":if more{Some(filter.offset+50)}else{None}});
    if mutual && filter.offset == 0 {
        value["visible_count"] = json!(items.len());
        value["visible_count_exact"] = json!(!more);
    }
    Ok(value)
}
async fn my_people(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    Query(filter): Query<Filter>,
) -> Response {
    result(
        async {
            let (actor, _) = identity::member(viewer)?;
            let mut tx = app.db.begin().await.map_err(db)?;
            identity::active_session(&mut tx, viewer, false).await?;
            let value = people(&mut tx, actor, actor, filter).await?;
            tx.commit().await.map_err(db)?;
            Ok(value)
        }
        .await,
        id,
    )
}
async fn other_people(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    Path(owner): Path<Uuid>,
    Query(filter): Query<Filter>,
) -> Response {
    result(
        async {
            let (actor, _) = identity::member(viewer)?;
            let mut tx = app.db.begin().await.map_err(db)?;
            identity::active_session(&mut tx, viewer, false).await?;
            let value = people(&mut tx, actor, owner, filter).await?;
            tx.commit().await.map_err(db)?;
            Ok(value)
        }
        .await,
        id,
    )
}
#[derive(sqlx::FromRow, Serialize)]
struct FriendList {
    id: Uuid,
    name: String,
}
async fn lists(tx: &mut Tx, owner: Uuid) -> Result<Value> {
    let items: Vec<FriendList> = sqlx::query_as(
        "SELECT id,name FROM convs.friend_lists WHERE owner_id=$1 ORDER BY lower(name),id",
    )
    .bind(owner)
    .fetch_all(&mut **tx)
    .await
    .map_err(db)?;
    Ok(json!({"items":items}))
}
async fn my_lists(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
) -> Response {
    result(
        async {
            let (actor, _) = identity::member(viewer)?;
            let mut tx = app.db.begin().await.map_err(db)?;
            identity::active_session(&mut tx, viewer, false).await?;
            let value = lists(&mut tx, actor).await?;
            tx.commit().await.map_err(db)?;
            Ok(value)
        }
        .await,
        id,
    )
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListName {
    name: String,
}
fn name(value: &str) -> Result<&str> {
    let v = value.trim();
    if v.is_empty() || v.len() > 120 || v.chars().any(char::is_control) {
        Err(Code::InvalidValue)
    } else {
        Ok(v)
    }
}
async fn create_list(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    body: std::result::Result<Json<Value>, JsonRejection>,
) -> Response {
    result(async{let form:ListName=input(body)?;let (actor,_)=identity::member(viewer)?;let mut tx=app.db.begin().await.map_err(db)?;identity::active_session(&mut tx,viewer,false).await?;
        let count:i64=sqlx::query_scalar("SELECT count(*) FROM convs.friend_lists WHERE owner_id=$1").bind(actor).fetch_one(&mut *tx).await.map_err(db)?;if count>=50{return Err(Code::Conflict);}
        let inserted=sqlx::query("INSERT INTO convs.friend_lists(id,owner_id,name) VALUES($1,$2,$3) ON CONFLICT(owner_id,name) DO NOTHING").bind(Uuid::new_v4()).bind(actor).bind(name(&form.name)?).execute(&mut *tx).await.map_err(db)?;
        if inserted.rows_affected()!=1{return Err(Code::Conflict);}
        let value=lists(&mut tx,actor).await?;tx.commit().await.map_err(db)?;Ok(value)}.await,id)
}
async fn owned_list(tx: &mut Tx, actor: Uuid, list: Uuid) -> Result<()> {
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM convs.friend_lists WHERE owner_id=$1 AND id=$2)",
    )
    .bind(actor)
    .bind(list)
    .fetch_one(&mut **tx)
    .await
    .map_err(db)?;
    if !exists {
        return Err(Code::NotFound);
    }
    Ok(())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListChange {
    action: ListAction,
    name: Option<String>,
    member: Option<Uuid>,
}
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum ListAction {
    Rename,
    Delete,
    Add,
    Remove,
}
async fn change_list(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    Path(list): Path<Uuid>,
    body: std::result::Result<Json<Value>, JsonRejection>,
) -> Response {
    result(async{let form:ListChange=input(body)?;let (actor,_)=identity::member(viewer)?;let mut tx=app.db.begin().await.map_err(db)?;
        match (&form.action,form.member,form.name.as_ref()){
            (ListAction::Add|ListAction::Remove,Some(member),None)=>{lock_pair(&mut tx,viewer,member).await?;}
            (ListAction::Rename,None,Some(_))|(ListAction::Delete,None,None)=>{identity::active_session(&mut tx,viewer,false).await?;}
            _=>return Err(Code::InvalidValue),
        }
        owned_list(&mut tx,actor,list).await?;
        match form.action{
            ListAction::Rename=>{
                let new_name=name(form.name.as_deref().ok_or(Code::InvalidValue)?)?;
                let duplicate:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM convs.friend_lists WHERE owner_id=$1 AND name=$2 AND id<>$3)").bind(actor).bind(new_name).bind(list).fetch_one(&mut *tx).await.map_err(db)?;
                if duplicate{return Err(Code::Conflict);}
                sqlx::query("UPDATE convs.friend_lists SET name=$2 WHERE id=$1").bind(list).bind(new_name).execute(&mut *tx).await.map_err(db)?;
            }
            ListAction::Delete=>{
                // The base audience of every list rule is private. Removing its rule cannot broaden access.
                sqlx::query("UPDATE convs.profiles SET audiences=audiences||coalesce((SELECT jsonb_object_agg(substr(key,7),'private'::text) FROM jsonb_each_text(list_rules) WHERE value=$2 AND key LIKE 'field:%'),'{}'::jsonb),interactions=interactions||coalesce((SELECT jsonb_object_agg(substr(key,8),'private'::text) FROM jsonb_each_text(list_rules) WHERE value=$2 AND key LIKE 'action:%'),'{}'::jsonb),list_rules=coalesce((SELECT jsonb_object_agg(key,value) FROM jsonb_each_text(list_rules) WHERE value<>$2),'{}'::jsonb),revision=revision+1 WHERE account_id=$1").bind(actor).bind(list.to_string()).execute(&mut *tx).await.map_err(db)?;
                sqlx::query("DELETE FROM convs.friend_lists WHERE id=$1").bind(list).execute(&mut *tx).await.map_err(db)?;
                bump(&mut tx,actor,actor).await?;
            }
            ListAction::Add|ListAction::Remove=>{
                let member=form.member.ok_or(Code::InvalidValue)?;
                if matches!(form.action,ListAction::Add){
                    let permitted:bool=sqlx::query_scalar("SELECT convs.are_friends($1,$2) AND NOT convs.is_blocked($1,$2)").bind(actor).bind(member).fetch_one(&mut *tx).await.map_err(db)?;
                    if !permitted{return Err(Code::NotFound);}
                    sqlx::query("INSERT INTO convs.friend_list_members(list_id,member_id) VALUES($1,$2) ON CONFLICT DO NOTHING").bind(list).bind(member).execute(&mut *tx).await.map_err(db)?;
                }else{sqlx::query("DELETE FROM convs.friend_list_members WHERE list_id=$1 AND member_id=$2").bind(list).bind(member).execute(&mut *tx).await.map_err(db)?;}
                bump(&mut tx,actor,member).await?;
            }
        }
        let value=lists(&mut tx,actor).await?;tx.commit().await.map_err(db)?;Ok(value)
    }.await,id)
}
async fn list_members(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    Path(list): Path<Uuid>,
    Query(filter): Query<Filter>,
) -> Response {
    result(async{let (actor,_)=identity::member(viewer)?;if filter.offset>10000||filter.q.len()>120{return Err(Code::InvalidValue);}let mut tx=app.db.begin().await.map_err(db)?;identity::active_session(&mut tx,viewer,false).await?;owned_list(&mut tx,actor,list).await?;
        let mut items:Vec<Person>=sqlx::query_as("WITH visible AS (SELECT a.id,a.handle,CASE WHEN convs.can_see_field(a.id,$1,'display_name') THEN a.display_name END AS display_name FROM convs.friend_list_members m JOIN convs.accounts a ON a.id=m.member_id WHERE m.list_id=$2 AND a.verified_at IS NOT NULL AND convs.are_friends(a.id,$1) AND NOT convs.is_blocked(a.id,$1)) SELECT * FROM visible WHERE $3='' OR strpos(lower(coalesce(display_name,'')||' '||handle),lower($3))>0 ORDER BY lower(coalesce(display_name,handle)),id LIMIT 51 OFFSET $4").bind(actor).bind(list).bind(filter.q.trim()).bind(i64::from(filter.offset)).fetch_all(&mut *tx).await.map_err(db)?;
        let more=items.len()>50;items.truncate(50);tx.commit().await.map_err(db)?;Ok(json!({"items":items,"next_offset":if more{Some(filter.offset+50)}else{None}}))}.await,id)
}
pub fn routes(router: Router<AppState>) -> Router<AppState> {
    router
        .route("/api/v1/me/connections", get(my_people))
        .route(
            "/api/v1/me/connections/{target}",
            get(relationship).post(change),
        )
        .route("/api/v1/connections/{owner}", get(other_people))
        .route("/api/v1/me/friend-lists", get(my_lists).post(create_list))
        .route("/api/v1/me/friend-lists/{list}", post(change_list))
        .route("/api/v1/me/friend-lists/{list}/members", get(list_members))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn canonical_pair_and_validation() {
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        assert_eq!(pair(a, b), pair(b, a));
        assert!(name(" ").is_err());
        assert!(name("x\ny").is_err());
        assert_eq!(name(" close ").unwrap(), "close");
    }
}
