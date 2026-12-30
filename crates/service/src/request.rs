use crate::policy::Viewer;
use axum::http::{HeaderMap, Method, header};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use convs_core::ids::{AccountId, ResourceId, Revision, SessionId};
use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    future::Future,
    pin::Pin,
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Invalid {
    Input,
    Cursor,
    Session,
    Unavailable,
    Origin,
    Throttled,
}

pub fn page_size(value: Option<usize>) -> Result<usize, Invalid> {
    match value {
        None => Ok(20),
        Some(n @ 1..=50) => Ok(n),
        _ => Err(Invalid::Input),
    }
}
pub fn validate_text(value: &str, max_bytes: usize) -> Result<&str, Invalid> {
    if value.is_empty()
        || value.len() > max_bytes
        || value.trim().is_empty()
        || value
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
    {
        Err(Invalid::Input)
    } else {
        Ok(value)
    }
}
pub fn sha256(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

pub fn unix_time() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CursorRoute {
    Resources,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct CursorScope {
    pub viewer: Viewer,
    pub route: CursorRoute,
    pub filter: [u8; 32],
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct CursorPayload {
    version: u8,
    binding: [u8; 32],
    after: ResourceId,
    expires: u64,
}

pub struct CursorCodec([u8; 32]);
impl CursorCodec {
    pub fn from_secret(secret: &str) -> Result<Self, Invalid> {
        if !convs_core::valid_secret(secret) {
            return Err(Invalid::Input);
        }
        let mut bytes = [0; 32];
        for (i, b) in bytes.iter_mut().enumerate() {
            *b = u8::from_str_radix(&secret[i * 2..i * 2 + 2], 16).map_err(|_| Invalid::Input)?;
        }
        Ok(Self(bytes))
    }
    fn mac(&self, bytes: &[u8]) -> Hmac<Sha256> {
        let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(&self.0).expect("fixed-length key");
        mac.update(b"convs.cursor.v1\0");
        mac.update(bytes);
        mac
    }
    pub fn issue(
        &self,
        scope: CursorScope,
        after: ResourceId,
        now: u64,
    ) -> Result<String, Invalid> {
        let payload = CursorPayload {
            version: 1,
            binding: sha256(&serde_json::to_vec(&scope).map_err(|_| Invalid::Cursor)?),
            after,
            expires: now.checked_add(900).ok_or(Invalid::Cursor)?,
        };
        let bytes = serde_json::to_vec(&payload).map_err(|_| Invalid::Cursor)?;
        let tag = self.mac(&bytes).finalize().into_bytes();
        Ok(format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(bytes),
            URL_SAFE_NO_PAD.encode(tag)
        ))
    }
    pub fn read(&self, token: &str, scope: CursorScope, now: u64) -> Result<ResourceId, Invalid> {
        if token.len() > 2048 {
            return Err(Invalid::Cursor);
        }
        let (data, tag) = token.split_once('.').ok_or(Invalid::Cursor)?;
        let bytes = URL_SAFE_NO_PAD.decode(data).map_err(|_| Invalid::Cursor)?;
        let tag = URL_SAFE_NO_PAD.decode(tag).map_err(|_| Invalid::Cursor)?;
        self.mac(&bytes)
            .verify_slice(&tag)
            .map_err(|_| Invalid::Cursor)?;
        let payload: CursorPayload = serde_json::from_slice(&bytes).map_err(|_| Invalid::Cursor)?;
        if payload.version != 1
            || payload.binding != sha256(&serde_json::to_vec(&scope).map_err(|_| Invalid::Cursor)?)
            || now >= payload.expires
        {
            return Err(Invalid::Cursor);
        }
        Ok(payload.after)
    }
}

#[derive(Clone, Copy)]
pub struct SessionRecord {
    pub account: AccountId,
    pub scope: SessionId,
    pub policy_revision: Revision,
    pub expires_at: u64,
    pub revoked: bool,
}
pub type SessionFuture<'a> =
    Pin<Box<dyn Future<Output = Result<Option<SessionRecord>, Invalid>> + Send + 'a>>;
pub trait SessionDirectory: Send + Sync {
    fn find(&self, digest: [u8; 32]) -> SessionFuture<'_>;
}
/// Session directory for processes and fixtures that do not accept sessions.
pub struct NoSessions;
impl SessionDirectory for NoSessions {
    fn find(&self, _: [u8; 32]) -> SessionFuture<'_> {
        Box::pin(async { Ok(None) })
    }
}

fn token_digest(headers: &HeaderMap) -> Result<Option<[u8; 32]>, Invalid> {
    let mut found = None;
    let mut total = 0usize;
    for value in headers.get_all(header::COOKIE) {
        let value = value.to_str().map_err(|_| Invalid::Session)?;
        total = total.saturating_add(value.len());
        if total > 4096 {
            return Err(Invalid::Session);
        }
        for pair in value.split(';') {
            let Some((name, token)) = pair.trim().split_once('=') else {
                continue;
            };
            if name != "__Host-convs_session" {
                continue;
            }
            if found.is_some()
                || token.len() != 64
                || !token
                    .bytes()
                    .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
            {
                return Err(Invalid::Session);
            }
            found = Some(sha256(token.as_bytes()));
        }
    }
    Ok(found)
}
pub async fn viewer(
    headers: &HeaderMap,
    directory: &dyn SessionDirectory,
    now: u64,
) -> Result<Viewer, Invalid> {
    let Some(digest) = token_digest(headers)? else {
        return Ok(Viewer::Anonymous);
    };
    let record = directory
        .find(digest)
        .await?
        .filter(|r| !r.revoked && now < r.expires_at)
        .ok_or(Invalid::Session)?;
    Ok(Viewer::Member {
        account: record.account,
        scope: record.scope,
        policy_revision: record.policy_revision,
    })
}

#[derive(Clone)]
pub struct Origins {
    allowed: [String; 2],
}
impl Origins {
    pub fn local(port: u16) -> Self {
        let suffix = if port == 80 {
            String::new()
        } else {
            format!(":{port}")
        };
        Self {
            allowed: [
                format!("http://localhost{suffix}"),
                format!("http://127.0.0.1{suffix}"),
            ],
        }
    }
    pub fn check(&self, method: &Method, headers: &HeaderMap) -> Result<(), Invalid> {
        if matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS) {
            return Ok(());
        }
        let mut origins = headers.get_all(header::ORIGIN).iter();
        let origin = origins
            .next()
            .and_then(|v| v.to_str().ok())
            .ok_or(Invalid::Origin)?;
        if origins.next().is_some() || !self.allowed.iter().any(|x| x == origin) {
            return Err(Invalid::Origin);
        }
        Ok(())
    }
}

