use crate::{
    db::Db,
    http::{AppState, Code, error},
    identity_crypto::{self as crypto, Passwords, Result, Vault},
    identity_mail::enqueue,
    policy::Viewer,
    request::{self, Invalid, SessionDirectory, SessionFuture, SessionRecord},
};
use axum::{
    Extension, Json, Router,
    extract::{OriginalUri, Path, State, rejection::JsonRejection},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use convs_core::ids::{AccountId, RequestId, Revision, SessionId};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use uuid::Uuid;

type Tx = Transaction<'static, Postgres>;
fn db_error(_: sqlx::Error) -> Code {
    Code::Unavailable
}
fn ok() -> Response {
    StatusCode::NO_CONTENT.into_response()
}
fn accepted() -> Response {
    (StatusCode::ACCEPTED, Json(json!({"status":"accepted"}))).into_response()
}
fn display(v: Value) -> Response {
    Json(v).into_response()
}
fn parse<T: for<'a> Deserialize<'a>>(value: Value) -> Result<T> {
    serde_json::from_value(value).map_err(|_| Code::InvalidValue)
}
fn email(value: &str) -> Result<String> {
    let s = value.trim().to_ascii_lowercase();
    let (a, b) = s.split_once('@').ok_or(Code::InvalidValue)?;
    if s.len() > 254
        || a.is_empty()
        || a.len() > 64
        || b.is_empty()
        || !b.contains('.')
        || !a
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b".!#$%&'*+-/=?^_`{|}~".contains(&c))
        || a.starts_with('.')
        || a.ends_with('.')
        || a.contains("..")
        || !b.split('.').all(|segment| {
            !segment.is_empty()
                && segment.len() <= 63
                && !segment.starts_with('-')
                && !segment.ends_with('-')
                && segment
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
        || s.parse::<lettre::Address>().is_err()
    {
        return Err(Code::InvalidValue);
    }
    Ok(s)
}
pub(crate) fn handle(value: &str) -> Result<String> {
    let s = value.trim().to_ascii_lowercase();
    if !(3..=32).contains(&s.len())
        || !s
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
    {
        return Err(Code::InvalidValue);
    }
    Ok(s)
}
fn identity(value: &str) -> Result<String> {
    if value.contains('@') {
        email(value)
    } else {
        handle(value)
    }
}
pub(crate) fn member(viewer: Viewer) -> Result<(Uuid, Uuid)> {
    match viewer {
        Viewer::Member { account, scope, .. } => Ok((account.as_uuid(), scope.as_uuid())),
        _ => Err(Code::AuthenticationRequired),
    }
}
pub fn clear_cookie() -> HeaderValue {
    HeaderValue::from_static(
        "__Host-convs_session=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0",
    )
}
fn cookie(token: &str) -> Result<HeaderValue> {
    HeaderValue::from_str(&format!(
        "__Host-convs_session={token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=604800"
    ))
    .map_err(|_| Code::Unavailable)
}
fn with_cookie(mut response: Response, value: HeaderValue) -> Response {
    response.headers_mut().insert(header::SET_COOKIE, value);
    response
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Registration {
    Open,
    InviteOnly,
    Closed,
}
impl Registration {
    fn from_env() -> Result<Self> {
        match std::env::var("CONVS_REGISTRATION_MODE")
            .as_deref()
            .unwrap_or("open")
        {
            "open" => Ok(Self::Open),
            "invite-only" => Ok(Self::InviteOnly),
            "closed" => Ok(Self::Closed),
            _ => Err(Code::Unavailable),
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::InviteOnly => "invite-only",
            Self::Closed => "closed",
        }
    }
}

type LimitMap = HashMap<(String, [u8; 32]), (u32, Instant)>;
#[derive(Clone)]
pub struct Identity {
    passwords: Passwords,
    factor: Vault,
    mail: Vault,
    mode: Registration,
    limits: Arc<Mutex<LimitMap>>,
}
impl Identity {
    pub async fn new(factor: Vault, mail: Vault) -> Result<Self> {
        Ok(Self {
            passwords: Passwords::new().await?,
            factor,
            mail,
            mode: Registration::from_env()?,
            limits: Arc::new(Mutex::new(HashMap::new())),
        })
    }
    fn limit(&self, operation: &str, value: &str, max: u32) -> Result<()> {
        let mut limits = self.limits.lock().map_err(|_| Code::Unavailable)?;
        let now = Instant::now();
        if limits.len() >= 8192 {
            limits.retain(|_, (_, time)| now.duration_since(*time) < Duration::from_secs(60));
            if limits.len() >= 8192 {
                return Err(Code::Throttled);
            }
        }
        let key = (operation.to_owned(), request::sha256(value.as_bytes()));
        let entry = limits.entry(key).or_insert((0, now));
        if now.duration_since(entry.1) >= Duration::from_secs(60) {
            *entry = (0, now);
        }
        if entry.0 >= max {
            return Err(Code::Throttled);
        }
        entry.0 += 1;
        Ok(())
    }
    async fn proof(
        &self,
        tx: &mut Tx,
        account: Uuid,
        revision: i64,
        purpose: &str,
        address: &str,
        new_email: Option<&str>,
    ) -> Result<()> {
        let token = crypto::token()?;
        let digest = crypto::digest(&token)?;
        sqlx::query("UPDATE convs.auth_proofs SET consumed_at=now() WHERE account_id=$1 AND purpose=$2 AND consumed_at IS NULL")
            .bind(account).bind(purpose).execute(&mut **tx).await.map_err(db_error)?;
        sqlx::query("INSERT INTO convs.auth_proofs(digest,account_id,purpose,revision,new_email,expires_at) VALUES($1,$2,$3,$4,$5,now()+CASE WHEN $3='verify' THEN interval '24 hours' ELSE interval '30 minutes' END)")
            .bind(digest).bind(account).bind(purpose).bind(revision).bind(new_email).execute(&mut **tx).await.map_err(db_error)?;
        let subject = match purpose {
            "verify" => "Verify your address",
            "reset" => "Reset your password",
            "email" => "Confirm your new address",
            _ => return Err(Code::Unavailable),
        };
        enqueue(tx,&self.mail,address,subject,format!("{subject}\n\nEnter this one-time code in the application:\n{token}\n\nIf you did not request this, ignore this message.")).await
    }
    async fn notice(&self, tx: &mut Tx, address: &str, subject: &str) -> Result<()> {
        enqueue(
            tx,
            &self.mail,
            address,
            subject,
            format!("{subject}. If you did not make this change, review your account security."),
        )
        .await
    }
}

#[derive(sqlx::FromRow)]
pub(crate) struct Account {
    id: Uuid,
    email: String,
    password_hash: String,
    verified: bool,
    privileged: bool,
    credential_revision: i64,
    factor_secret: Option<Vec<u8>>,
    factor_step: i64,
}
async fn lock_account(tx: &mut Tx, id: Uuid) -> Result<Account> {
    sqlx::query_as::<_, Account>("SELECT id,email,password_hash,verified_at IS NOT NULL AS verified,privileged,credential_revision,factor_secret,factor_step FROM convs.accounts WHERE id=$1 FOR UPDATE")
        .bind(id)
        .fetch_optional(&mut **tx)
        .await
        .map_err(db_error)?
        .ok_or(Code::AuthenticationRequired)
}
pub(crate) async fn active_session(tx: &mut Tx, viewer: Viewer, recent: bool) -> Result<Account> {
    let (id, scope) = member(viewer)?;
    let account = lock_account(tx, id).await?;
    let valid:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM convs.sessions WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL AND expires_at>now() AND (NOT $3 OR authenticated_at>now()-interval '10 minutes'))")
        .bind(scope).bind(id).bind(recent).fetch_one(&mut **tx).await.map_err(db_error)?;
    if !valid || !account.verified || account.privileged && account.factor_secret.is_none() {
        return Err(Code::AuthenticationRequired);
    }
    Ok(account)
}
async fn create_session(tx: &mut Tx, id: Uuid) -> Result<HeaderValue> {
    let token = crypto::token()?;
    // Keep at most twenty live sessions; prune the oldest when issuing another.
    sqlx::query("UPDATE convs.sessions SET revoked_at=now() WHERE id IN (SELECT id FROM convs.sessions WHERE account_id=$1 AND revoked_at IS NULL AND expires_at>now() ORDER BY created_at DESC,id OFFSET 19)")
        .bind(id).execute(&mut **tx).await.map_err(db_error)?;
    sqlx::query("INSERT INTO convs.sessions(id,account_id,digest) VALUES($1,$2,$3)")
        .bind(Uuid::new_v4())
        .bind(id)
        .bind(crypto::digest(&token)?)
        .execute(&mut **tx)
        .await
        .map_err(db_error)?;
    cookie(&token)
}
async fn revoke_all(tx: &mut Tx, id: Uuid) -> Result<()> {
    sqlx::query(
        "UPDATE convs.sessions SET revoked_at=now() WHERE account_id=$1 AND revoked_at IS NULL",
    )
    .bind(id)
    .execute(&mut **tx)
    .await
    .map_err(db_error)?;
    Ok(())
}
async fn check_factor(auth: &Identity, tx: &mut Tx, a: &Account, code: Option<&str>) -> Result<()> {
    let Some(secret) = &a.factor_secret else {
        return if a.privileged {
            Err(Code::AuthenticationRequired)
        } else {
            Ok(())
        };
    };
    let code = code.ok_or(Code::AuthenticationRequired)?;
    if code.len() == 64 {
        let digest = crypto::digest(code).map_err(|_| Code::AuthenticationRequired)?;
        let changed=sqlx::query("UPDATE convs.recovery_codes SET used_at=now() WHERE account_id=$1 AND digest=$2 AND used_at IS NULL").bind(a.id).bind(digest).execute(&mut **tx).await.map_err(db_error)?.rows_affected();
        return if changed == 1 {
            Ok(())
        } else {
            Err(Code::AuthenticationRequired)
        };
    }
    let seed = auth.factor.open(a.id.as_bytes(), secret)?;
    let step = crypto::factor_step(&seed, code, request::unix_time(), a.factor_step)?
        .ok_or(Code::AuthenticationRequired)?;
    sqlx::query("UPDATE convs.accounts SET factor_step=$2 WHERE id=$1")
        .bind(a.id)
        .bind(step)
        .execute(&mut **tx)
        .await
        .map_err(db_error)?;
    Ok(())
}

pub struct SqlSessions(pub Db);
impl SessionDirectory for SqlSessions {
    fn find(&self, digest: [u8; 32]) -> SessionFuture<'_> {
        Box::pin(async move {
            let row:Option<(Uuid,Uuid,i64,i64,bool)>=sqlx::query_as("SELECT s.account_id,s.id,a.policy_revision,extract(epoch from s.expires_at)::bigint,s.last_seen_at<now()-interval '5 minutes' FROM convs.sessions s JOIN convs.accounts a ON a.id=s.account_id WHERE s.digest=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND a.verified_at IS NOT NULL AND (NOT a.privileged OR a.factor_secret IS NOT NULL)")
                .bind(digest.to_vec()).fetch_optional(self.0.pool()).await.map_err(|_| Invalid::Unavailable)?;
            let Some((account, scope, revision, expires, due)) = row else {
                return Ok(None);
            };
            if due {
                sqlx::query("UPDATE convs.sessions SET last_seen_at=now() WHERE id=$1 AND revoked_at IS NULL AND last_seen_at<now()-interval '5 minutes'")
                .bind(scope).execute(self.0.pool()).await.map_err(|_| Invalid::Unavailable)?;
            }
            Ok(Some(SessionRecord {
                account: AccountId::try_from(account).map_err(|_| Invalid::Unavailable)?,
                scope: SessionId::try_from(scope).map_err(|_| Invalid::Unavailable)?,
                policy_revision: Revision::try_from(revision).map_err(|_| Invalid::Unavailable)?,
                expires_at: u64::try_from(expires).map_err(|_| Invalid::Unavailable)?,
                revoked: false,
            }))
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Register {
    email: String,
    handle: String,
    display_name: String,
    password: String,
    invitation: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SignIn {
    identity: String,
    password: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Factor {
    token: String,
    code: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Address {
    email: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Proof {
    token: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reset {
    token: String,
    password: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Credential {
    password: String,
    factor: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewPassword {
    password: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Otp {
    code: String,
}

async fn register(auth: &Identity, db: &Db, input: Register) -> Result<Response> {
    if auth.mode == Registration::Closed || crate::moderation::registration_paused(db).await? {
        return Err(Code::Denied);
    }
    let address = email(&input.email)?;
    let handle = handle(&input.handle)?;
    if crate::profiles::reserved_handle(&handle) {
        return Err(Code::InvalidValue);
    }
    let name = input.display_name.trim();
    if name.is_empty() || name.len() > 160 || name.chars().any(char::is_control) {
        return Err(Code::InvalidValue);
    }
    auth.limit("register", &address, 4)?;
    auth.limit("register-global", "", 20)?;
    let password = auth.passwords.hash(input.password).await?;
    let mut tx = db.begin().await.map_err(db_error)?;
    if crate::moderation::controls(&mut tx)
        .await?
        .registration_paused
    {
        return Err(Code::Denied);
    }
    if auth.mode == Registration::InviteOnly || input.invitation.is_some() {
        let digest = crypto::digest(input.invitation.as_deref().ok_or(Code::Denied)?)
            .map_err(|_| Code::Denied)?;
        let rows=sqlx::query("UPDATE convs.invitations SET consumed_at=now() WHERE digest=$1 AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at>now() AND NOT convs.has_sanction(inviter_id,'suspend') AND NOT convs.has_sanction(inviter_id,'restrict')")
            .bind(digest).execute(&mut *tx).await.map_err(db_error)?.rows_affected();
        if rows != 1 {
            return Err(Code::Denied);
        }
    }
    let account = Uuid::new_v4();
    let inserted=sqlx::query("INSERT INTO convs.accounts(id,email,handle,display_name,password_hash) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING")
        .bind(account).bind(&address).bind(handle).bind(name).bind(password).execute(&mut *tx).await;
    let created = match inserted {
        Ok(result) => result.rows_affected(),
        Err(e)
            if e.as_database_error()
                .is_some_and(|e| e.is_unique_violation()) =>
        {
            return Ok(accepted());
        }
        Err(_) => return Err(Code::Unavailable),
    };
    if created == 0 {
        return Ok(accepted());
    } // Dropping the transaction restores an unused invitation.
    auth.proof(&mut tx, account, 1, "verify", &address, None)
        .await?;
    tx.commit().await.map_err(db_error)?;
    Ok(accepted())
}
async fn request_proof(
    auth: &Identity,
    db: &Db,
    input: Address,
    purpose: &str,
) -> Result<Response> {
    let start = tokio::time::Instant::now();
    let address = email(&input.email)?;
    auth.limit(purpose, &address, 3)?;
    auth.limit("mail-global", "", 30)?;
    let mut tx = db.begin().await.map_err(db_error)?;
    let row:Option<(Uuid,i64)>=sqlx::query_as("SELECT id,credential_revision FROM convs.accounts WHERE email=$1 AND (verified_at IS NOT NULL)=($2='reset') FOR UPDATE")
        .bind(&address).bind(purpose).fetch_optional(&mut *tx).await.map_err(db_error)?;
    if let Some((id, revision)) = row {
        auth.proof(&mut tx, id, revision, purpose, &address, None)
            .await?;
    }
    tx.commit().await.map_err(db_error)?;
    tokio::time::sleep_until(start + Duration::from_millis(150)).await;
    Ok(accepted())
}
async fn consume_proof(
    tx: &mut Tx,
    digest: Vec<u8>,
    purpose: &str,
) -> Result<(Account, Option<String>)> {
    // All credential mutations lock the account before changing its proofs.
    let account:Uuid=sqlx::query_scalar("SELECT account_id FROM convs.auth_proofs WHERE digest=$1 AND purpose=$2 AND consumed_at IS NULL AND expires_at>now()")
        .bind(&digest).bind(purpose).fetch_optional(&mut **tx).await.map_err(db_error)?.ok_or(Code::InvalidValue)?;
    let account = lock_account(tx, account).await?;
    let proof:Option<(Option<String>,)>=sqlx::query_as("UPDATE convs.auth_proofs SET consumed_at=now() WHERE digest=$1 AND purpose=$2 AND account_id=$3 AND revision=$4 AND consumed_at IS NULL AND expires_at>now() RETURNING new_email")
        .bind(digest).bind(purpose).bind(account.id).bind(account.credential_revision).fetch_optional(&mut **tx).await.map_err(db_error)?;
    Ok((account, proof.ok_or(Code::InvalidValue)?.0))
}
async fn verify(auth: &Identity, db: &Db, input: Proof) -> Result<Response> {
    auth.limit("verify-global", "", 40)?;
    let mut tx = db.begin().await.map_err(db_error)?;
    let (a, _) = consume_proof(&mut tx, crypto::digest(&input.token)?, "verify").await?;
    sqlx::query("UPDATE convs.accounts SET verified_at=now() WHERE id=$1 AND verified_at IS NULL")
        .bind(a.id)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    Ok(ok())
}
async fn sign_in(auth: &Identity, db: &Db, input: SignIn, viewer: Viewer) -> Result<Response> {
    if viewer.account().is_some() {
        return Err(Code::Conflict);
    }
    let ident = identity(&input.identity)?;
    auth.limit("login", &ident, 8)?;
    auth.limit("login-global", "", 40)?;
    let found: Option<Account> =
        sqlx::query_as("SELECT id,email,password_hash,verified_at IS NOT NULL AS verified,privileged,credential_revision,factor_secret,factor_step FROM convs.accounts WHERE email=$1 OR handle=$1")
            .bind(&ident)
            .fetch_optional(db.pool())
            .await
            .map_err(db_error)?;
    if !auth
        .passwords
        .verify(
            input.password,
            found.as_ref().map(|a| a.password_hash.clone()),
        )
        .await?
    {
        return Err(Code::AuthenticationRequired);
    }
    let before = found.ok_or(Code::AuthenticationRequired)?;
    let mut tx = db.begin().await.map_err(db_error)?;
    let a = lock_account(&mut tx, before.id).await?;
    if !a.verified
        || a.credential_revision != before.credential_revision
        || a.password_hash != before.password_hash
        || a.privileged && a.factor_secret.is_none()
    {
        return Err(Code::AuthenticationRequired);
    }
    if a.factor_secret.is_some() {
        let token = crypto::token()?;
        sqlx::query("INSERT INTO convs.auth_proofs(digest,account_id,purpose,revision,expires_at) VALUES($1,$2,'factor',$3,now()+interval '5 minutes')")
            .bind(crypto::digest(&token)?).bind(a.id).bind(a.credential_revision).execute(&mut *tx).await.map_err(db_error)?;
        tx.commit().await.map_err(db_error)?;
        return Ok(display(json!({"status":"factor_required","token":token})));
    }
    let header = create_session(&mut tx, a.id).await?;
    tx.commit().await.map_err(db_error)?;
    Ok(with_cookie(ok(), header))
}
async fn login_factor(auth: &Identity, db: &Db, input: Factor) -> Result<Response> {
    auth.limit("factor-global", "", 40)?;
    let mut tx = db.begin().await.map_err(db_error)?;
    let (a, _) = consume_proof(&mut tx, crypto::digest(&input.token)?, "factor")
        .await
        .map_err(|e| {
            if matches!(e, Code::InvalidValue) {
                Code::AuthenticationRequired
            } else {
                e
            }
        })?;
    auth.limit("factor", &a.id.to_string(), 6)?;
    if !a.verified || a.factor_secret.is_none() {
        return Err(Code::AuthenticationRequired);
    }
    check_factor(auth, &mut tx, &a, Some(&input.code)).await?;
    let header = create_session(&mut tx, a.id).await?;
    tx.commit().await.map_err(db_error)?;
    Ok(with_cookie(ok(), header))
}
async fn reset(auth: &Identity, db: &Db, input: Reset) -> Result<Response> {
    auth.limit("reset-global", "", 20)?;
    let digest = crypto::digest(&input.token)?;
    let password = auth.passwords.hash(input.password).await?;
    let mut tx = db.begin().await.map_err(db_error)?;
    let (a, _) = consume_proof(&mut tx, digest, "reset").await?;
    sqlx::query("UPDATE convs.accounts SET password_hash=$2,credential_revision=credential_revision+1 WHERE id=$1").bind(a.id).bind(password).execute(&mut *tx).await.map_err(db_error)?;
    revoke_all(&mut tx, a.id).await?;
    auth.notice(&mut tx, &a.email, "Your password was reset")
        .await?;
    tx.commit().await.map_err(db_error)?;
    Ok(with_cookie(ok(), clear_cookie()))
}
async fn reauth(auth: &Identity, db: &Db, viewer: Viewer, input: Credential) -> Result<Response> {
    let (id, scope) = member(viewer)?;
    auth.limit("reauth", &id.to_string(), 8)?;
    let hash: Option<String> =
        sqlx::query_scalar("SELECT password_hash FROM convs.accounts WHERE id=$1")
            .bind(id)
            .fetch_optional(db.pool())
            .await
            .map_err(db_error)?;
    let Some(hash) = hash else {
        return Err(Code::AuthenticationRequired);
    };
    if !auth
        .passwords
        .verify(input.password, Some(hash.clone()))
        .await?
    {
        return Err(Code::AuthenticationRequired);
    }
    let mut tx = db.begin().await.map_err(db_error)?;
    let a = active_session(&mut tx, viewer, false).await?;
    if a.password_hash != hash {
        return Err(Code::AuthenticationRequired);
    }
    check_factor(auth, &mut tx, &a, input.factor.as_deref()).await?;
    sqlx::query("UPDATE convs.sessions SET revoked_at=now() WHERE id=$1 AND account_id=$2")
        .bind(scope)
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
    let header = create_session(&mut tx, id).await?;
    tx.commit().await.map_err(db_error)?;
    Ok(with_cookie(ok(), header))
}
async fn change_password(
    auth: &Identity,
    db: &Db,
    viewer: Viewer,
    input: NewPassword,
) -> Result<Response> {
    let (id, _) = member(viewer)?;
    auth.limit("change-password", &id.to_string(), 4)?;
    let password = auth.passwords.hash(input.password).await?;
    let mut tx = db.begin().await.map_err(db_error)?;
    let a = active_session(&mut tx, viewer, true).await?;
    sqlx::query("UPDATE convs.accounts SET password_hash=$2,credential_revision=credential_revision+1 WHERE id=$1").bind(id).bind(password).execute(&mut *tx).await.map_err(db_error)?;
    revoke_all(&mut tx, id).await?;
    auth.notice(&mut tx, &a.email, "Your password was changed")
        .await?;
    let header = create_session(&mut tx, id).await?;
    tx.commit().await.map_err(db_error)?;
    Ok(with_cookie(ok(), header))
}
async fn change_email(
    auth: &Identity,
    db: &Db,
    viewer: Viewer,
    input: Address,
) -> Result<Response> {
    let address = email(&input.email)?;
    let (id, _) = member(viewer)?;
    auth.limit("change-address", &id.to_string(), 3)?;
    auth.limit("email-target", &address, 3)?;
    let mut tx = db.begin().await.map_err(db_error)?;
    let a = active_session(&mut tx, viewer, true).await?;
    let used: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM convs.accounts WHERE email=$1)")
            .bind(&address)
            .fetch_one(&mut *tx)
            .await
            .map_err(db_error)?;
    if !used {
        auth.proof(
            &mut tx,
            id,
            a.credential_revision,
            "email",
            &address,
            Some(&address),
        )
        .await?;
    }
    tx.commit().await.map_err(db_error)?;
    Ok(accepted())
}
async fn confirm_email(auth: &Identity, db: &Db, viewer: Viewer, input: Proof) -> Result<Response> {
    let (id, _) = member(viewer)?;
    auth.limit("email-confirm", &id.to_string(), 8)?;
    let mut tx = db.begin().await.map_err(db_error)?;
    let a = active_session(&mut tx, viewer, true).await?;
    let (proof, target) = consume_proof(&mut tx, crypto::digest(&input.token)?, "email").await?;
    if proof.id != a.id {
        return Err(Code::InvalidValue);
    }
    let target = target.ok_or(Code::InvalidValue)?;
    let updated=sqlx::query("UPDATE convs.accounts SET email=$2,verified_at=now(),credential_revision=credential_revision+1 WHERE id=$1").bind(id).bind(target).execute(&mut *tx).await;
    if let Err(e) = updated {
        return Err(
            if e.as_database_error()
                .is_some_and(|e| e.is_unique_violation())
            {
                Code::Conflict
            } else {
                Code::Unavailable
            },
        );
    }
    revoke_all(&mut tx, id).await?;
    auth.notice(&mut tx, &a.email, "Your sign-in address was changed")
        .await?;
    let header = create_session(&mut tx, id).await?;
    tx.commit().await.map_err(db_error)?;
    Ok(with_cookie(ok(), header))
}
async fn enroll(auth: &Identity, db: &Db, viewer: Viewer) -> Result<Response> {
    let (id, _) = member(viewer)?;
    auth.limit("enrollment", &id.to_string(), 4)?;
    let mut tx = db.begin().await.map_err(db_error)?;
    let a = active_session(&mut tx, viewer, true).await?;
    if a.factor_secret.is_some() {
        return Err(Code::Conflict);
    }
    let (seed, encoded) = crypto::factor_seed()?;
    let encrypted = auth.factor.seal(id.as_bytes(), &seed)?;
    sqlx::query("INSERT INTO convs.factor_enrollments(account_id,secret,revision,expires_at) VALUES($1,$2,$3,now()+interval '10 minutes') ON CONFLICT(account_id) DO UPDATE SET secret=excluded.secret,revision=excluded.revision,expires_at=excluded.expires_at")
        .bind(id).bind(encrypted).bind(a.credential_revision).execute(&mut *tx).await.map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    Ok(display(
        json!({"secret":encoded,"algorithm":"SHA1","digits":6,"period":30}),
    ))
}
async fn confirm_enroll(auth: &Identity, db: &Db, viewer: Viewer, input: Otp) -> Result<Response> {
    let (id, _) = member(viewer)?;
    auth.limit("enroll-confirm", &id.to_string(), 8)?;
    let mut tx = db.begin().await.map_err(db_error)?;
    let a = active_session(&mut tx, viewer, true).await?;
    if a.factor_secret.is_some() {
        return Err(Code::Conflict);
    }
    let secret:Vec<u8>=sqlx::query_scalar("DELETE FROM convs.factor_enrollments WHERE account_id=$1 AND revision=$2 AND expires_at>now() RETURNING secret").bind(id).bind(a.credential_revision).fetch_optional(&mut *tx).await.map_err(db_error)?.ok_or(Code::InvalidValue)?;
    let seed = auth.factor.open(id.as_bytes(), &secret)?;
    let step = crypto::factor_step(&seed, &input.code, request::unix_time(), -1)?
        .ok_or(Code::InvalidValue)?;
    sqlx::query("UPDATE convs.accounts SET factor_secret=$2,factor_step=$3,credential_revision=credential_revision+1 WHERE id=$1").bind(id).bind(secret).bind(step).execute(&mut *tx).await.map_err(db_error)?;
    let mut codes = Vec::new();
    for _ in 0..10 {
        let code = crypto::token()?;
        sqlx::query("INSERT INTO convs.recovery_codes(account_id,digest) VALUES($1,$2)")
            .bind(id)
            .bind(crypto::digest(&code)?)
            .execute(&mut *tx)
            .await
            .map_err(db_error)?;
        codes.push(code);
    }
    revoke_all(&mut tx, id).await?;
    let header = create_session(&mut tx, id).await?;
    auth.notice(&mut tx, &a.email, "Two-factor authentication was enabled")
        .await?;
    tx.commit().await.map_err(db_error)?;
    Ok(with_cookie(
        display(json!({"recovery_codes":codes})),
        header,
    ))
}
async fn disable_factor(auth: &Identity, db: &Db, viewer: Viewer, input: Otp) -> Result<Response> {
    let (id, _) = member(viewer)?;
    auth.limit("disable-factor", &id.to_string(), 5)?;
    let mut tx = db.begin().await.map_err(db_error)?;
    let a = active_session(&mut tx, viewer, true).await?;
    if a.privileged || a.factor_secret.is_none() {
        return Err(Code::Denied);
    }
    check_factor(auth, &mut tx, &a, Some(&input.code)).await?;
    sqlx::query("UPDATE convs.accounts SET factor_secret=NULL,factor_step=-1,credential_revision=credential_revision+1 WHERE id=$1").bind(id).execute(&mut *tx).await.map_err(db_error)?;
    sqlx::query("DELETE FROM convs.recovery_codes WHERE account_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
    revoke_all(&mut tx, id).await?;
    let header = create_session(&mut tx, id).await?;
    auth.notice(&mut tx, &a.email, "Two-factor authentication was disabled")
        .await?;
    tx.commit().await.map_err(db_error)?;
    Ok(with_cookie(ok(), header))
}
async fn invite(auth: &Identity, db: &Db, viewer: Viewer) -> Result<Response> {
    if auth.mode == Registration::Closed {
        return Err(Code::Denied);
    }
    let (id, _) = member(viewer)?;
    auth.limit("invite", &id.to_string(), 5)?;
    let mut tx = db.begin().await.map_err(db_error)?;
    active_session(&mut tx, viewer, false).await?;
    crate::moderation::new_social_write(&mut tx, id).await?;
    if crate::moderation::controls(&mut tx)
        .await?
        .registration_paused
    {
        return Err(Code::Denied);
    }
    let count:i64=sqlx::query_scalar("SELECT count(*) FROM convs.invitations WHERE inviter_id=$1 AND revoked_at IS NULL AND consumed_at IS NULL AND expires_at>now()").bind(id).fetch_one(&mut *tx).await.map_err(db_error)?;
    if count >= 10 {
        return Err(Code::Throttled);
    }
    let token = crypto::token()?;
    let invitation = Uuid::new_v4();
    sqlx::query("INSERT INTO convs.invitations(id,inviter_id,digest) VALUES($1,$2,$3)")
        .bind(invitation)
        .bind(id)
        .bind(crypto::digest(&token)?)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
    tx.commit().await.map_err(db_error)?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"id":invitation,"token":token})),
    )
        .into_response())
}
async fn list(db: &Db, viewer: Viewer, which: &str) -> Result<Response> {
    let (id, scope) = member(viewer)?;
    let mut tx = db.begin().await.map_err(db_error)?;
    let a = active_session(&mut tx, viewer, false).await?;
    let body = match which {
        "sessions" => {
            let rows:Vec<(Uuid,i64,i64,i64)>=sqlx::query_as("SELECT id,extract(epoch from created_at)::bigint,extract(epoch from last_seen_at)::bigint,extract(epoch from expires_at)::bigint FROM convs.sessions WHERE account_id=$1 AND revoked_at IS NULL AND expires_at>now() ORDER BY last_seen_at DESC,id LIMIT 20").bind(id).fetch_all(&mut *tx).await.map_err(db_error)?;
            json!({"sessions":rows.into_iter().map(|(id,created,activity,expires)|json!({"id":id,"current":id==scope,"created_at":created,"last_seen_at":activity,"expires_at":expires})).collect::<Vec<_>>()})
        }
        "invitations" => {
            let rows:Vec<(Uuid,i64,String)>=sqlx::query_as("SELECT id,extract(epoch from expires_at)::bigint,CASE WHEN consumed_at IS NOT NULL THEN 'used' WHEN revoked_at IS NOT NULL THEN 'revoked' WHEN expires_at<=now() THEN 'expired' ELSE 'available' END FROM convs.invitations WHERE inviter_id=$1 ORDER BY created_at DESC LIMIT 50").bind(id).fetch_all(&mut *tx).await.map_err(db_error)?;
            json!({"invitations":rows.into_iter().map(|(id,expires,status)|json!({"id":id,"expires_at":expires,"status":status})).collect::<Vec<_>>()})
        }
        "security" => {
            json!({"email":a.email,"factor_enabled":a.factor_secret.is_some(),"privileged":a.privileged})
        }
        _ => return Err(Code::NotFound),
    };
    tx.commit().await.map_err(db_error)?;
    Ok(display(body))
}
async fn revoke(db: &Db, viewer: Viewer, which: &str, target: Uuid) -> Result<Response> {
    let (id, scope) = member(viewer)?;
    let mut tx = db.begin().await.map_err(db_error)?;
    active_session(&mut tx, viewer, false).await?;
    let changed = if which == "sessions" {
        sqlx::query("UPDATE convs.sessions SET revoked_at=now() WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL").bind(target).bind(id).execute(&mut *tx).await.map_err(db_error)?.rows_affected()
    } else {
        sqlx::query("UPDATE convs.invitations SET revoked_at=now() WHERE id=$1 AND inviter_id=$2 AND revoked_at IS NULL AND consumed_at IS NULL AND expires_at>now()").bind(target).bind(id).execute(&mut *tx).await.map_err(db_error)?.rows_affected()
    };
    if changed == 0 {
        return Err(Code::NotFound);
    }
    tx.commit().await.map_err(db_error)?;
    Ok(if which == "sessions" && scope == target {
        with_cookie(ok(), clear_cookie())
    } else {
        ok()
    })
}
async fn logout_all(db: &Db, viewer: Viewer) -> Result<Response> {
    let mut tx = db.begin().await.map_err(db_error)?;
    let a = active_session(&mut tx, viewer, false).await?;
    revoke_all(&mut tx, a.id).await?;
    tx.commit().await.map_err(db_error)?;
    Ok(with_cookie(ok(), clear_cookie()))
}
async fn dispatch(
    auth: &Identity,
    db: &Db,
    viewer: Viewer,
    path: &str,
    body: Value,
) -> Result<Response> {
    match path {
        "/api/v1/accounts" => register(auth, db, parse(body)?).await,
        "/api/v1/verifications" => verify(auth, db, parse(body)?).await,
        "/api/v1/verifications/resend" => request_proof(auth, db, parse(body)?, "verify").await,
        "/api/v1/recovery" => request_proof(auth, db, parse(body)?, "reset").await,
        "/api/v1/recovery/complete" => reset(auth, db, parse(body)?).await,
        "/api/v1/sessions" => sign_in(auth, db, parse(body)?, viewer).await,
        "/api/v1/sessions/factor" => {
            if viewer.account().is_some() {
                Err(Code::Conflict)
            } else {
                login_factor(auth, db, parse(body)?).await
            }
        }
        "/api/v1/sessions/reauth" => reauth(auth, db, viewer, parse(body)?).await,
        "/api/v1/sessions/logout-all" => logout_all(db, viewer).await,
        "/api/v1/credentials/password" => change_password(auth, db, viewer, parse(body)?).await,
        "/api/v1/credentials/email" => change_email(auth, db, viewer, parse(body)?).await,
        "/api/v1/credentials/email/confirm" => confirm_email(auth, db, viewer, parse(body)?).await,
        "/api/v1/factors/enrollment" => enroll(auth, db, viewer).await,
        "/api/v1/factors/confirm" => confirm_enroll(auth, db, viewer, parse(body)?).await,
        "/api/v1/factors/disable" => disable_factor(auth, db, viewer, parse(body)?).await,
        "/api/v1/invitations" => invite(auth, db, viewer).await,
        _ => Err(Code::NotFound),
    }
}
async fn mutate(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    OriginalUri(uri): OriginalUri,
    body: std::result::Result<Json<Value>, JsonRejection>,
) -> Response {
    let Some(auth) = state.identity.as_ref() else {
        return error(Code::Unavailable, id, None);
    };
    let Ok(Json(body)) = body else {
        return error(Code::InvalidValue, id, None);
    };
    dispatch(auth, &state.db, viewer, uri.path(), body)
        .await
        .unwrap_or_else(|e| error(e, id, None))
}
async fn read(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    OriginalUri(uri): OriginalUri,
) -> Response {
    let Some(auth) = state.identity.as_ref() else {
        return error(Code::Unavailable, id, None);
    };
    if uri.path() == "/api/v1/registration" {
        return match crate::moderation::registration_paused(&state.db).await {
            Ok(true) => display(json!({"mode":"closed"})),
            Ok(false) => display(json!({"mode":auth.mode.name()})),
            Err(e) => error(e, id, None),
        };
    }
    let which = uri.path().rsplit('/').next().unwrap_or("");
    list(&state.db, viewer, which)
        .await
        .unwrap_or_else(|e| error(e, id, None))
}
async fn remove(
    State(state): State<AppState>,
    Extension(viewer): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    OriginalUri(uri): OriginalUri,
    Path(target): Path<String>,
) -> Response {
    let Ok(target) = Uuid::parse_str(&target) else {
        return error(Code::NotFound, id, None);
    };
    let which = uri.path().split('/').nth(3).unwrap_or("");
    revoke(&state.db, viewer, which, target)
        .await
        .unwrap_or_else(|e| error(e, id, None))
}
pub fn public_path(path: &str, method: &axum::http::Method) -> bool {
    use axum::http::Method;
    matches!(*method, Method::POST)
        && matches!(
            path,
            "/api/v1/accounts"
                | "/api/v1/verifications"
                | "/api/v1/verifications/resend"
                | "/api/v1/recovery"
                | "/api/v1/recovery/complete"
                | "/api/v1/sessions"
                | "/api/v1/sessions/factor"
        )
        || matches!(*method, Method::GET) && path == "/api/v1/registration"
}
pub fn routes(mut router: Router<AppState>) -> Router<AppState> {
    for path in [
        "/api/v1/accounts",
        "/api/v1/verifications",
        "/api/v1/verifications/resend",
        "/api/v1/recovery",
        "/api/v1/recovery/complete",
        "/api/v1/sessions/factor",
        "/api/v1/sessions/reauth",
        "/api/v1/sessions/logout-all",
        "/api/v1/credentials/password",
        "/api/v1/credentials/email",
        "/api/v1/credentials/email/confirm",
        "/api/v1/factors/enrollment",
        "/api/v1/factors/confirm",
        "/api/v1/factors/disable",
    ] {
        router = router.route(path, post(mutate));
    }
    router
        .route("/api/v1/registration", get(read))
        .route("/api/v1/security", get(read))
        .route("/api/v1/sessions", get(read).post(mutate))
        .route("/api/v1/invitations", get(read).post(mutate))
        .route("/api/v1/sessions/{id}", delete(remove))
        .route("/api/v1/invitations/{id}", delete(remove))
}
