//! Private images. Only normalized pixels leave quarantine. File names never come from a request.
use crate::{
    db::Db,
    http::{self, AppState, Code},
    identity,
    policy::Viewer,
};
use axum::{
    Extension, Json, Router,
    body::to_bytes,
    extract::{Path, Query, Request, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use convs_core::ids::RequestId;
use image::{
    DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits, codecs::jpeg::JpegEncoder,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use std::{fs, io::Cursor, path::PathBuf, time::Duration};
use tokio::sync::Semaphore;
use uuid::Uuid;

type Result<T> = std::result::Result<T, Code>;
type Tx = Transaction<'static, Postgres>;
pub const LIMIT: usize = 10 * 1024 * 1024;
static PROCESS: Semaphore = Semaphore::const_new(1);
static READ: Semaphore = Semaphore::const_new(8);
fn db(_: sqlx::Error) -> Code {
    Code::Unavailable
}
fn failure(id: RequestId) -> impl FnOnce(Code) -> Response {
    move |code| http::error(code, id, None)
}
fn file(id: Uuid, size: &str) -> Result<PathBuf> {
    Ok(convs_core::path_from_env("CONVS_MEDIA_DIR")
        .map_err(|_| Code::Unavailable)?
        .join(format!("{id}.{size}.jpg")))
}
async fn begin(app: &AppState, v: Viewer) -> Result<(Tx, Uuid)> {
    let (owner, _) = identity::member(v)?;
    let mut tx = app.db.begin().await.map_err(db)?;
    identity::active_session(&mut tx, v, false).await?;
    if sqlx::query_scalar::<_, bool>("SELECT convs.has_sanction($1,'suspend')")
        .bind(owner)
        .fetch_one(&mut *tx)
        .await
        .map_err(db)?
    {
        return Err(Code::Denied);
    }
    Ok((tx, owner))
}
async fn allowed(tx: &mut Tx, owner: Uuid, upload: bool) -> Result<()> {
    let ok:bool=sqlx::query_scalar("SELECT (NOT $2 OR uploads_enabled) AND NOT convs.has_sanction($1,'restrict') FROM convs.host_controls WHERE singleton FOR SHARE").bind(owner).bind(upload).fetch_one(&mut **tx).await.map_err(db)?;
    if !ok {
        return Err(Code::Denied);
    }
    Ok(())
}
/// Inspect dimensions before decoding. A single worker owns the entire allocation budget.
fn decode(bytes: &[u8]) -> Result<DynamicImage> {
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| Code::InvalidValue)?;
    if !matches!(reader.format(), Some(ImageFormat::Jpeg | ImageFormat::Png)) {
        return Err(Code::InvalidValue);
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(96 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|_| Code::InvalidValue)?;
    let (w, h) = decoder.dimensions();
    if w == 0
        || h == 0
        || u64::from(w) * u64::from(h) > 16_000_000
        || decoder.total_bytes() > 64_000_000
    {
        return Err(Code::TooLarge);
    }
    let orientation = decoder.orientation().map_err(|_| Code::InvalidValue)?;
    let mut img = DynamicImage::from_decoder(decoder).map_err(|_| Code::InvalidValue)?;
    img.apply_orientation(orientation);
    Ok(img)
}
fn write_image(key: Uuid, size: &str, img: &DynamicImage) -> Result<()> {
    let mut bytes = Vec::new();
    JpegEncoder::new_with_quality(&mut bytes, 86)
        .encode_image(&img.to_rgb8())
        .map_err(|_| Code::InvalidValue)?;
    if bytes.len() > LIMIT {
        return Err(Code::TooLarge);
    }
    let mut out = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(file(key, size)?)
        .map_err(|_| Code::Unavailable)?;
    std::io::Write::write_all(&mut out, &bytes)
        .and_then(|_| out.sync_all())
        .map_err(|_| Code::Unavailable)
}
#[derive(Deserialize)]
struct Upload {
    album: Uuid,
    request: Uuid,
}
async fn upload_check(tx: &mut Tx, who: Uuid, u: &Upload) -> Result<Option<Uuid>> {
    allowed(tx, who, true).await?;
    let valid: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT FROM convs.albums WHERE owner_id=$1 AND id=$2)")
            .bind(who)
            .bind(u.album)
            .fetch_one(&mut **tx)
            .await
            .map_err(db)?;
    if !valid {
        return Err(Code::NotFound);
    }
    let prior=sqlx::query_scalar("SELECT id FROM convs.photos WHERE owner_id=$1 AND request_id=$2 AND album_id=$3 AND deleted_at IS NULL").bind(who).bind(u.request).bind(u.album).fetch_optional(&mut **tx).await.map_err(db)?;
    if prior.is_none()
        && sqlx::query_scalar::<_, i64>("SELECT count(*) FROM convs.photos WHERE owner_id=$1")
            .bind(who)
            .fetch_one(&mut **tx)
            .await
            .map_err(db)?
            >= 200
    {
        return Err(Code::Throttled);
    }
    Ok(prior)
}
async fn upload(
    State(app): State<AppState>,
    Extension(v): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    Query(u): Query<Upload>,
    req: Request,
) -> Response {
    async {
        let (mut tx, who) = begin(&app, v).await?;
        if let Some(key) = upload_check(&mut tx, who, &u).await? {
            return Ok(Json(json!({"id":key})).into_response());
        }
        tx.commit().await.map_err(db)?;
        let permit = PROCESS.try_acquire().map_err(|_| Code::Throttled)?;
        let bytes = tokio::time::timeout(Duration::from_secs(30), to_bytes(req.into_body(), LIMIT))
            .await
            .map_err(|_| Code::Unavailable)?
            .map_err(|_| Code::TooLarge)?;
        let key = Uuid::new_v4();
        // Untrusted input stays in bounded memory. No metadata or raw source is published.
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let img = decode(&bytes)?;
            write_image(key, "full", &img)?;
            write_image(key, "thumb", &img.thumbnail(360, 360))
        })
        .await
        .map_err(|_| Code::Unavailable)??;
        let (mut tx, who) = begin(&app, v).await?;
        if let Some(prior) = upload_check(&mut tx, who, &u).await? {
            return Ok(Json(json!({"id":prior})).into_response());
        }
        sqlx::query(
            "INSERT INTO convs.photos(id,owner_id,album_id,request_id) VALUES($1,$2,$3,$4)",
        )
        .bind(key)
        .bind(who)
        .bind(u.album)
        .bind(u.request)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        tx.commit().await.map_err(db)?;
        Ok(Json(json!({"id":key})).into_response())
    }
    .await
    .unwrap_or_else(failure(id))
}