struct Bucket {
    tokens: f64,
    at: Instant,
}
impl Bucket {
    fn new(capacity: f64, now: Instant) -> Self {
        Self {
            tokens: capacity,
            at: now,
        }
    }
    fn allow(&mut self, capacity: f64, per_second: f64, now: Instant) -> bool {
        self.tokens = (self.tokens
            + now.saturating_duration_since(self.at).as_secs_f64() * per_second)
            .min(capacity);
        self.at = now;
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            true
        } else {
            false
        }
    }
}
struct Buckets {
    global: Bucket,
    anonymous: Bucket,
    accounts: HashMap<AccountId, Bucket>,
    last_prune: Instant,
}
pub struct RateLimit(Mutex<Buckets>);
impl Default for RateLimit {
    fn default() -> Self {
        let now = Instant::now();
        Self(Mutex::new(Buckets {
            global: Bucket::new(400.0, now),
            anonymous: Bucket::new(30.0, now),
            accounts: HashMap::new(),
            last_prune: now,
        }))
    }
}
impl RateLimit {
    pub fn check_global(&self, now: Instant) -> Result<(), Invalid> {
        let mut state = self.0.lock().map_err(|_| Invalid::Throttled)?;
        if state.global.allow(400.0, 200.0, now) {
            Ok(())
        } else {
            Err(Invalid::Throttled)
        }
    }
    pub fn check(&self, viewer: Viewer, now: Instant) -> Result<(), Invalid> {
        self.check_global(now)?;
        self.check_actor(viewer, now)
    }
    pub fn check_actor(&self, viewer: Viewer, now: Instant) -> Result<(), Invalid> {
        let mut state = self.0.lock().map_err(|_| Invalid::Throttled)?;
        if now.saturating_duration_since(state.last_prune) > Duration::from_secs(60) {
            state
                .accounts
                .retain(|_, b| now.saturating_duration_since(b.at) < Duration::from_secs(300));
            state.last_prune = now;
        }
        let allowed = if let Some(id) = viewer.account() {
            if !state.accounts.contains_key(&id) && state.accounts.len() >= 4096 {
                return Err(Invalid::Throttled);
            }
            state
                .accounts
                .entry(id)
                .or_insert_with(|| Bucket::new(30.0, now))
                .allow(30.0, 10.0, now)
        } else {
            state.anonymous.allow(30.0, 10.0, now)
        };
        if allowed {
            Ok(())
        } else {
            Err(Invalid::Throttled)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn member() -> Viewer {
        Viewer::Member {
            account: AccountId::new(),
            scope: SessionId::new(),
            policy_revision: Revision::INITIAL,
        }
    }
    #[test]
    fn cursor_is_bound_to_viewer_filter_scope_and_expiry() {
        let codec = CursorCodec::from_secret(&"ab".repeat(32)).unwrap();
        let scope = CursorScope {
            viewer: member(),
            route: CursorRoute::Resources,
            filter: sha256(b"one"),
        };
        let id = ResourceId::new();
        let token = codec.issue(scope, id, 100).unwrap();
        assert_eq!(codec.read(&token, scope, 101), Ok(id));
        let Viewer::Member {
            account,
            scope: session_scope,
            ..
        } = scope.viewer
        else {
            panic!("expected member")
        };
        let changed = Viewer::Member {
            account,
            scope: session_scope,
            policy_revision: Revision::INITIAL.next().unwrap(),
        };
        assert!(
            codec
                .read(
                    &token,
                    CursorScope {
                        viewer: changed,
                        ..scope
                    },
                    101
                )
                .is_err()
        );
        assert!(
            codec
                .read(
                    &token,
                    CursorScope {
                        viewer: member(),
                        ..scope
                    },
                    101
                )
                .is_err()
        );
        assert!(
            codec
                .read(
                    &token,
                    CursorScope {
                        filter: sha256(b"two"),
                        ..scope
                    },
                    101
                )
                .is_err()
        );
        assert!(codec.read(&token, scope, 1000).is_err());
        let mut corrupted = token.into_bytes();
        corrupted[0] = if corrupted[0] == b'a' { b'b' } else { b'a' };
        assert!(
            codec
                .read(std::str::from_utf8(&corrupted).unwrap(), scope, 101)
                .is_err()
        );
    }
    #[test]
    fn bounds_origin_and_rate_limit() {
        assert_eq!(page_size(None), Ok(20));
        assert!(page_size(Some(51)).is_err());
        assert!(validate_text("a\0", 20).is_err());
        assert!(validate_text("ä", 1).is_err());
        let origin = Origins::local(8080);
        let mut headers = HeaderMap::new();
        assert!(origin.check(&Method::POST, &headers).is_err());
        headers.insert(header::ORIGIN, "http://localhost:8080".parse().unwrap());
        assert_eq!(origin.check(&Method::POST, &headers), Ok(()));
        headers.insert(
            header::ORIGIN,
            "http://localhost:8080.evil.test".parse().unwrap(),
        );
        assert!(origin.check(&Method::POST, &headers).is_err());
        let limit = RateLimit::default();
        let now = Instant::now();
        for _ in 0..30 {
            assert!(limit.check(Viewer::Anonymous, now).is_ok())
        }
        assert!(limit.check(Viewer::Anonymous, now).is_err());
        assert!(
            limit
                .check(Viewer::Anonymous, now + Duration::from_secs(1))
                .is_ok()
        );
    }
    #[tokio::test]
    async fn signed_out_and_unknown_sessions_are_distinct() {
        let mut headers = HeaderMap::new();
        assert_eq!(
            viewer(&headers, &NoSessions, 1).await,
            Ok(Viewer::Anonymous)
        );
        headers.insert(
            header::COOKIE,
            format!("__Host-convs_session={}", "ab".repeat(32))
                .parse()
                .unwrap(),
        );
        assert_eq!(
            viewer(&headers, &NoSessions, 1).await,
            Err(Invalid::Session)
        );
        headers.append(
            header::COOKIE,
            format!("__Host-convs_session={}", "cd".repeat(32))
                .parse()
                .unwrap(),
        );
        assert_eq!(token_digest(&headers), Err(Invalid::Session));
    }
    #[tokio::test]
    async fn revoked_and_expired_sessions_do_not_resolve() {
        struct Fixture(SessionRecord);
        impl SessionDirectory for Fixture {
            fn find(&self, _: [u8; 32]) -> SessionFuture<'_> {
                Box::pin(async move { Ok(Some(self.0)) })
            }
        }
        let base = SessionRecord {
            account: AccountId::new(),
            scope: SessionId::new(),
            policy_revision: Revision::INITIAL,
            expires_at: 100,
            revoked: false,
        };
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            format!("__Host-convs_session={}", "ab".repeat(32))
                .parse()
                .unwrap(),
        );
        assert!(viewer(&headers, &Fixture(base), 99).await.is_ok());
        assert_eq!(
            viewer(&headers, &Fixture(base), 100).await,
            Err(Invalid::Session)
        );
        assert_eq!(
            viewer(
                &headers,
                &Fixture(SessionRecord {
                    revoked: true,
                    ..base
                }),
                1
            )
            .await,
            Err(Invalid::Session)
        );
    }
}
