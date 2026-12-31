use crate::{
    db::Db,
    policy::Viewer,
    request::{self, CursorCodec, Origins, RateLimit, SessionDirectory},
};
use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, Request, State},
    http::{HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
};
use convs_core::ids::RequestId;
use serde::Serialize;
use std::{
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Instant,
};

pub const LIVE: &str = "/api/v1/health/live";
pub const READY: &str = "/api/v1/health/ready";
const MAX_BYTES: u64 = 1_048_576;

#[derive(Clone, Copy, Debug)]
pub enum Code {
    BadRequest,
    AuthenticationRequired,
    Denied,
    NotFound,
    MethodNotAllowed,
    Conflict,
    TooLarge,
    InvalidValue,
    Throttled,
    Unavailable,
}
impl Code {
    fn status(self) -> StatusCode {
        match self {
            Self::BadRequest => StatusCode::BAD_REQUEST,
            Self::AuthenticationRequired => StatusCode::UNAUTHORIZED,
            Self::Denied => StatusCode::FORBIDDEN,
            Self::NotFound => StatusCode::NOT_FOUND,
            Self::MethodNotAllowed => StatusCode::METHOD_NOT_ALLOWED,
            Self::Conflict => StatusCode::CONFLICT,
            Self::TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
            Self::InvalidValue => StatusCode::UNPROCESSABLE_ENTITY,
            Self::Throttled => StatusCode::TOO_MANY_REQUESTS,
            Self::Unavailable => StatusCode::SERVICE_UNAVAILABLE,
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::BadRequest => "bad_request",
            Self::AuthenticationRequired => "authentication_required",
            Self::Denied => "denied",
            Self::NotFound => "not_found",
            Self::MethodNotAllowed => "method_not_allowed",
            Self::Conflict => "conflict",
            Self::TooLarge => "payload_too_large",
            Self::InvalidValue => "invalid_value",
            Self::Throttled => "rate_limited",
            Self::Unavailable => "temporarily_unavailable",
        }
    }
}
#[derive(Clone, Copy, Debug)]
pub enum Field {
    PageSize,
    Cursor,
    RequestKey,
    Revision,
    Text,
}
impl Field {
    fn name(self) -> &'static str {
        match self {
            Self::PageSize => "page_size",
            Self::Cursor => "cursor",
            Self::RequestKey => "request_key",
            Self::Revision => "revision",
            Self::Text => "text",
        }
    }
}
#[derive(Serialize)]
struct FieldError {
    field: &'static str,
    code: &'static str,
}
#[derive(Serialize)]
struct ErrorBody {
    code: &'static str,
    request_id: RequestId,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    fields: Vec<FieldError>,
}
pub fn error(code: Code, id: RequestId, field: Option<Field>) -> Response {
    let fields = field
        .map(|x| FieldError {
            field: x.name(),
            code: "invalid",
        })
        .into_iter()
        .collect();
    let mut response = (
        code.status(),
        Json(ErrorBody {
            code: code.name(),
            request_id: id,
            fields,
        }),
    )
        .into_response();
    if matches!(code, Code::Throttled) {
        response
            .headers_mut()
            .insert(header::RETRY_AFTER, HeaderValue::from_static("1"));
    }
    response
}

#[derive(Default)]
pub struct Metrics {
    requests: AtomicU64,
    denied: AtomicU64,
    throttled: AtomicU64,
    failures: AtomicU64,
    elapsed_us: AtomicU64,
}
impl Metrics {
    fn record(&self, status: StatusCode, start: Instant) {
        self.requests.fetch_add(1, Ordering::Relaxed);
        self.elapsed_us.fetch_add(
            start.elapsed().as_micros().min(u64::MAX as u128) as u64,
            Ordering::Relaxed,
        );
        if matches!(
            status,
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND
        ) {
            self.denied.fetch_add(1, Ordering::Relaxed);
        }
        if status == StatusCode::TOO_MANY_REQUESTS {
            self.throttled.fetch_add(1, Ordering::Relaxed);
        }
        if status.is_server_error() {
            self.failures.fetch_add(1, Ordering::Relaxed);
        }
    }
    pub fn report(&self, db: &Db) {
        let stats = db.snapshot();
        println!(
            "convs: requests={} denied={} throttled={} failures={} elapsed_us={} acquisitions={} acquire_us={} acquire_failures={}",
            self.requests.load(Ordering::Relaxed),
            self.denied.load(Ordering::Relaxed),
            self.throttled.load(Ordering::Relaxed),
            self.failures.load(Ordering::Relaxed),
            self.elapsed_us.load(Ordering::Relaxed),
            stats.acquisitions,
            stats.acquire_us,
            stats.acquire_failures
        );
    }
}

