//! A stored file's bytes over HTTP, and short-lived tickets for one file.
//!
//! The byte routes (`/files/:id`, `/projects/files/:fid/download`, `/event-files/:id`) stay
//! routes: ADR 0001 keeps byte streams out of the command table. They answer `Range`
//! (one range: `a-b`, `a-`, `-n`; several ranges get the whole file), `HEAD`, and stream
//! from disk. Each request re-checks who may read the file.
//!
//! A ticket lets a player (`<video>`, `<audio>`, a PDF frame) use a plain URL, which can't
//! carry the sign-in header. It is bound to one file and one user, lasts
//! [`TICKET_TTL`], and is accepted only by the byte routes (GET and HEAD). It lives in this
//! process's memory only, as its hash, so a restart ends every ticket. Its use re-checks
//! the user's access, so a ticket never outlives its holder's right to the file. Never log
//! a ticket: `logging::scrub_secrets` blanks `ticket=` in a line that quotes a URL.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::async_trait;
use axum::body::Body;
use axum::extract::{ConnectInfo, FromRequestParts};
use axum::http::request::Parts;
use axum::http::{header, HeaderMap, HeaderValue};
use axum::response::Response;
use ganban_core::error::AppError;
use ganban_core::file_text::{self, StoredKind};
use ganban_core::{auth, storage, visibility, Db};
use sha2::{Digest, Sha256};

use crate::commands::{events::manages_event, events::sees_event, require_role, viewer_of};
use crate::share::door;
use crate::{ApiError, AuthUser};

/// How long a ticket lasts.
pub(crate) const TICKET_TTL: Duration = Duration::from_secs(10 * 60);
/// The most live tickets one user holds; past it, a new one waits for old ones to end.
const MAX_TICKETS_PER_USER: usize = 500;

/// One stored file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct FileRef {
    pub kind: StoredKind,
    pub id: i64,
}

impl FileRef {
    /// The byte route that serves this file.
    pub(crate) fn path(self) -> String {
        match self.kind {
            StoredKind::Attachment => format!("/files/{}", self.id),
            StoredKind::Project => format!("/projects/files/{}/download", self.id),
            StoredKind::Event => format!("/event-files/{}", self.id),
        }
    }
}

// ============== Who may read or change a file ==============

/// Whoever may read the file today: a member of its project (and, for a task's file, in
/// the task's audience, ADR 0002), or for an event's file whoever sees the event. Outside
/// that, the file is "not found".
pub(crate) async fn may_read(db: &Db, user: &AuthUser, file: FileRef) -> Result<(), AppError> {
    match file.kind {
        StoredKind::Attachment => {
            let project = storage::attachment_project(db, file.id).await?;
            require_role(db, user, project, auth::ROLE_MEMBER).await?;
            if !visibility::can_see_attachment(db, viewer_of(user), file.id).await? {
                return Err(AppError::NotFound("not found".into()));
            }
            Ok(())
        }
        StoredKind::Project => {
            require_role(db, user, storage::project_file_project(db, file.id).await?, auth::ROLE_MEMBER).await
        }
        StoredKind::Event => {
            let event = storage::get_event_file(db, file.id).await?.event_id;
            if sees_event(db, user, event).await? {
                Ok(())
            } else {
                Err(AppError::NotFound("not found".into()))
            }
        }
    }
}

/// Whoever may change the file today, the same rule as renaming or deleting it: for a
/// task's or a project's file, whoever may read it (any member who sees it); for an
/// event's file, whoever manages the event's files (the owner and the workspace admins).
pub(crate) async fn may_edit(db: &Db, user: &AuthUser, file: FileRef) -> Result<(), AppError> {
    match file.kind {
        StoredKind::Attachment | StoredKind::Project => may_read(db, user, file).await,
        StoredKind::Event => manages_event(db, user, storage::get_event_file(db, file.id).await?.event_id).await,
    }
}

// ============== Tickets ==============

struct Ticket {
    file: FileRef,
    user_id: i64,
    /// The device that asked, if any: revoking it ends the ticket.
    device_id: Option<i64>,
    expires: Instant,
}

fn tickets() -> &'static Mutex<HashMap<[u8; 32], Ticket>> {
    static TICKETS: std::sync::OnceLock<Mutex<HashMap<[u8; 32], Ticket>>> = std::sync::OnceLock::new();
    TICKETS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn ticket_key(raw: &str) -> [u8; 32] {
    Sha256::digest(raw.as_bytes()).into()
}

/// A new ticket for `file`, held by `user_id` (on `device_id`), lasting `ttl`.
pub(crate) fn issue(file: FileRef, user_id: i64, device_id: Option<i64>, ttl: Duration) -> Result<String, AppError> {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).map_err(|e| AppError::Io(std::io::Error::other(e.to_string())))?;
    let raw: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let now = Instant::now();
    let mut all = tickets().lock().unwrap();
    all.retain(|_, t| t.expires > now);
    if all.values().filter(|t| t.user_id == user_id).count() >= MAX_TICKETS_PER_USER {
        return Err(AppError::InvalidInput("too many files open at once; try again in a few minutes".into()));
    }
    all.insert(ticket_key(&raw), Ticket { file, user_id, device_id, expires: now + ttl });
    Ok(raw)
}