#[derive(Deserialize)]
struct Filter {
    owner: Option<Uuid>,
}
/// Cover IDs are returned only while the photo is live in this album.
async fn library(
    State(app): State<AppState>,
    Extension(v): Extension<Viewer>,
    Extension(id): Extension<RequestId>,
    Query(filter): Query<Filter>,
) -> Response {
    library_inner(app, v, filter)
        .await
        .unwrap_or_else(failure(id))
}
async fn library_inner(app: AppState, v: Viewer, filter: Filter) -> Result<Response> {
    let (mut tx, who) = begin(&app, v).await?;
    let owner = filter.owner.unwrap_or(who);
    let albums:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',a.id,'title',title,'description',description,'comments',comments,'position',position,'audience',audience,'revision',revision,
 'cover',(SELECT id FROM convs.photos WHERE album_id=a.id AND id=a.cover AND deleted_at IS NULL),
 'grants',CASE WHEN owner_id=$1 THEN ARRAY(SELECT u.handle FROM convs.album_grants g JOIN convs.accounts u ON u.id=g.reader_id WHERE g.album_id=a.id ORDER BY u.handle) ELSE ARRAY[]::text[] END)
 FROM convs.albums a WHERE owner_id=$2 AND convs.album_visible(a,$1) ORDER BY position,title,id").bind(who).bind(owner).fetch_all(&mut *tx).await.map_err(db)?;
    let photos:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',p.id,'album',p.album_id,'caption',p.caption,'alt',p.alt,'revision',p.revision,'deleted',p.deleted_at IS NOT NULL,'saved',s.account_id IS NOT NULL)
 FROM convs.photos p JOIN convs.albums a ON a.id=p.album_id LEFT JOIN convs.saved_photos s ON s.photo_id=p.id AND s.account_id=$1
 WHERE (p.owner_id=$2 OR ($1=$2 AND s.account_id IS NOT NULL)) AND convs.album_visible(a,$1)
 AND (p.deleted_at IS NULL OR (p.owner_id=$1 AND p.deleted_at>now()-interval '30 days')) ORDER BY p.created_at DESC,p.id").bind(who).bind(owner).fetch_all(&mut *tx).await.map_err(db)?;
    tx.commit().await.map_err(db)?;
    Ok(Json(json!({"albums":albums,"photos":photos,"mine":owner==who})).into_response())
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Edit {
    Album {
        id: Option<Uuid>,
        revision: i64,
        title: String,
        description: String,
        position: i32,
        audience: String,
        comments: bool,
        confirm: bool,
    },
    Grant {
        album: Uuid,
        handle: String,
        allow: bool,
    },
    Save {
        id: Uuid,
        save: bool,
    },
    Details {
        id: Uuid,
        revision: i64,
        caption: String,
        alt: String,
    },
    Cover {
        id: Uuid,
    },
    Move {
        id: Uuid,
        revision: i64,
        album: Uuid,
        confirm: bool,
    },
    Trash {
        id: Uuid,
        revision: i64,
        restore: bool,
    },
    Portrait {
        id: Uuid,
        x: u32,
        y: u32,
    },
}
async fn edit(
    State(app): State<AppState>,
    Extension(v): Extension<Viewer>,
    Extension(rid): Extension<RequestId>,
    Json(action): Json<Edit>,
) -> Response {
    edit_inner(app, v, action)
        .await
        .unwrap_or_else(failure(rid))
}
async fn edit_inner(app: AppState, v: Viewer, action: Edit) -> Result<Response> {
    let (mut tx, who) = begin(&app, v).await?;
    if !matches!(
        action,
        Edit::Trash { restore: false, .. }
            | Edit::Grant { allow: false, .. }
            | Edit::Save { save: false, .. }
    ) {
        allowed(&mut tx, who, false).await?;
    }
    let result = match action {
        Edit::Album {
            id,
            revision,
            title,
            description,
            position,
            audience,
            comments,
            confirm,
        } => {
            if title.trim().is_empty()
                || title.chars().count() > 100
                || description.chars().count() > 1000
                || !(0..=9999).contains(&position)
                || !matches!(audience.as_str(), "private" | "friends" | "members")
            {
                return Err(Code::InvalidValue);
            }
            if let Some(id) = id {
                let rows=sqlx::query("UPDATE convs.albums SET title=$3,description=$4,position=$5,audience=$6,comments=$7,revision=revision+1 WHERE id=$1 AND owner_id=$2 AND revision=$8 AND (audience=$6 OR $6='private' OR $9)").bind(id).bind(who).bind(title.trim()).bind(description).bind(position).bind(audience).bind(comments).bind(revision).bind(confirm).execute(&mut *tx).await.map_err(db)?;
                if rows.rows_affected() != 1 {
                    return Err(Code::Conflict);
                }
                id
            } else {
                if sqlx::query_scalar::<_, i64>(
                    "SELECT count(*) FROM convs.albums WHERE owner_id=$1",
                )
                .bind(who)
                .fetch_one(&mut *tx)
                .await
                .map_err(db)?
                    >= 50
                {
                    return Err(Code::Throttled);
                }
                let id = Uuid::new_v4();
                sqlx::query("INSERT INTO convs.albums(id,owner_id,title,description,position,audience,comments) VALUES($1,$2,$3,$4,$5,$6,$7)").bind(id).bind(who).bind(title.trim()).bind(description).bind(position).bind(audience).bind(comments).execute(&mut *tx).await.map_err(db)?;
                id
            }
        }
        Edit::Grant {
            album,
            handle,
            allow,
        } => {
            let handle = identity::handle(&handle)?;
            let sql = if allow {
                "INSERT INTO convs.album_grants SELECT a.id,u.id FROM convs.albums a JOIN convs.accounts u ON u.handle=$3 WHERE a.id=$1 AND a.owner_id=$2 AND u.id<>$2 AND u.verified_at IS NOT NULL AND NOT convs.is_blocked($2,u.id) AND (SELECT count(*) FROM convs.album_grants WHERE album_id=a.id)<100 ON CONFLICT DO NOTHING"
            } else {
                "DELETE FROM convs.album_grants g USING convs.albums a,convs.accounts u WHERE g.album_id=a.id AND a.owner_id=$2 AND a.id=$1 AND u.id=g.reader_id AND u.handle=$3"
            };
            if sqlx::query(sql)
                .bind(album)
                .bind(who)
                .bind(handle)
                .execute(&mut *tx)
                .await
                .map_err(db)?
                .rows_affected()
                != 1
            {
                return Err(Code::NotFound);
            }
            album
        }
        Edit::Save { id, save } => {
            let sql = if save {
                "INSERT INTO convs.saved_photos SELECT $2,p.id FROM convs.photos p JOIN convs.albums a ON a.id=p.album_id WHERE p.id=$1 AND p.deleted_at IS NULL AND convs.album_visible(a,$2) AND (SELECT count(*) FROM convs.saved_photos WHERE account_id=$2)<200 ON CONFLICT DO NOTHING"
            } else {
                "DELETE FROM convs.saved_photos WHERE photo_id=$1 AND account_id=$2"
            };
            if sqlx::query(sql)
                .bind(id)
                .bind(who)
                .execute(&mut *tx)
                .await
                .map_err(db)?
                .rows_affected()
                != 1
            {
                return Err(Code::NotFound);
            }
            id
        }
        Edit::Portrait { id, x, y } => {
            if x > 100 || y > 100 {
                return Err(Code::InvalidValue);
            }
            allowed(&mut tx, who, true).await?;
            let ok:bool=sqlx::query_scalar("SELECT profile_edits_enabled AND EXISTS(SELECT FROM convs.photos WHERE owner_id=$1 AND id=$2 AND deleted_at IS NULL) FROM convs.host_controls WHERE singleton").bind(who).bind(id).fetch_one(&mut *tx).await.map_err(db)?;
            if !ok {
                return Err(Code::Denied);
            }
            let permit = PROCESS.try_acquire().map_err(|_| Code::Throttled)?;
            let key = Uuid::new_v4();
            tokio::task::spawn_blocking(move || {
                let _permit = permit;
                let img = decode(&fs::read(file(id, "full")?).map_err(|_| Code::Unavailable)?)?;
                let side = img.width().min(img.height());
                let crop = img.crop_imm(
                    (img.width() - side) * x / 100,
                    (img.height() - side) * y / 100,
                    side,
                    side,
                );
                write_image(key, "portrait", &crop.thumbnail(512, 512))
            })
            .await
            .map_err(|_| Code::Unavailable)??;
            sqlx::query("INSERT INTO convs.portraits VALUES($1,$2,$3) ON CONFLICT(owner_id) DO UPDATE SET photo_id=$2,object_id=$3").bind(who).bind(id).bind(key).execute(&mut *tx).await.map_err(db)?;
            id
        }
        Edit::Cover { id } => {
            let n=sqlx::query("UPDATE convs.albums SET cover=$1,revision=revision+1 WHERE owner_id=$2 AND id=(SELECT album_id FROM convs.photos WHERE id=$1 AND deleted_at IS NULL)").bind(id).bind(who).execute(&mut *tx).await.map_err(db)?;
            if n.rows_affected() != 1 {
                return Err(Code::NotFound);
            }
            id
        }
        other => {
            let(id,n)=match other{
 Edit::Details{id,revision,caption,alt}=>{
 if caption.chars().count()>1000||alt.chars().count()>500{return Err(Code::InvalidValue)}
 (id,sqlx::query("UPDATE convs.photos SET caption=$4,alt=$5,revision=revision+1 WHERE id=$1 AND owner_id=$2 AND revision=$3 AND deleted_at IS NULL").bind(id).bind(who).bind(revision).bind(caption).bind(alt).execute(&mut *tx).await)}
 Edit::Trash{id,revision,restore}=>{
 (id,sqlx::query("UPDATE convs.photos SET deleted_at=CASE WHEN $4 THEN NULL ELSE now() END,revision=revision+1 WHERE id=$1 AND owner_id=$2 AND revision=$3 AND (($4 AND deleted_at>now()-interval '30 days') OR (NOT $4 AND deleted_at IS NULL))").bind(id).bind(who).bind(revision).bind(restore).execute(&mut *tx).await)}
 Edit::Move{id,revision,album,confirm}=>{
 // Even two private albums can have disjoint explicit grants.
 if !confirm{return Err(Code::Conflict)}
 (id,sqlx::query("UPDATE convs.photos SET album_id=$4,revision=revision+1 WHERE id=$1 AND owner_id=$2 AND revision=$3 AND deleted_at IS NULL AND EXISTS(SELECT FROM convs.albums WHERE id=$4 AND owner_id=$2)").bind(id).bind(who).bind(revision).bind(album).execute(&mut *tx).await)}
 _=>return Err(Code::InvalidValue)};
            if n.map_err(db)?.rows_affected() != 1 {
                return Err(Code::Conflict);
            }
            id
        }
    };
    tx.commit().await.map_err(db)?;
    Ok(Json(json!({"id":result})).into_response())
}
fn span(value: &str, len: usize) -> Option<(usize, usize)> {
    let (a, b) = value.strip_prefix("bytes=")?.split_once('-')?;
    let last = len.checked_sub(1)?;
    let start = if a.is_empty() {
        len.saturating_sub(b.parse().ok()?)
    } else {
        a.parse().ok()?
    };
    let end = if b.is_empty() || a.is_empty() {
        last
    } else {
        last.min(b.parse().ok()?)
    };
    (start <= end).then_some((start, end))
}
/// Resolve the object before inspecting Range so unauthorized requests cannot probe file sizes.
async fn serve(
    State(app): State<AppState>,
    Extension(v): Extension<Viewer>,
    Extension(rid): Extension<RequestId>,
    Path((id, size)): Path<(Uuid, String)>,
    headers: HeaderMap,
) -> Response {
    serve_inner(app, v, id, size, headers)
        .await
        .unwrap_or_else(failure(rid))
}
async fn serve_inner(
    app: AppState,
    v: Viewer,
    id: Uuid,
    size: String,
    headers: HeaderMap,
) -> Result<Response> {
    let (mut tx, who) = begin(&app, v).await?;
    let sql = match size.as_str() {
        "portrait" => {
            "SELECT t.object_id FROM convs.portraits t JOIN convs.photos p ON p.id=t.photo_id JOIN convs.albums a ON a.id=p.album_id WHERE t.owner_id=$1 AND p.deleted_at IS NULL AND convs.album_visible(a,$2) AND convs.can_see_field(t.owner_id,$2,'portrait')"
        }
        "full" | "thumb" => {
            "SELECT p.id FROM convs.photos p JOIN convs.albums a ON a.id=p.album_id WHERE p.id=$1 AND p.deleted_at IS NULL AND convs.album_visible(a,$2)"
        }
        _ => return Err(Code::NotFound),
    };
    let key: Uuid = sqlx::query_scalar(sql)
        .bind(id)
        .bind(who)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db)?
        .ok_or(Code::NotFound)?;
    tx.commit().await.map_err(db)?;
    let permit = READ.acquire().await.map_err(|_| Code::Unavailable)?;
    let bytes = tokio::task::spawn_blocking(move || {
        let _guard = permit;
        fs::read(file(key, &size)?).map_err(|_| Code::NotFound)
    })
    .await
    .map_err(|_| Code::Unavailable)??;
    let len = bytes.len();
    let mut response = if let Some(value) = headers.get(header::RANGE) {
        let Some((start, end)) = value.to_str().ok().and_then(|s| span(s, len)) else {
            return Ok((
                StatusCode::RANGE_NOT_SATISFIABLE,
                [(header::CONTENT_RANGE, format!("bytes */{len}"))],
            )
                .into_response());
        };
        (
            StatusCode::PARTIAL_CONTENT,
            [(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))],
            bytes[start..=end].to_vec(),
        )
            .into_response()
    } else {
        bytes.into_response()
    };
    for (k, s) in [
        (header::CONTENT_TYPE, "image/jpeg"),
        (header::ACCEPT_RANGES, "bytes"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (
            axum::http::HeaderName::from_static("cross-origin-resource-policy"),
            "same-origin",
        ),
    ] {
        response.headers_mut().insert(k, s.parse().unwrap());
    }
    Ok(response)
}
/// Delete expired rows first. A grace period protects conversions awaiting their transaction.
pub async fn sweep(db: &Db) -> std::result::Result<(), Box<dyn std::error::Error + Send + Sync>> {
    sqlx::query("DELETE FROM convs.photos WHERE deleted_at <= now()-interval '30 days'")
        .execute(db.pool())
        .await?;
    let files = tokio::task::spawn_blocking(|| -> std::io::Result<Vec<_>> {
        let mut files = Vec::new();
        for entry in fs::read_dir(convs_core::path_from_env("CONVS_MEDIA_DIR")?)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            let Some((key, kind)) = name.split_once('.') else {
                continue;
            };
            if !matches!(kind, "full.jpg" | "thumb.jpg" | "portrait.jpg") {
                continue;
            }
            let Ok(key) = Uuid::parse_str(key) else {
                continue;
            };
            if entry
                .metadata()?
                .modified()?
                .elapsed()
                .is_ok_and(|age| age.as_secs() > 3600)
            {
                files.push((key, entry.path()))
            }
        }
        Ok(files)
    })
    .await??;
    for chunk in files.chunks(256) {
        let keys: Vec<_> = chunk.iter().map(|x| x.0).collect();
        let live:Vec<Uuid>=sqlx::query_scalar("SELECT id FROM convs.photos WHERE id=ANY($1) UNION ALL SELECT object_id FROM convs.portraits WHERE object_id=ANY($1)").bind(keys).fetch_all(db.pool()).await?;
        for (key, path) in chunk {
            if !live.contains(key) {
                fs::remove_file(path)?;
            }
        }
    }
    Ok(())
}
pub fn routes(router: Router<AppState>) -> Router<AppState> {
    router
        .route("/api/v1/photos", get(library).post(edit))
        .route("/api/v1/photos/upload", post(upload))
        .route("/api/v1/photos/{id}/{size}", get(serve))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ranges() {
        assert_eq!(span("bytes=2-8", 5), Some((2, 4)));
        assert_eq!(span("bytes=-2", 5), Some((3, 4)));
        for invalid in ["bytes=5-", "bytes=3-2", "bytes=0-1,2-3", "bytes=-0"] {
            assert!(span(invalid, 5).is_none());
        }
    }
    #[test]
    fn reject_non_images() {
        assert!(decode(b"<svg/>").is_err());
    }
}