#[derive(Clone)]
pub struct AppState {
    pub db: Db,
    origins: Origins,
    sessions: Arc<dyn SessionDirectory>,
    rate: Arc<RateLimit>,
    pub metrics: Arc<Metrics>,
    pub cursor: Option<Arc<CursorCodec>>,
    pub identity: Option<crate::identity::Identity>,
}
impl AppState {
    pub fn new(
        db: Db,
        origins: Origins,
        sessions: Arc<dyn SessionDirectory>,
        cursor: Option<CursorCodec>,
    ) -> Self {
        Self {
            db,
            origins,
            sessions,
            rate: Arc::new(RateLimit::default()),
            metrics: Arc::new(Metrics::default()),
            cursor: cursor.map(Arc::new),
            identity: None,
        }
    }
}

async fn guard(State(state): State<AppState>, mut req: Request, next: Next) -> Response {
    let start = Instant::now();
    let id = RequestId::new();
    let method = req.method().clone();
    let is_health = matches!(req.uri().path(), LIVE | READY);
    let mut response = if state.origins.check(&method, req.headers()).is_err() {
        error(Code::Denied, id, None)
    } else if req.headers().get(header::CONTENT_LENGTH).is_some_and(|v| {
        v.to_str()
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .is_none_or(|v| {
                v > if req.uri().path() == "/api/v1/photos/upload" {
                    crate::photos::LIMIT as u64
                } else {
                    MAX_BYTES
                }
            })
    }) {
        error(Code::TooLarge, id, None)
    } else if !is_health && state.rate.check_global(Instant::now()).is_err() {
        error(Code::Throttled, id, None)
    } else {
        let mut stale_cookie = false;
        let viewer = if is_health {
            Ok(Viewer::Anonymous)
        } else {
            request::viewer(req.headers(), state.sessions.as_ref(), request::unix_time()).await
        };
        let viewer = if matches!(viewer, Err(request::Invalid::Session))
            && state.identity.is_some()
            && crate::identity::public_path(req.uri().path(), &method)
        {
            stale_cookie = true;
            Ok(Viewer::Anonymous)
        } else {
            viewer
        };
        match viewer {
            Err(request::Invalid::Unavailable) => error(Code::Unavailable, id, None),
            Err(_) => {
                let mut response = error(Code::AuthenticationRequired, id, None);
                if state.identity.is_some() {
                    response
                        .headers_mut()
                        .insert(header::SET_COOKIE, crate::identity::clear_cookie());
                }
                response
            }
            Ok(viewer) => {
                if !is_health && state.rate.check_actor(viewer, Instant::now()).is_err() {
                    error(Code::Throttled, id, None)
                } else {
                    req.extensions_mut().insert(id);
                    req.extensions_mut().insert(viewer);
                    let mut response = next.run(req).await;
                    if stale_cookie && !response.headers().contains_key(header::SET_COOKIE) {
                        response
                            .headers_mut()
                            .insert(header::SET_COOKIE, crate::identity::clear_cookie());
                    }
                    response
                }
            }
        }
    };
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    response
        .headers_mut()
        .insert(header::VARY, HeaderValue::from_static("Cookie"));
    if let Ok(value) = HeaderValue::from_str(&id.to_string()) {
        response.headers_mut().insert("x-request-id", value);
    }
    state.metrics.record(response.status(), start);
    response
}

async fn live() -> Response {
    (StatusCode::OK, Json(serde_json::json!({"status":"ok"}))).into_response()
}
async fn ready(State(state): State<AppState>, Extension(id): Extension<RequestId>) -> Response {
    if state.db.ready().await {
        live().await
    } else {
        error(Code::Unavailable, id, None)
    }
}
async fn get_viewer(Extension(viewer): Extension<Viewer>) -> Json<Viewer> {
    Json(viewer)
}
async fn missing(Extension(id): Extension<RequestId>) -> Response {
    error(Code::NotFound, id, None)
}
async fn method_not_allowed(Extension(id): Extension<RequestId>) -> Response {
    error(Code::MethodNotAllowed, id, None)
}

