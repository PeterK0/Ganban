//! A stored text file (Markdown, plain text) read whole and saved back in place: the file
//! viewer's editor. The read hands out a version (the content's SHA-256); a save names the
//! version it was based on and is refused when the file has changed since. The file keeps
//! its row, so its id, task, folder, name and links stay what they were.

use std::path::PathBuf;

use serde::Serialize;
use serde_json::json;
use sha2::{Digest, Sha256};

use crate::{storage, AppError, Db, Result};

/// The most a text read or save may be: 5 MB.
pub const TEXT_MAX_BYTES: u64 = 5 * 1024 * 1024;

/// Refusal and conflict codes the client acts on.
pub mod codes {
    /// The file is over the caller's cap or the host's.
    pub const FILE_TOO_LARGE: &str = "FILE_TOO_LARGE";
    /// The file's bytes aren't UTF-8 text.
    pub const NOT_TEXT: &str = "NOT_TEXT";
    /// The file changed since the caller read it; the conflict carries the new version.
    pub const FILE_CHANGED: &str = "FILE_CHANGED";
}

/// Which table a stored file lives in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum StoredKind {
    /// A task's attachment with a copy on the host.
    Attachment,
    /// A project's own file.
    Project,
    /// An event's file.
    Event,
}

impl StoredKind {
    pub fn parse(s: &str) -> Result<Self> {
        match s {
            "attachment" => Ok(StoredKind::Attachment),
            "project" => Ok(StoredKind::Project),
            "event" => Ok(StoredKind::Event),
            other => Err(AppError::InvalidInput(format!("kind '{other}' is not one of attachment | project | event"))),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            StoredKind::Attachment => "attachment",
            StoredKind::Project => "project",
            StoredKind::Event => "event",
        }
    }
}

/// A stored file on disk: its name, recorded type and blob path. Not found when the row is
/// gone, an attachment isn't shared, or the blob is missing.
pub struct Stored {
    pub name: String,
    pub file_type: Option<String>,
    pub path: PathBuf,
}

pub async fn locate(db: &Db, root: &std::path::Path, kind: StoredKind, id: i64) -> Result<Stored> {
    let (name, file_type, path) = match kind {
        StoredKind::Attachment => storage::shared_for_download(db, root, id).await?,
        StoredKind::Project => storage::project_file_for_download(db, root, id).await?,
        StoredKind::Event => storage::event_file_for_download(db, root, id).await?,
    };
    Ok(Stored { name, file_type, path })
}

/// The version a save is checked against: the content's SHA-256, as hex.
pub fn version_of(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

/// A text file as read.
#[derive(Debug, Serialize)]
pub struct TextRead {
    pub text: String,
    pub version: String,
    pub size: u64,
    pub name: String,
    #[serde(rename = "fileType")]
    pub file_type: Option<String>,
}

/// What a save leaves.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct TextSaved {
    pub version: String,
    pub size: u64,
}

fn too_large(cap: u64) -> AppError {
    AppError::Refused {
        code: codes::FILE_TOO_LARGE,
        message: format!("the file is over {} and can't be opened as text", storage::mb_label(cap as i64)),
    }
}

fn not_text() -> AppError {
    AppError::Refused { code: codes::NOT_TEXT, message: "the file isn't text".into() }
}

/// Read a stored file as UTF-8 text with its version. `cap` (bytes) is the caller's limit;
/// the host's [`TEXT_MAX_BYTES`] bounds it.
pub async fn read_text(db: &Db, root: &std::path::Path, kind: StoredKind, id: i64, cap: u64) -> Result<TextRead> {
    let cap = cap.min(TEXT_MAX_BYTES);
    let f = locate(db, root, kind, id).await?;
    if tokio::fs::metadata(&f.path).await?.len() > cap {
        return Err(too_large(cap));
    }
    let bytes = tokio::fs::read(&f.path).await?;
    if bytes.len() as u64 > cap {
        return Err(too_large(cap));
    }
    let version = version_of(&bytes);
    let size = bytes.len() as u64;
    let text = String::from_utf8(bytes).map_err(|_| not_text())?;
    Ok(TextRead { text, version, size, name: f.name, file_type: f.file_type })
}

