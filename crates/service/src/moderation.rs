use crate::{
    db::Db,
    http::{self, AppState, Code},
    identity,
    policy::Viewer,
    request,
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
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;
type Tx = Transaction<'static, Postgres>;
type Result<T> = std::result::Result<T, Code>;
fn db(_: sqlx::Error) -> Code {
    Code::Unavailable
}
fn response(v: Result<Value>, id: RequestId) -> Response {
    v.map(|v| Json(v).into_response())
        .unwrap_or_else(|e| http::error(e, id, None))
}
fn parse<T: for<'a> Deserialize<'a>>(
    body: std::result::Result<Json<Value>, JsonRejection>,
) -> Result<T> {
    serde_json::from_value(body.map_err(|_| Code::InvalidValue)?.0).map_err(|_| Code::InvalidValue)
}
fn bounded(text: &str, max: usize) -> Result<&str> {
    let v = text.trim();
    if v.is_empty() || v.len() > max || v.chars().any(|c| c.is_control() && c != '\n') {
        Err(Code::InvalidValue)
    } else {
        Ok(v)
    }
}
fn digest<T: Serialize>(v: &T) -> Result<Vec<u8>> {
    Ok(request::sha256(&serde_json::to_vec(v).map_err(|_| Code::InvalidValue)?).to_vec())
}

#[derive(Clone, Debug, Serialize, Deserialize, sqlx::FromRow)]
#[serde(deny_unknown_fields)]
pub struct Controls {
    revision: i64,
    pub registration_paused: bool,
    pub new_connections_enabled: bool,
    pub profile_edits_enabled: bool,
    uploads_enabled: bool,
    pub pending_requests: i32,
    pub follows: i32,
    reports_per_day: i32,
    tickets_per_day: i32,
}
impl Controls {
    fn valid(&self) -> bool {
        self.revision > 0
            && (0..=200).contains(&self.pending_requests)
            && (0..=5000).contains(&self.follows)
            && (1..=20).contains(&self.reports_per_day)
            && (1..=10).contains(&self.tickets_per_day)
    }
}
pub async fn controls(tx: &mut Tx) -> Result<Controls> {
    // A mutation and a concurrent host setting change cannot cross this lock.
    sqlx::query_as("SELECT revision,registration_paused,new_connections_enabled,profile_edits_enabled,uploads_enabled,pending_requests,follows,reports_per_day,tickets_per_day FROM convs.host_controls WHERE singleton FOR SHARE").fetch_one(&mut **tx).await.map_err(db)
}
pub async fn registration_paused(store: &Db) -> Result<bool> {
    sqlx::query_scalar("SELECT registration_paused FROM convs.host_controls WHERE singleton")
        .fetch_one(store.pool())
        .await
        .map_err(db)
}
pub async fn suspended(tx: &mut Tx, actor: Uuid) -> Result<bool> {
    sqlx::query_scalar("SELECT convs.has_sanction($1,'suspend')")
        .bind(actor)
        .fetch_one(&mut **tx)
        .await
        .map_err(db)
}
pub async fn social_read(tx: &mut Tx, actor: Uuid) -> Result<()> {
    if suspended(tx, actor).await? {
        Err(Code::Denied)
    } else {
        Ok(())
    }
}
pub async fn new_social_write(tx: &mut Tx, actor: Uuid) -> Result<()> {
    let denied: bool = sqlx::query_scalar(
        "SELECT convs.has_sanction($1,'suspend') OR convs.has_sanction($1,'restrict')",
    )
    .bind(actor)
    .fetch_one(&mut **tx)
    .await
    .map_err(db)?;
    if denied { Err(Code::Denied) } else { Ok(()) }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Staff {
    Moderator,
    Operator,
}
impl Staff {
    fn name(self) -> &'static str {
        match self {
            Self::Moderator => "moderator",
            Self::Operator => "operator",
        }
    }
}
async fn role(tx: &mut Tx, actor: Uuid) -> Result<Option<Staff>> {
    let r:Option<String>=sqlx::query_scalar("SELECT s.role FROM convs.staff_roles s JOIN convs.accounts a ON a.id=s.account_id WHERE s.account_id=$1 AND a.verified_at IS NOT NULL AND a.privileged AND a.factor_secret IS NOT NULL AND NOT convs.has_sanction(a.id,'suspend')").bind(actor).fetch_optional(&mut **tx).await.map_err(db)?;
    Ok(match r.as_deref() {
        Some("moderator") => Some(Staff::Moderator),
        Some("operator") => Some(Staff::Operator),
        _ => None,
    })
}
async fn staff(tx: &mut Tx, viewer: Viewer, recent: bool) -> Result<(Uuid, Staff)> {
    let (actor, _) = identity::member(viewer)?;
    identity::active_session(tx, viewer, false).await?;
    let rank = role(tx, actor).await?.ok_or(Code::Denied)?;
    if recent {
        identity::active_session(tx, viewer, true).await?;
    }
    Ok((actor, rank))
}
async fn audit(
    tx: &mut Tx,
    actor: Option<Uuid>,
    subject: Option<Uuid>,
    event: &str,
    detail: Value,
) -> Result<()> {
    sqlx::query("INSERT INTO convs.moderation_audit(id,actor_id,subject_id,event,detail) VALUES($1,$2,$3,$4,$5)").bind(Uuid::new_v4()).bind(actor).bind(subject).bind(event).bind(sqlx::types::Json(detail)).execute(&mut **tx).await.map_err(db)?;
    Ok(())
}
async fn access(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
) -> Response {
    response(async{let (actor,_)=identity::member(viewer)?;let mut tx=app.db.begin().await.map_err(db)?;identity::active_session(&mut tx,viewer,false).await?;
      let role=role(&mut tx,actor).await?;let s:bool=suspended(&mut tx,actor).await?;let r:bool=sqlx::query_scalar("SELECT convs.has_sanction($1,'restrict')").bind(actor).fetch_one(&mut *tx).await.map_err(db)?;
      let c=controls(&mut tx).await?;tx.commit().await.map_err(db)?;
      Ok(json!({"role":role.map(Staff::name),"suspended":s,"restricted":r,"new_connections_enabled":c.new_connections_enabled,"profile_edits_enabled":c.profile_edits_enabled}))
    }.await,id)
}
async fn host_read(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
) -> Response {
    response(
        async {
            let mut tx = app.db.begin().await.map_err(db)?;
            let (_, rank) = staff(&mut tx, viewer, true).await?;
            if rank != Staff::Operator {
                return Err(Code::Denied);
            }
            let value = controls(&mut tx).await?;
            tx.commit().await.map_err(db)?;
            Ok(json!(value))
        }
        .await,
        id,
    )
}
async fn host_update(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    body: std::result::Result<Json<Value>, JsonRejection>,
) -> Response {
    response(async{let next:Controls=parse(body)?;if !next.valid(){return Err(Code::InvalidValue);}
      let mut tx=app.db.begin().await.map_err(db)?;let (actor,rank)=staff(&mut tx,viewer,true).await?;if rank!=Staff::Operator{return Err(Code::Denied);}
      let old:Controls=sqlx::query_as("SELECT revision,registration_paused,new_connections_enabled,profile_edits_enabled,uploads_enabled,pending_requests,follows,reports_per_day,tickets_per_day FROM convs.host_controls WHERE singleton FOR UPDATE").fetch_one(&mut *tx).await.map_err(db)?;
      if old.revision!=next.revision{return Err(Code::Conflict);}
      let saved:Controls=sqlx::query_as("UPDATE convs.host_controls SET revision=revision+1,registration_paused=$1,new_connections_enabled=$2,profile_edits_enabled=$3,uploads_enabled=$4,pending_requests=$5,follows=$6,reports_per_day=$7,tickets_per_day=$8 WHERE singleton RETURNING revision,registration_paused,new_connections_enabled,profile_edits_enabled,uploads_enabled,pending_requests,follows,reports_per_day,tickets_per_day").bind(next.registration_paused).bind(next.new_connections_enabled).bind(next.profile_edits_enabled).bind(next.uploads_enabled).bind(next.pending_requests).bind(next.follows).bind(next.reports_per_day).bind(next.tickets_per_day).fetch_one(&mut *tx).await.map_err(db)?;
      audit(&mut tx,Some(actor),None,"host.controls",json!({"before":old,"after":saved})).await?;
      tx.commit().await.map_err(db)?;Ok(json!(saved))
    }.await,id)
}

const EVIDENCE_FIELDS: [&str; 10] = [
    "handle",
    "display_name",
    "status",
    "biography",
    "city",
    "birthday",
    "education",
    "work",
    "interests",
    "contacts",
];
fn selected_fields(keys: &[String]) -> Result<BTreeSet<String>> {
    let unique: BTreeSet<_> = keys.iter().cloned().collect();
    if unique.is_empty()
        || unique.len() > 5
        || unique.len() != keys.len()
        || unique
            .iter()
            .any(|k| !EVIDENCE_FIELDS.contains(&k.as_str()))
    {
        return Err(Code::InvalidValue);
    }
    Ok(unique)
}
async fn lock_accounts(tx: &mut Tx, actor: Uuid, target: Uuid) -> Result<()> {
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM convs.accounts WHERE id IN ($1,$2) ORDER BY id FOR UPDATE",
    )
    .bind(actor)
    .bind(target)
    .fetch_all(&mut **tx)
    .await
    .map_err(db)?;
    if ids.len() != if actor == target { 1 } else { 2 } {
        return Err(Code::NotFound);
    }
    Ok(())
}
async fn evidence(
    tx: &mut Tx,
    actor: Uuid,
    target: Uuid,
    keys: &[String],
) -> Result<BTreeMap<String, String>> {
    if actor == target {
        return Err(Code::InvalidValue);
    }
    let keys = selected_fields(keys)?;
    let fields:Option<sqlx::types::Json<BTreeMap<String,String>>>=sqlx::query_scalar("SELECT coalesce((SELECT jsonb_object_agg(key,value) FROM jsonb_each_text(p.fields||jsonb_build_object('display_name',a.display_name,'handle',a.handle)) WHERE (key='handle' OR convs.can_see_field(a.id,$1,key)) AND key=ANY($3) AND value<>''),'{}'::jsonb) FROM convs.accounts a JOIN convs.profiles p ON p.account_id=a.id WHERE a.id=$2 AND a.verified_at IS NOT NULL AND convs.profile_available(a.id) AND NOT convs.is_blocked(a.id,$1) AND NOT convs.has_sanction($1,'suspend')").bind(actor).bind(target).bind(keys.iter().cloned().collect::<Vec<_>>()).fetch_optional(&mut **tx).await.map_err(db)?;
    let fields = fields.ok_or(Code::NotFound)?.0;
    if fields.len() != keys.len() {
        return Err(Code::NotFound);
    }
    // The preview and submission use the same bounded excerpt, never a client-supplied snapshot.
    Ok(fields
        .into_iter()
        .map(|(k, v)| (k, v.chars().take(512).collect()))
        .collect())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Preview {
    target: Uuid,
    fields: Vec<String>,
}
async fn report_preview(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    body: std::result::Result<Json<Value>, JsonRejection>,
) -> Response {
    response(
        async {
            let p: Preview = parse(body)?;
            let (actor, _) = identity::member(viewer)?;
            let mut tx = app.db.begin().await.map_err(db)?;
            lock_accounts(&mut tx, actor, p.target).await?;
            identity::active_session(&mut tx, viewer, false).await?;
            let values = evidence(&mut tx, actor, p.target, &p.fields).await?;
            tx.commit().await.map_err(db)?;
            Ok(json!({"evidence":values}))
        }
        .await,
        id,
    )
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ReportInput {
    request_key: Uuid,
    target: Uuid,
    category: String,
    fields: Vec<String>,
    evidence: BTreeMap<String, String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct TicketInput {
    request_key: Uuid,
    category: String,
    message: String,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct AppealInput {
    request_key: Uuid,
    sanction: Uuid,
    message: String,
}
#[derive(Serialize, sqlx::FromRow)]
struct CaseSummary {
    id: Uuid,
    kind: String,
    category: String,
    status: String,
    urgency: i32,
    created_at: i64,
    updated_at: i64,
    public_reply: String,
}
const MY_CASES: &str = "SELECT id,kind,category,status,urgency,extract(epoch from created_at)::bigint AS created_at,extract(epoch from updated_at)::bigint AS updated_at,public_reply FROM convs.moderation_cases WHERE owner_id=$1 ORDER BY created_at DESC,id LIMIT 51 OFFSET $2";
async fn existing(tx: &mut Tx, owner: Uuid, key: Uuid, hash: &[u8]) -> Result<Option<Value>> {
    let r: Option<(Uuid, Vec<u8>)> = sqlx::query_as(
        "SELECT id,request_digest FROM convs.moderation_cases WHERE owner_id=$1 AND request_key=$2",
    )
    .bind(owner)
    .bind(key)
    .fetch_optional(&mut **tx)
    .await
    .map_err(db)?;
    if let Some((id, d)) = r {
        if d != hash {
            return Err(Code::Conflict);
        }
        return Ok(Some(json!({"id":id})));
    }
    Ok(None)
}
async fn quota(tx: &mut Tx, owner: Uuid, kind: &str) -> Result<()> {
    let c = controls(tx).await?;
    let n:i64=sqlx::query_scalar("SELECT count(*) FROM convs.moderation_cases WHERE owner_id=$1 AND kind=$2 AND created_at>now()-interval '24 hours'").bind(owner).bind(kind).fetch_one(&mut **tx).await.map_err(db)?;
    let limit = match kind {
        "report" => c.reports_per_day,
        "ticket" => c.tickets_per_day,
        _ => 10,
    };
    if n >= i64::from(limit) {
        return Err(Code::Throttled);
    }
    Ok(())
}
async fn report_create(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    body: std::result::Result<Json<Value>, JsonRejection>,
) -> Response {
    response(async{let input:ReportInput=parse(body)?;if !["safety","harassment","impersonation","spam","other"].contains(&input.category.as_str())||input.request_key.is_nil(){return Err(Code::InvalidValue);}
      selected_fields(&input.fields)?;let hash=digest(&input)?;let (actor,_)=identity::member(viewer)?;let mut tx=app.db.begin().await.map_err(db)?;
      lock_accounts(&mut tx,actor,input.target).await?;identity::active_session(&mut tx,viewer,false).await?;
      if let Some(v)=existing(&mut tx,actor,input.request_key,&hash).await?{tx.commit().await.map_err(db)?;return Ok(v);}
      quota(&mut tx,actor,"report").await?;
      let snapshot=evidence(&mut tx,actor,input.target,&input.fields).await?;
      if snapshot!=input.evidence{return Err(Code::Conflict);}
      let case=Uuid::new_v4();
      sqlx::query("INSERT INTO convs.moderation_cases(id,owner_id,target_id,kind,category,request_key,request_digest,evidence,urgency) VALUES($1,$2,$3,'report',$4,$5,$6,$7,$8)").bind(case).bind(actor).bind(input.target).bind(&input.category).bind(input.request_key).bind(hash).bind(sqlx::types::Json(snapshot)).bind(i32::from(input.category=="safety")).execute(&mut *tx).await.map_err(db)?;
      audit(&mut tx,Some(actor),Some(case),"case.reported",json!({})).await?;tx.commit().await.map_err(db)?;Ok(json!({"id":case}))
    }.await,id)
}
async fn ticket_create(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    body: std::result::Result<Json<Value>, JsonRejection>,
) -> Response {
    response(async{let input:TicketInput=parse(body)?;if !["account","technical","safety","other"].contains(&input.category.as_str())||input.request_key.is_nil(){return Err(Code::InvalidValue);}let message=bounded(&input.message,4096)?;
      let hash=digest(&input)?;let (actor,_)=identity::member(viewer)?;let mut tx=app.db.begin().await.map_err(db)?;identity::active_session(&mut tx,viewer,false).await?;
      if let Some(v)=existing(&mut tx,actor,input.request_key,&hash).await?{tx.commit().await.map_err(db)?;return Ok(v);}
      quota(&mut tx,actor,"ticket").await?;let case=Uuid::new_v4();
      sqlx::query("INSERT INTO convs.moderation_cases(id,owner_id,kind,category,request_key,request_digest,body,urgency) VALUES($1,$2,'ticket',$3,$4,$5,$6,$7)").bind(case).bind(actor).bind(&input.category).bind(input.request_key).bind(hash).bind(message).bind(i32::from(input.category=="safety")).execute(&mut *tx).await.map_err(db)?;
      audit(&mut tx,Some(actor),Some(case),"case.ticket",json!({})).await?;tx.commit().await.map_err(db)?;Ok(json!({"id":case}))
    }.await,id)
}
async fn appeal_create(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    body: std::result::Result<Json<Value>, JsonRejection>,
) -> Response {
    response(async{let input:AppealInput=parse(body)?;if input.request_key.is_nil(){return Err(Code::InvalidValue);}let message=bounded(&input.message,4096)?;let hash=digest(&input)?;
      let (actor,_)=identity::member(viewer)?;let mut tx=app.db.begin().await.map_err(db)?;identity::active_session(&mut tx,viewer,false).await?;
      if let Some(v)=existing(&mut tx,actor,input.request_key,&hash).await?{tx.commit().await.map_err(db)?;return Ok(v);}
      quota(&mut tx,actor,"appeal").await?;
      let valid:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM convs.sanctions WHERE id=$1 AND target_id=$2 AND reversed_at IS NULL)").bind(input.sanction).bind(actor).fetch_one(&mut *tx).await.map_err(db)?;
      if !valid{return Err(Code::NotFound);}let case=Uuid::new_v4();
      let n=sqlx::query("INSERT INTO convs.moderation_cases(id,owner_id,kind,category,request_key,request_digest,body,sanction_id,urgency) VALUES($1,$2,'appeal','sanction',$3,$4,$5,$6,1) ON CONFLICT DO NOTHING").bind(case).bind(actor).bind(input.request_key).bind(hash).bind(message).bind(input.sanction).execute(&mut *tx).await.map_err(db)?.rows_affected();
      if n!=1{return Err(Code::Conflict);}
      audit(&mut tx,Some(actor),Some(case),"case.appeal",json!({"sanction":input.sanction})).await?;tx.commit().await.map_err(db)?;Ok(json!({"id":case}))
    }.await,id)
}
#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
struct Page {
    offset: u32,
}
fn page_offset(p: Page) -> Result<i64> {
    if p.offset > 10000 {
        Err(Code::InvalidValue)
    } else {
        Ok(i64::from(p.offset))
    }
}
fn page<T: Serialize>(mut items: Vec<T>, offset: i64) -> Value {
    let more = items.len() > 50 && offset < 10000;
    items.truncate(50);
    json!({"items":items,"next_offset":if more{Some(offset+50)}else{None}})
}
async fn my_cases(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    Query(p): Query<Page>,
) -> Response {
    response(
        async {
            let offset = page_offset(p)?;
            let (actor, _) = identity::member(viewer)?;
            let mut tx = app.db.begin().await.map_err(db)?;
            identity::active_session(&mut tx, viewer, false).await?;
            let items: Vec<CaseSummary> = sqlx::query_as(MY_CASES)
                .bind(actor)
                .bind(offset)
                .fetch_all(&mut *tx)
                .await
                .map_err(db)?;
            tx.commit().await.map_err(db)?;
            Ok(page(items, offset))
        }
        .await,
        id,
    )
}
#[derive(Serialize, sqlx::FromRow)]
struct MySanction {
    id: Uuid,
    kind: String,
    reason: String,
    expires_at: i64,
    active: bool,
    appealable: bool,
}
async fn my_sanctions(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    Query(p): Query<Page>,
) -> Response {
    response(async{let offset=page_offset(p)?;let(actor,_)=identity::member(viewer)?;let mut tx=app.db.begin().await.map_err(db)?;identity::active_session(&mut tx,viewer,false).await?;
      let items:Vec<MySanction>=sqlx::query_as("SELECT s.id,s.kind,s.reason,extract(epoch from s.expires_at)::bigint AS expires_at,(s.reversed_at IS NULL AND s.expires_at>now()) AS active,(s.reversed_at IS NULL AND NOT EXISTS(SELECT 1 FROM convs.moderation_cases c WHERE c.sanction_id=s.id)) AS appealable FROM convs.sanctions s WHERE s.target_id=$1 ORDER BY s.created_at DESC,s.id LIMIT 51 OFFSET $2").bind(actor).bind(offset).fetch_all(&mut *tx).await.map_err(db)?;tx.commit().await.map_err(db)?;Ok(page(items,offset))
    }.await,id)
}
#[derive(sqlx::FromRow)]
struct CaseRow {
    id: Uuid,
    owner_id: Uuid,
    target_id: Option<Uuid>,
    kind: String,
    category: String,
    status: String,
    assigned_to: Option<Uuid>,
    evidence: sqlx::types::Json<Value>,
    body: String,
    sanction_id: Option<Uuid>,
    urgency: i32,
    created_at: i64,
}
async fn case_row(tx: &mut Tx, id: Uuid) -> Result<CaseRow> {
    sqlx::query_as("SELECT id,owner_id,target_id,kind,category,status,assigned_to,evidence,body,sanction_id,urgency,extract(epoch from created_at)::bigint AS created_at FROM convs.moderation_cases WHERE id=$1 FOR UPDATE").bind(id).fetch_optional(&mut **tx).await.map_err(db)?.ok_or(Code::NotFound)
}
#[derive(sqlx::FromRow)]
struct SanctionRow {
    id: Uuid,
    target_id: Uuid,
    reviewer_id: Uuid,
    kind: String,
    reason: String,
    expires_at: i64,
    reversed: bool,
}
async fn sanction_row(tx: &mut Tx, id: Uuid) -> Result<SanctionRow> {
    sqlx::query_as("SELECT id,target_id,reviewer_id,kind,reason,extract(epoch from expires_at)::bigint AS expires_at,reversed_at IS NOT NULL AS reversed FROM convs.sanctions WHERE id=$1 FOR UPDATE").bind(id).fetch_optional(&mut **tx).await.map_err(db)?.ok_or(Code::NotFound)
}
async fn allowed_case(tx: &mut Tx, c: &CaseRow, actor: Uuid, rank: Staff) -> Result<()> {
    if c.owner_id == actor || c.target_id == Some(actor) {
        return Err(Code::NotFound);
    }
    if let Some(s) = c.sanction_id {
        let (original, kind): (Uuid, String) =
            sqlx::query_as("SELECT reviewer_id,kind FROM convs.sanctions WHERE id=$1")
                .bind(s)
                .fetch_one(&mut **tx)
                .await
                .map_err(db)?;
        if kind == "suspend" && rank != Staff::Operator {
            return Err(Code::Denied);
        }
        if original == actor {
            let alternative:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM convs.staff_roles r JOIN convs.accounts a ON a.id=r.account_id WHERE a.id<>$1 AND a.id<>$2 AND a.verified_at IS NOT NULL AND a.privileged AND a.factor_secret IS NOT NULL AND NOT convs.has_sanction(a.id,'suspend') AND ($3<>'suspend' OR r.role='operator'))").bind(actor).bind(c.owner_id).bind(kind).fetch_one(&mut **tx).await.map_err(db)?;
            if alternative {
                return Err(Code::Denied);
            }
        }
    }
    Ok(())
}
#[derive(Serialize, sqlx::FromRow)]
struct QueueItem {
    id: Uuid,
    kind: String,
    category: String,
    urgency: i32,
    created_at: i64,
    assigned: bool,
}
async fn queue(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    Query(p): Query<Page>,
) -> Response {
    response(async{let offset=page_offset(p)?;let mut tx=app.db.begin().await.map_err(db)?;let(actor,rank)=staff(&mut tx,viewer,true).await?;
       let items:Vec<QueueItem>=sqlx::query_as("SELECT c.id,c.kind,c.category,c.urgency,extract(epoch from c.created_at)::bigint AS created_at,coalesce(c.assigned_to=$1,false) AS assigned FROM convs.moderation_cases c LEFT JOIN convs.sanctions s ON s.id=c.sanction_id WHERE c.status='open' AND c.owner_id<>$1 AND c.target_id IS DISTINCT FROM $1 AND (c.assigned_to IS NULL OR c.assigned_to=$1 OR NOT EXISTS(SELECT 1 FROM convs.staff_roles r JOIN convs.accounts a ON a.id=r.account_id WHERE r.account_id=c.assigned_to AND a.privileged AND a.factor_secret IS NOT NULL)) AND (s.kind IS DISTINCT FROM 'suspend' OR $2) AND (s.reviewer_id IS DISTINCT FROM $1 OR NOT EXISTS(SELECT 1 FROM convs.staff_roles r JOIN convs.accounts a ON a.id=r.account_id WHERE a.id<>$1 AND a.id<>c.owner_id AND a.verified_at IS NOT NULL AND a.privileged AND a.factor_secret IS NOT NULL AND NOT convs.has_sanction(a.id,'suspend') AND (s.kind<>'suspend' OR r.role='operator'))) ORDER BY c.urgency DESC,c.created_at,c.id LIMIT 51 OFFSET $3").bind(actor).bind(rank==Staff::Operator).bind(offset).fetch_all(&mut *tx).await.map_err(db)?;
       tx.commit().await.map_err(db)?;Ok(page(items,offset))
    }.await,id)
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Assignment {
    action: String,
}
async fn assign(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    Path(case): Path<Uuid>,
    body: std::result::Result<Json<Value>, JsonRejection>,
) -> Response {
    response(
        async {
            let input: Assignment = parse(body)?;
            let mut tx = app.db.begin().await.map_err(db)?;
            let (actor, rank) = staff(&mut tx, viewer, true).await?;
            let c = case_row(&mut tx, case).await?;
            allowed_case(&mut tx, &c, actor, rank).await?;
            if c.status != "open" {
                return Err(Code::Conflict);
            }
            let (next, event) = match input.action.as_str() {
                "claim" => {
                    if c.assigned_to == Some(actor) {
                        tx.commit().await.map_err(db)?;
                        return Ok(json!({"assigned":true}));
                    }
                    if let Some(other) = c.assigned_to
                        && role(&mut tx, other).await?.is_some()
                    {
                        return Err(Code::Conflict);
                    }
                    (Some(actor), "case.claimed")
                }
                "release" => {
                    if c.assigned_to != Some(actor) {
                        return Err(Code::NotFound);
                    }
                    (None, "case.released")
                }
                _ => return Err(Code::InvalidValue),
            };
            sqlx::query(
                "UPDATE convs.moderation_cases SET assigned_to=$2,updated_at=now() WHERE id=$1",
            )
            .bind(case)
            .bind(next)
            .execute(&mut *tx)
            .await
            .map_err(db)?;
            audit(&mut tx, Some(actor), Some(case), event, json!({})).await?;
            tx.commit().await.map_err(db)?;
            Ok(json!({"assigned":next.is_some()}))
        }
        .await,
        id,
    )
}
async fn detail(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    Path(case): Path<Uuid>,
) -> Response {
    response(async{let mut tx=app.db.begin().await.map_err(db)?;let(actor,rank)=staff(&mut tx,viewer,true).await?;
       let c=case_row(&mut tx,case).await?;allowed_case(&mut tx,&c,actor,rank).await?;
       if c.assigned_to!=Some(actor){return Err(Code::NotFound);}
       let sanction=if let Some(id)=c.sanction_id{
           let s=sanction_row(&mut tx,id).await?;Some(json!({"id":s.id,"kind":s.kind,"reason":s.reason,"expires_at":s.expires_at,"reversed":s.reversed,"same_reviewer":s.reviewer_id==actor}))
       }else{None};
       let value=json!({"id":c.id,"kind":c.kind,"category":c.category,"status":c.status,"urgency":c.urgency,"created_at":c.created_at,"target":c.target_id,"evidence":c.evidence.0,"message":c.body,"sanction":sanction});
       audit(&mut tx,Some(actor),Some(case),"case.viewed",json!({})).await?;
       tx.commit().await.map_err(db)?;Ok(value)
    }.await,id)
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Decision {
    action: String,
    reason: String,
    duration_hours: Option<i32>,
    reply: Option<String>,
}
async fn bump_policy(tx: &mut Tx, target: Uuid) -> Result<()> {
    sqlx::query("UPDATE convs.accounts SET policy_revision=policy_revision+1 WHERE id=$1")
        .bind(target)
        .execute(&mut **tx)
        .await
        .map_err(db)?;
    Ok(())
}
async fn decision(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    Path(case): Path<Uuid>,
    body: std::result::Result<Json<Value>, JsonRejection>,
) -> Response {
    response(async{let d:Decision=parse(body)?;let reason=bounded(&d.reason,2048)?;let (actor,_)=identity::member(viewer)?;let mut tx=app.db.begin().await.map_err(db)?;
       // The account locks precede case and sanction locks, including on appeal reversal.
       if role(&mut tx,actor).await?.is_none(){return Err(Code::Denied);}
       let subject:Option<Uuid>=sqlx::query_scalar("SELECT coalesce(c.target_id,s.target_id,c.owner_id) FROM convs.moderation_cases c LEFT JOIN convs.sanctions s ON s.id=c.sanction_id WHERE c.id=$1").bind(case).fetch_optional(&mut *tx).await.map_err(db)?;
       let subject=subject.ok_or(Code::NotFound)?;lock_accounts(&mut tx,actor,subject).await?;
       let(_,rank)=staff(&mut tx,viewer,true).await?;let c=case_row(&mut tx,case).await?;allowed_case(&mut tx,&c,actor,rank).await?;
       if c.assigned_to!=Some(actor){return Err(Code::NotFound);}
       if c.status!="open"{return Err(Code::Conflict);}
       let mut detail=json!({"reason":reason,"action":d.action});
       let (status,reply)=match (c.kind.as_str(),d.action.as_str()){
         ("report","dismiss")=>{if d.duration_hours.is_some()||d.reply.is_some(){return Err(Code::InvalidValue);}("dismissed",String::new())}
         ("report",kind @ ("restrict"|"hide_profile"|"suspend"))=>{
           if d.reply.is_some()||kind=="suspend"&&rank!=Staff::Operator{return Err(Code::Denied);}
           let hours=d.duration_hours.filter(|h|(1..=720).contains(h)).ok_or(Code::InvalidValue)?;let target=c.target_id.ok_or(Code::InvalidValue)?;
           let protected:bool=sqlx::query_scalar("SELECT privileged OR EXISTS(SELECT 1 FROM convs.staff_roles WHERE account_id=$1) FROM convs.accounts WHERE id=$1").bind(target).fetch_one(&mut *tx).await.map_err(db)?;
           if protected{return Err(Code::Denied);}
           let sanction=Uuid::new_v4();
           sqlx::query("INSERT INTO convs.sanctions(id,case_id,target_id,reviewer_id,kind,reason,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+make_interval(hours=>$7))").bind(sanction).bind(case).bind(target).bind(actor).bind(kind).bind(reason).bind(hours).execute(&mut *tx).await.map_err(db)?;
           bump_policy(&mut tx,target).await?;detail["sanction"]=json!(sanction);detail["duration_hours"]=json!(hours);("resolved",String::new())
         }
         ("ticket","reply")=>{if d.duration_hours.is_some(){return Err(Code::InvalidValue);}let reply=bounded(d.reply.as_deref().ok_or(Code::InvalidValue)?,2048)?.to_string();("resolved",reply)}
         ("appeal","reverse"|"uphold")=>{
           if d.duration_hours.is_some()||d.reply.is_some(){return Err(Code::InvalidValue);}
           let s=sanction_row(&mut tx,c.sanction_id.ok_or(Code::InvalidValue)?).await?;
           if s.kind=="suspend"&&rank!=Staff::Operator{return Err(Code::Denied);}
           if d.action=="reverse"&&!s.reversed{
             sqlx::query("UPDATE convs.sanctions SET reversed_at=now() WHERE id=$1 AND reversed_at IS NULL").bind(s.id).execute(&mut *tx).await.map_err(db)?;
             bump_policy(&mut tx,s.target_id).await?;
           }else if d.action=="uphold"&&s.reversed{return Err(Code::Conflict);}
           detail["sanction"]=json!(s.id);detail["same_reviewer"]=json!(s.reviewer_id==actor);
           ("resolved",format!("{}: {}",if d.action=="reverse"{"Sanction reversed"}else{"Sanction upheld"},reason.chars().take(490).collect::<String>()))
         }
         _=>return Err(Code::InvalidValue),
       };
       sqlx::query("UPDATE convs.moderation_cases SET status=$2,public_reply=$3,updated_at=now() WHERE id=$1").bind(case).bind(status).bind(reply).execute(&mut *tx).await.map_err(db)?;
       audit(&mut tx,Some(actor),Some(case),"case.decided",detail).await?;tx.commit().await.map_err(db)?;Ok(json!({"status":status}))
    }.await,id)
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reversal {
    reason: String,
}
async fn reverse(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    Path(sanction): Path<Uuid>,
    body: std::result::Result<Json<Value>, JsonRejection>,
) -> Response {
    response(
        async {
            let input: Reversal = parse(body)?;
            let reason = bounded(&input.reason, 2048)?;
            let (actor, _) = identity::member(viewer)?;
            let mut tx = app.db.begin().await.map_err(db)?;
            if role(&mut tx, actor).await? != Some(Staff::Operator) {
                return Err(Code::Denied);
            }
            let target: Uuid =
                sqlx::query_scalar("SELECT target_id FROM convs.sanctions WHERE id=$1")
                    .bind(sanction)
                    .fetch_optional(&mut *tx)
                    .await
                    .map_err(db)?
                    .ok_or(Code::NotFound)?;
            lock_accounts(&mut tx, actor, target).await?;
            let (_, rank) = staff(&mut tx, viewer, true).await?;
            if rank != Staff::Operator {
                return Err(Code::Denied);
            }
            let s = sanction_row(&mut tx, sanction).await?;
            if !s.reversed {
                sqlx::query("UPDATE convs.sanctions SET reversed_at=now() WHERE id=$1")
                    .bind(sanction)
                    .execute(&mut *tx)
                    .await
                    .map_err(db)?;
                bump_policy(&mut tx, target).await?;
                audit(
                    &mut tx,
                    Some(actor),
                    Some(sanction),
                    "sanction.reversed",
                    json!({"reason":reason}),
                )
                .await?;
            }
            tx.commit().await.map_err(db)?;
            Ok(json!({"reversed":true}))
        }
        .await,
        id,
    )
}
#[derive(Serialize, sqlx::FromRow)]
struct AuditEntry {
    id: Uuid,
    actor_id: Option<Uuid>,
    subject_id: Option<Uuid>,
    event: String,
    detail: sqlx::types::Json<Value>,
    created_at: i64,
}
async fn audit_read(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    Query(p): Query<Page>,
) -> Response {
    response(async{let offset=page_offset(p)?;let mut tx=app.db.begin().await.map_err(db)?;let(_,rank)=staff(&mut tx,viewer,true).await?;if rank!=Staff::Operator{return Err(Code::Denied);}
       let items:Vec<AuditEntry>=sqlx::query_as("SELECT id,actor_id,subject_id,event,detail,extract(epoch from created_at)::bigint AS created_at FROM convs.moderation_audit ORDER BY created_at DESC,id LIMIT 51 OFFSET $1").bind(offset).fetch_all(&mut *tx).await.map_err(db)?;
       tx.commit().await.map_err(db)?;Ok(page(items,offset))
    }.await,id)
}
#[derive(Serialize, sqlx::FromRow)]
struct StaffSanction {
    id: Uuid,
    kind: String,
    case_id: Uuid,
    target_id: Uuid,
    expires_at: i64,
    active: bool,
}
async fn sanctions_read(
    State(app): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    Query(p): Query<Page>,
) -> Response {
    response(async{let offset=page_offset(p)?;let mut tx=app.db.begin().await.map_err(db)?;let(_,rank)=staff(&mut tx,viewer,true).await?;if rank!=Staff::Operator{return Err(Code::Denied);}
       let items:Vec<StaffSanction>=sqlx::query_as("SELECT id,kind,case_id,target_id,extract(epoch from expires_at)::bigint AS expires_at,(reversed_at IS NULL AND expires_at>now()) AS active FROM convs.sanctions ORDER BY created_at DESC,id LIMIT 51 OFFSET $1").bind(offset).fetch_all(&mut *tx).await.map_err(db)?;
       tx.commit().await.map_err(db)?;Ok(page(items,offset))
    }.await,id)
}
// Administrative provisioning is deliberately separate from the HTTP service.
pub async fn provision_staff(account: Uuid, rank: Option<&str>) -> crate::db::Result<()> {
    use std::io;
    if rank.is_some_and(|r| !["operator", "moderator"].contains(&r)) {
        return Err(io::Error::other("invalid staff role").into());
    }
    let settings = convs_core::Settings::from_env(false)?;
    let store = Db::connect(&settings, crate::db::Role::Migrator).await?;
    if !store.ready().await {
        return Err(io::Error::other("schema unavailable").into());
    }
    let mut tx = store.begin().await?;
    let enrolled:bool=sqlx::query_scalar("SELECT verified_at IS NOT NULL AND factor_secret IS NOT NULL FROM convs.accounts WHERE id=$1 FOR UPDATE").bind(account).fetch_optional(&mut *tx).await?.ok_or_else(||io::Error::other("account unavailable"))?;
    if let Some(rank) = rank {
        if !enrolled {
            return Err(io::Error::other("verified account with second factor required").into());
        }
        sqlx::query("INSERT INTO convs.staff_roles(account_id,role) VALUES($1,$2) ON CONFLICT(account_id) DO UPDATE SET role=EXCLUDED.role").bind(account).bind(rank).execute(&mut *tx).await?;
        sqlx::query("UPDATE convs.accounts SET privileged=true,policy_revision=policy_revision+1 WHERE id=$1").bind(account).execute(&mut *tx).await?;
    } else {
        sqlx::query("DELETE FROM convs.staff_roles WHERE account_id=$1")
            .bind(account)
            .execute(&mut *tx)
            .await?;
        sqlx::query("UPDATE convs.accounts SET policy_revision=policy_revision+1 WHERE id=$1")
            .bind(account)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query(
        "UPDATE convs.sessions SET revoked_at=now() WHERE account_id=$1 AND revoked_at IS NULL",
    )
    .bind(account)
    .execute(&mut *tx)
    .await?;
    audit(
        &mut tx,
        None,
        Some(account),
        if rank.is_some() {
            "staff.granted"
        } else {
            "staff.revoked"
        },
        json!({"role":rank,"source":"local_administration"}),
    )
    .await
    .map_err(|_| io::Error::other("audit unavailable"))?;
    tx.commit().await?;
    store.close().await;
    Ok(())
}
pub fn routes(router: Router<AppState>) -> Router<AppState> {
    router
        .route("/api/v1/me/moderation/access", get(access))
        .route("/api/v1/me/reports/preview", post(report_preview))
        .route("/api/v1/me/reports", post(report_create))
        .route("/api/v1/me/support/tickets", post(ticket_create))
        .route("/api/v1/me/support/appeals", post(appeal_create))
        .route("/api/v1/me/support/cases", get(my_cases))
        .route("/api/v1/me/support/sanctions", get(my_sanctions))
        .route("/api/v1/staff/controls", get(host_read).patch(host_update))
        .route("/api/v1/staff/cases", get(queue))
        .route("/api/v1/staff/cases/{case}", get(detail))
        .route("/api/v1/staff/cases/{case}/assignment", post(assign))
        .route("/api/v1/staff/cases/{case}/decision", post(decision))
        .route("/api/v1/staff/sanctions", get(sanctions_read))
        .route("/api/v1/staff/sanctions/{sanction}/reverse", post(reverse))
        .route("/api/v1/staff/audit", get(audit_read))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn evidence_allowlist_and_text_bounds() {
        assert!(selected_fields(&["email".into()]).is_err());
        assert!(selected_fields(&["handle".into(), "handle".into()]).is_err());
        assert!(selected_fields(&["handle".into(), "status".into()]).is_ok());
        assert!(bounded(" ", 5).is_err());
        assert!(bounded("a\0b", 5).is_err());
    }
}