fn base_routes(include_viewer: bool) -> Router<AppState> {
    let router = Router::new()
        .route(LIVE, get(live))
        .route(READY, get(ready));
    if include_viewer {
        router.route("/api/v1/viewer", get(get_viewer))
    } else {
        router
    }
}
fn protect(router: Router<AppState>, state: AppState) -> Router {
    router
        .fallback(missing)
        .method_not_allowed_fallback(method_not_allowed)
        .layer(DefaultBodyLimit::max(MAX_BYTES as usize))
        .layer(middleware::from_fn_with_state(state.clone(), guard))
        .with_state(state)
}
pub fn routes(state: AppState, include_viewer: bool) -> Router {
    let router = base_routes(include_viewer);
    let router = if include_viewer && state.identity.is_some() {
        crate::moderation::routes(crate::connections::routes(crate::profiles::routes(
            crate::photos::routes(crate::identity::routes(router)),
        )))
    } else {
        router
    };
    protect(router, state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        policy::{self, Resource, Visibility},
        request::{NoSessions, SessionFuture, SessionRecord, sha256},
    };
    use axum::{
        body::{Body, to_bytes},
        http::{Method, Request},
    };
    use convs_core::ids::{AccountId, ResourceId, Revision, SessionId};
    use sqlx::postgres::PgPoolOptions;
    use tower::ServiceExt;
    fn state(sessions: Arc<dyn SessionDirectory>) -> AppState {
        AppState::new(
            Db::from_pool(
                PgPoolOptions::new()
                    .connect_lazy("postgres://unused@127.0.0.1/convs")
                    .unwrap(),
            ),
            Origins::local(8080),
            sessions,
            None,
        )
    }
    #[tokio::test]
    async fn health_and_versioned_errors_have_safe_headers() {
        let app = routes(state(Arc::new(NoSessions)), true);
        let res = app
            .clone()
            .oneshot(Request::builder().uri(LIVE).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers()[header::CACHE_CONTROL], "private, no-store");
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(LIVE)
                    .method(Method::POST)
                    .header(header::ORIGIN, "http://localhost:8080")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::METHOD_NOT_ALLOWED);
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(LIVE)
                    .method(Method::POST)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::FORBIDDEN);
        let res = app
            .oneshot(
                Request::builder()
                    .uri("/api/v1/nonexistent")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND);
        let request_id = res.headers()["x-request-id"].clone();
        let body: serde_json::Value =
            serde_json::from_slice(&to_bytes(res.into_body(), 8192).await.unwrap()).unwrap();
        assert_eq!(body["code"], "not_found");
        assert_eq!(body["request_id"], request_id.to_str().unwrap());
    }
    struct Fixtures {
        a: SessionRecord,
        b: SessionRecord,
    }
    impl SessionDirectory for Fixtures {
        fn find(&self, digest: [u8; 32]) -> SessionFuture<'_> {
            Box::pin(async move {
                Ok(if digest == sha256("ab".repeat(32).as_bytes()) {
                    Some(self.a)
                } else if digest == sha256("cd".repeat(32).as_bytes()) {
                    Some(self.b)
                } else {
                    None
                })
            })
        }
    }
    async fn direct(
        Extension(viewer): Extension<Viewer>,
        Extension(id): Extension<RequestId>,
        Extension(rows): Extension<Arc<Vec<Resource>>>,
        axum::extract::Path(resource): axum::extract::Path<ResourceId>,
    ) -> Response {
        rows.iter()
            .find(|r| r.id == resource)
            .and_then(|r| policy::project(viewer, r))
            .map(|r| Json(r).into_response())
            .unwrap_or_else(|| error(Code::NotFound, id, None))
    }
    async fn list(
        Extension(viewer): Extension<Viewer>,
        Extension(rows): Extension<Arc<Vec<Resource>>>,
    ) -> Response {
        Json(policy::visible_page(viewer, &rows, None, 20)).into_response()
    }
    #[tokio::test]
    async fn two_viewers_cannot_read_each_others_private_objects_through_http() {
        let a = AccountId::new();
        let b = AccountId::new();
        let record = |account| SessionRecord {
            account,
            scope: SessionId::new(),
            policy_revision: Revision::INITIAL,
            expires_at: u64::MAX,
            revoked: false,
        };
        let a_row = Resource {
            id: ResourceId::new(),
            owner: a,
            revision: Revision::INITIAL,
            visibility: Visibility::Private,
            title: "a-private".into(),
            owner_note: "a-secret".into(),
        };
        let b_row = Resource {
            id: ResourceId::new(),
            owner: b,
            revision: Revision::INITIAL,
            visibility: Visibility::Private,
            title: "b-private".into(),
            owner_note: "b-secret".into(),
        };
        let a_id = a_row.id;
        let b_id = b_row.id;
        let rows = Arc::new(vec![a_row, b_row]);
        let state = state(Arc::new(Fixtures {
            a: record(a),
            b: record(b),
        }));
        let router = protect(
            base_routes(true)
                .route("/fixture/{id}", get(direct))
                .route("/fixture", get(list))
                .layer(Extension(rows)),
            state,
        );
        for (token, own, other, secret) in [
            ("ab", a_id, b_id, "b-secret"),
            ("cd", b_id, a_id, "a-secret"),
        ] {
            let cookie = format!("__Host-convs_session={}", token.repeat(32));
            for (path, status) in [
                (format!("/fixture/{own}"), StatusCode::OK),
                (format!("/fixture/{other}"), StatusCode::NOT_FOUND),
                ("/fixture".into(), StatusCode::OK),
            ] {
                let res = router
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(path)
                            .header(header::COOKIE, &cookie)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(res.status(), status);
                assert_eq!(res.headers()[header::CACHE_CONTROL], "private, no-store");
                let body = to_bytes(res.into_body(), 8192).await.unwrap();
                assert!(!std::str::from_utf8(&body).unwrap().contains(secret));
            }
        }
    }
}