/// One save at a time on this host, so the version check and the write can't interleave.
static SAVING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Replace a stored text file's content, if it is still at `version`. The row stays (id,
/// task, folder, name); its recorded size follows the new content, quota-checked for a
/// project's files. The new bytes go to a temporary file beside the blob and are renamed
/// over it, so a reader sees the old file or the new one, never half of each.
pub async fn save_text(
    db: &Db,
    root: &std::path::Path,
    kind: StoredKind,
    id: i64,
    text: &str,
    version: &str,
) -> Result<TextSaved> {
    let new_len = text.len() as u64;
    if new_len > TEXT_MAX_BYTES {
        return Err(too_large(TEXT_MAX_BYTES));
    }
    let _one = SAVING.lock().await;
    let f = locate(db, root, kind, id).await?;
    let old_len = tokio::fs::metadata(&f.path).await?.len();
    let current = if old_len > TEXT_MAX_BYTES { None } else { Some(tokio::fs::read(&f.path).await?) };
    let current_version = current.as_deref().map(version_of);
    if current_version.as_deref() != Some(version) {
        return Err(AppError::Conflict {
            code: codes::FILE_CHANGED,
            message: "this file changed since you opened it".into(),
            current: Box::new(json!({ "version": current_version, "size": old_len })),
        });
    }
    if current.as_deref().is_some_and(|b| std::str::from_utf8(b).is_err()) {
        return Err(not_text());
    }
    let project = match kind {
        StoredKind::Attachment => Some(storage::attachment_project(db, id).await?),
        StoredKind::Project => Some(storage::project_file_project(db, id).await?),
        StoredKind::Event => None,
    };
    if let Some(p) = project.filter(|_| new_len > old_len) {
        let used = storage::project_used(db, p).await?;
        if used - old_len as i64 + new_len as i64 > storage::project_quota(db, p).await? {
            return Err(AppError::InvalidInput("storage quota exceeded for this project".into()));
        }
    }
    let mut nonce = [0u8; 8];
    getrandom::getrandom(&mut nonce).map_err(|e| AppError::Io(std::io::Error::other(e.to_string())))?;
    let tmp = f.path.with_file_name(format!(
        ".{}.saving-{}",
        f.path.file_name().and_then(|n| n.to_str()).unwrap_or("file"),
        version_of(&nonce)
    ));
    let written = async {
        tokio::fs::write(&tmp, text.as_bytes()).await?;
        tokio::fs::File::open(&tmp).await?.sync_all().await?;
        tokio::fs::rename(&tmp, &f.path).await
    }
    .await;
    if let Err(e) = written {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(e.into());
    }
    let size = new_len as i64;
    let updated = match kind {
        StoredKind::Attachment => {
            sqlx::query("UPDATE file_attachments SET storage_size = ?, file_size = ? WHERE id = ?")
                .bind(size)
                .bind(size)
                .bind(id)
                .execute(db)
                .await?
        }
        StoredKind::Project => {
            sqlx::query("UPDATE project_files SET size_bytes = ? WHERE id = ?").bind(size).bind(id).execute(db).await?
        }
        StoredKind::Event => {
            sqlx::query("UPDATE event_attachments SET size_bytes = ? WHERE id = ?")
                .bind(size)
                .bind(id)
                .execute(db)
                .await?
        }
    };
    // Deleted while this save ran: its blob goes too, as the delete meant.
    if updated.rows_affected() == 0 {
        let _ = tokio::fs::remove_file(&f.path).await;
        return Err(AppError::NotFound("file".into()));
    }
    Ok(TextSaved { version: version_of(text.as_bytes()), size: new_len })
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn setup(tag: &str) -> (Db, PathBuf, i64, i64) {
        let path = std::env::temp_dir().join(format!("ganban_file_text_{}_{tag}.db", std::process::id()));
        for ext in ["db", "db-wal", "db-shm"] {
            let _ = std::fs::remove_file(path.with_extension(ext));
        }
        let db = crate::init_db(&path).await.unwrap();
        let root = std::env::temp_dir().join(format!("ganban_file_text_root_{}_{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let pid =
            sqlx::query("INSERT INTO projects (name) VALUES ('P')").execute(&db).await.unwrap().last_insert_rowid();
        let src = root.join("spool");
        std::fs::write(&src, "# Notes\n").unwrap();
        let f = storage::store_project_file_from_path(
            &db,
            &root,
            pid,
            "notes.md",
            Some("text/markdown"),
            None,
            None,
            &src,
            8,
        )
        .await
        .unwrap();
        (db, root, pid, f.id)
    }

    #[tokio::test]
    async fn a_save_replaces_the_text_and_keeps_the_row() {
        let (db, root, _, id) = setup("save").await;
        let read = read_text(&db, &root, StoredKind::Project, id, 1024).await.unwrap();
        assert_eq!((read.text.as_str(), read.size, read.name.as_str()), ("# Notes\n", 8, "notes.md"));
        let saved = save_text(&db, &root, StoredKind::Project, id, "# Notes\nmore\n", &read.version).await.unwrap();
        assert_eq!(saved, TextSaved { version: version_of(b"# Notes\nmore\n"), size: 13 });
        let again = read_text(&db, &root, StoredKind::Project, id, 1024).await.unwrap();
        assert_eq!((again.text.as_str(), again.version.as_str()), ("# Notes\nmore\n", saved.version.as_str()));
        let row: (String, i64) = sqlx::query_as("SELECT file_name, size_bytes FROM project_files WHERE id = ?")
            .bind(id)
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(row, ("notes.md".to_string(), 13));
        let leftovers = std::fs::read_dir(root.join("pf")).unwrap().count();
        assert_eq!(leftovers, 1, "no temporary file stays behind");
    }

    #[tokio::test]
    async fn a_save_on_an_old_version_is_refused_with_the_new_one() {
        let (db, root, _, id) = setup("stale").await;
        let read = read_text(&db, &root, StoredKind::Project, id, 1024).await.unwrap();
        let first = save_text(&db, &root, StoredKind::Project, id, "mine", &read.version).await.unwrap();
        let err = save_text(&db, &root, StoredKind::Project, id, "theirs", &read.version).await.unwrap_err();
        assert!(err.is_conflict(), "{err}");
        assert_eq!(err.code(), Some(codes::FILE_CHANGED));
        assert_eq!(err.current().unwrap()["version"], json!(first.version));
        assert_eq!(read_text(&db, &root, StoredKind::Project, id, 1024).await.unwrap().text, "mine");
    }

    #[tokio::test]
    async fn caps_and_binary_files_are_refused() {
        let (db, root, _, id) = setup("caps").await;
        let err = read_text(&db, &root, StoredKind::Project, id, 4).await.unwrap_err();
        assert_eq!(err.code(), Some(codes::FILE_TOO_LARGE));
        let big = "x".repeat(TEXT_MAX_BYTES as usize + 1);
        let v = read_text(&db, &root, StoredKind::Project, id, 1024).await.unwrap().version;
        let err = save_text(&db, &root, StoredKind::Project, id, &big, &v).await.unwrap_err();
        assert_eq!(err.code(), Some(codes::FILE_TOO_LARGE));
        std::fs::write(storage::project_blob_path(&root, id), [0xff, 0xfe, 0x00]).unwrap();
        let err = read_text(&db, &root, StoredKind::Project, id, 1024).await.unwrap_err();
        assert_eq!(err.code(), Some(codes::NOT_TEXT));
        let err =
            save_text(&db, &root, StoredKind::Project, id, "x", &version_of(&[0xff, 0xfe, 0x00])).await.unwrap_err();
        assert_eq!(err.code(), Some(codes::NOT_TEXT), "a binary file is never overwritten with text");
    }

    #[tokio::test]
    async fn a_save_stays_inside_the_projects_quota() {
        let (db, root, pid, id) = setup("quota").await;
        storage::set_project_quota(&db, pid, 10).await.unwrap();
        let v = read_text(&db, &root, StoredKind::Project, id, 1024).await.unwrap().version;
        let err = save_text(&db, &root, StoredKind::Project, id, "0123456789ab", &v).await.unwrap_err();
        assert!(err.is_invalid_input(), "{err}");
        let fits = save_text(&db, &root, StoredKind::Project, id, "0123456789", &v).await.unwrap();
        // Over the quota already (it was lowered by hand): a save that shrinks the file still goes.
        sqlx::query("UPDATE projects SET storage_quota_bytes = 4 WHERE id = ?").bind(pid).execute(&db).await.unwrap();
        assert!(save_text(&db, &root, StoredKind::Project, id, "short", &fits.version).await.is_ok());
    }
}