/// The user behind a live ticket and the file it's for. None when it's unknown, expired,
/// its device was revoked, or its user was removed.
async fn redeem(db: &Db, raw: &str) -> Result<Option<(AuthUser, FileRef)>, AppError> {
    let found = {
        let mut all = tickets().lock().unwrap();
        let key = ticket_key(raw);
        match all.get(&key) {
            Some(t) if t.expires > Instant::now() => Some((t.file, t.user_id, t.device_id)),
            Some(_) => {
                all.remove(&key);
                None
            }
            None => None,
        }
    };
    let Some((file, user_id, device_id)) = found else { return Ok(None) };
    if let Some(device) = device_id {
        if auth::device_token_user(db, device).await? != Some(user_id) {
            return Ok(None);
        }
    }
    let is_owner: Option<bool> = sqlx::query_scalar("SELECT is_owner FROM users WHERE id = ? AND is_active = 1")
        .bind(user_id)
        .fetch_optional(db)
        .await?;
    Ok(is_owner.map(|is_owner| (AuthUser { id: user_id, is_owner, device_id }, file)))
}

/// A query parameter's raw value (tokens and tickets are hex: no decoding needed).
fn query_param<'a>(parts: &'a Parts, name: &str) -> Option<&'a str> {
    parts.uri.query()?.split('&').find_map(|kv| kv.strip_prefix(name)?.strip_prefix('='))
}

/// Who reads a byte route: the usual sign-in (loopback, a bearer token, or the older
/// `?token=` device token), or a `?ticket=`, which reaches only the file it was made for.
pub(crate) struct FileReader {
    user: AuthUser,
    /// The file a ticket was made for; None for a signed-in caller.
    ticket_for: Option<FileRef>,
}

impl FileReader {
    /// The reader of `file`: a ticket for another file is refused. Their access is checked
    /// afresh on every request.
    pub(crate) async fn of(&self, db: &Db, file: FileRef) -> Result<AuthUser, ApiError> {
        if self.ticket_for.is_some_and(|t| t != file) {
            return Err(ApiError::from(AppError::Unauthorized("this ticket is for another file".into())));
        }
        may_read(db, &self.user, file).await?;
        Ok(self.user)
    }
}

#[async_trait]
impl FromRequestParts<Db> for FileReader {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, db: &Db) -> Result<Self, Self::Rejection> {
        let loopback =
            parts.extensions.get::<ConnectInfo<SocketAddr>>().is_some_and(|ConnectInfo(addr)| addr.ip().is_loopback());
        let bearer = parts.headers.contains_key(header::AUTHORIZATION);
        if !loopback && !bearer {
            if let Some(raw) = query_param(parts, "ticket") {
                return match redeem(db, raw).await? {
                    Some((user, file)) => Ok(FileReader { user, ticket_for: Some(file) }),
                    None => Err(ApiError::from(AppError::Unauthorized("this link has expired".into()))),
                };
            }
        }
        let crate::AuthDownload(user) = crate::AuthDownload::from_request_parts(parts, db).await?;
        Ok(FileReader { user, ticket_for: None })
    }
}

// ============== Serving bytes ==============

/// Types a browser may show in place (`?inline=1`) without running anything from the
/// host's origin. Everything else (HTML, SVG, scripts) is always a download.
fn safe_inline(mime: &str) -> bool {
    let base = mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    matches!(
        base.as_str(),
        "application/pdf"
            | "text/plain"
            | "image/png"
            | "image/jpeg"
            | "image/gif"
            | "image/webp"
            | "image/avif"
            | "image/bmp"
    ) || base.starts_with("audio/")
        || base.starts_with("video/")
}

/// The type a file is served as: its stored type, else one from its name.
pub(crate) fn content_type(stored: Option<&str>, name: &str) -> String {
    stored
        .map(str::trim)
        .filter(|t| t.contains('/') && !t.contains(['\r', '\n']))
        .map(str::to_string)
        .or_else(|| mime_guess::from_path(name).first().map(|m| m.essence_str().to_string()))
        .unwrap_or_else(|| "application/octet-stream".into())
}

/// A stored file's bytes: the whole file, or the one range asked for (`206`, or `416` past
/// the end), streamed from disk. `inline` shows a safe type in place instead of saving it.
pub(crate) async fn serve(
    db: &Db,
    root: &Path,
    file: FileRef,
    headers: &HeaderMap,
    inline: bool,
) -> Result<Response, ApiError> {
    let f = file_text::locate(db, root, file.kind, file.id).await?;
    let meta = tokio::fs::metadata(&f.path).await.map_err(|_| ApiError::from(AppError::NotFound("file".into())))?;
    let len = meta.len();
    let modified = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).unwrap_or_default();
    let etag = format!("\"{}-{}-{len}-{}\"", file.kind.as_str(), file.id, modified.as_nanos());
    let last_modified = door::http_date(modified.as_secs() as i64);
    let want = door::wanted(headers, len, &etag, &last_modified);
    let mime = content_type(f.file_type.as_deref(), &f.name);
    let inline = inline && safe_inline(&mime);
    let how = if inline { "inline" } else { "attachment" };
    let path = f.path.clone();
    let mut res =
        door::ranged(&want, len, &etag, &last_modified, &mime, &door::content_disposition(how, &f.name), |s, e| {
            Body::from_stream(door::file_stream(path, s, e - s + 1))
        });
    let h = res.headers_mut();
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    // Shown in place, a file runs nothing on the host's origin. Not a PDF: browsers refuse
    // to draw a sandboxed one (and their viewers run no page script). A download is never
    // drawn, so it needs none.
    if inline && !mime.starts_with("application/pdf") {
        h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("sandbox"));
    }
    Ok(res)
}

#[cfg(test)]
mod tests;
