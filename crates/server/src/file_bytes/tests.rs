//! The byte routes and file tickets through the real router (no socket).
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{header, Request, StatusCode};
use axum::Router;
use serde_json::{json, Value};
use tower::ServiceExt;

use super::*;
use crate::commands::testkit::test_db;
use crate::{events, ollama, rag, router, Shares};

struct Host {
    db: Db,
    root: std::path::PathBuf,
}

#[derive(Clone, Copy)]
enum Who<'a> {
    Loopback,
    Device(&'a str),
    /// A tailnet peer with no sign-in (a `<video>` with a ticket URL).
    Plain,
}

struct Reply {
    status: StatusCode,
    headers: axum::http::HeaderMap,
    body: Vec<u8>,
}

impl Reply {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }
    fn header(&self, name: header::HeaderName) -> &str {
        self.headers.get(name).and_then(|v| v.to_str().ok()).unwrap_or("")
    }
}

impl Host {
    async fn new(tag: &str) -> Self {
        let root = std::env::temp_dir().join(format!("ganban_file_bytes_{}_{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        Host { db: test_db(&format!("file_bytes_{tag}")).await, root }
    }

    fn app(&self) -> Router {
        let rag: rag::SharedRag = Arc::new(tokio::sync::RwLock::new(None));
        let ollama: ollama::SharedOllama = Arc::new(tokio::sync::RwLock::new(None));
        router(self.db.clone(), Shares::default(), self.root.clone(), rag, ollama, events::EventHub::new())
    }

    async fn send(&self, who: Who<'_>, method: &str, path: &str, extra: &[(&str, &str)], body: Body) -> Reply {
        let mut req = Request::builder().method(method).uri(path).header(header::CONTENT_TYPE, "application/json");
        if let Who::Device(t) = who {
            req = req.header(header::AUTHORIZATION, format!("Bearer {t}"));
        }
        for (k, v) in extra {
            req = req.header(*k, *v);
        }
        let mut req = req.body(body).unwrap();
        let peer: SocketAddr = match who {
            Who::Loopback => ([127, 0, 0, 1], 50_000).into(),
            _ => ([100, 64, 0, 9], 50_000).into(),
        };
        req.extensions_mut().insert(ConnectInfo(peer));
        let res = self.app().oneshot(req).await.unwrap();
        let (status, headers) = (res.status(), res.headers().clone());
        let body = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap().to_vec();
        Reply { status, headers, body }
    }

    async fn get(&self, who: Who<'_>, path: &str, range: Option<&str>) -> Reply {
        let extra: Vec<(&str, &str)> = range.map(|r| ("range", r)).into_iter().collect();
        self.send(who, "GET", path, &extra, Body::empty()).await
    }

    async fn invoke(&self, who: Who<'_>, command: &str, args: Value) -> Reply {
        let body = Body::from(json!({ "command": command, "args": args }).to_string());
        self.send(who, "POST", "/invoke", &[], body).await
    }

    async fn upload(&self, path: &str, bytes: &'static str) -> i64 {
        let r = self.send(Who::Loopback, "POST", path, &[], Body::from(bytes)).await;
        assert_eq!(r.status, StatusCode::OK, "{}", String::from_utf8_lossy(&r.body));
        r.json()["id"].as_i64().unwrap()
    }

    /// A project, an open task and a task only admins see; returns their ids.
    async fn world(&self) -> (i64, i64, i64) {
        let pid = self.invoke(Who::Loopback, "create_project", json!({ "input": { "name": "P" } })).await.json()["id"]
            .as_i64()
            .unwrap();
        let task =
            |t: &str| json!({ "input": { "project_id": pid, "title": t, "status": "To Do", "priority": "Low" } });
        let open = self.invoke(Who::Loopback, "create_task", task("Open")).await.json()["id"].as_i64().unwrap();
        let secret = self.invoke(Who::Loopback, "create_task", task("Reorg")).await.json()["id"].as_i64().unwrap();
        self.invoke(Who::Loopback, "set_task_visibility", json!({ "taskId": secret, "visibility": "admins" })).await;
        (pid, open, secret)
    }

    /// Enrol a device for a new user with `role` on `project`; returns its bearer token.
    async fn device(&self, project: i64, role: &str, name: &str) -> String {
        let invite = auth::create_enrollment_token(
            &self.db,
            "invite",
            None,
            Some(project),
            Some(role),
            Some(name),
            auth::INVITE_TTL_SECS,
        )
        .await
        .unwrap();
        auth::enroll(&self.db, &invite, Some("phone"), Some(name)).await.unwrap().device_token
    }
}

#[tokio::test]
async fn ranges_slice_the_file_and_head_answers_without_a_body() {
    let host = Host::new("ranges").await;
    let (pid, _, _) = host.world().await;
    let id = host.upload(&format!("/projects/{pid}/files/upload?file_name=digits.txt"), "0123456789").await;
    let path = format!("/projects/files/{id}/download");

    let whole = host.get(Who::Loopback, &path, None).await;
    assert_eq!(whole.status, StatusCode::OK);
    assert_eq!(whole.body, b"0123456789");
    assert_eq!(whole.header(header::ACCEPT_RANGES), "bytes");
    assert_eq!(whole.header(header::CONTENT_LENGTH), "10");
    assert_eq!(whole.header(header::X_CONTENT_TYPE_OPTIONS), "nosniff");
    assert_eq!(whole.header(header::CONTENT_TYPE), "text/plain", "the type comes from the name");

    for (range, body, content_range) in [
        ("bytes=0-3", &b"0123"[..], "bytes 0-3/10"),
        ("bytes=4-6", b"456", "bytes 4-6/10"),
        ("bytes=-3", b"789", "bytes 7-9/10"),
        ("bytes=7-", b"789", "bytes 7-9/10"),
        ("bytes=5-100", b"56789", "bytes 5-9/10"),
    ] {
        let r = host.get(Who::Loopback, &path, Some(range)).await;
        assert_eq!(r.status, StatusCode::PARTIAL_CONTENT, "{range}");
        assert_eq!((r.body.as_slice(), r.header(header::CONTENT_RANGE)), (body, content_range), "{range}");
        assert_eq!(r.header(header::CONTENT_LENGTH), body.len().to_string(), "{range}");
    }

    let past = host.get(Who::Loopback, &path, Some("bytes=10-")).await;
    assert_eq!(past.status, StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(past.header(header::CONTENT_RANGE), "bytes */10");
    assert!(past.body.is_empty(), "nothing past the end is sent");

    let multi = host.get(Who::Loopback, &path, Some("bytes=0-1,4-5")).await;
    assert_eq!((multi.status, multi.body.as_slice()), (StatusCode::OK, &b"0123456789"[..]), "several ranges: the file");

    let head = host.send(Who::Loopback, "HEAD", &path, &[("range", "bytes=2-3")], Body::empty()).await;
    assert_eq!(head.status, StatusCode::PARTIAL_CONTENT);
    assert_eq!((head.header(header::CONTENT_LENGTH), head.body.len()), ("2", 0));
    assert_eq!(host.send(Who::Loopback, "HEAD", &path, &[], Body::empty()).await.header(header::CONTENT_LENGTH), "10");
}

#[tokio::test]
async fn only_safe_types_show_in_place() {
    let host = Host::new("inline").await;
    let (pid, _, _) = host.world().await;
    let clip = host.upload(&format!("/projects/{pid}/files/upload?file_name=clip.mp4"), "not really a video").await;
    let page = host.upload(&format!("/projects/{pid}/files/upload?file_name=page.html"), "<script>1</script>").await;
    let r = host.get(Who::Loopback, &format!("/projects/files/{clip}/download?inline=1"), None).await;
    assert_eq!(r.header(header::CONTENT_TYPE), "video/mp4");
    assert!(r.header(header::CONTENT_DISPOSITION).starts_with("inline;"));
    assert_eq!(r.header(header::CONTENT_SECURITY_POLICY), "sandbox", "shown in place, it runs nothing");
    let r = host.get(Who::Loopback, &format!("/projects/files/{clip}/download"), None).await;
    assert!(r.header(header::CONTENT_DISPOSITION).starts_with("attachment;"), "a plain download saves");
    let r = host.get(Who::Loopback, &format!("/projects/files/{page}/download?inline=1"), None).await;
    assert_eq!(r.header(header::CONTENT_TYPE), "text/html");
    assert!(r.header(header::CONTENT_DISPOSITION).starts_with("attachment;"), "HTML never runs on the host's origin");
}

#[tokio::test]
async fn a_ticket_opens_one_file_for_its_holder_while_they_may_read_it() {
    let host = Host::new("ticket").await;
    let (pid, open, _) = host.world().await;
    let att = host.upload(&format!("/files/upload?task_id={open}&file_name=talk.mp3"), "audio bytes").await;
    let other = host.upload(&format!("/files/upload?task_id={open}&file_name=other.txt"), "other").await;
    let bo = host.device(pid, "member", "Bo").await;

    let (_guard, logs) = capture_logs();
    let t = host.invoke(Who::Device(&bo), "get_file_ticket", json!({ "kind": "attachment", "id": att })).await;
    assert_eq!(t.status, StatusCode::OK, "{}", t.json());
    let url = t.json()["url"].as_str().unwrap().to_string();
    assert!(url.starts_with(&format!("/files/{att}?ticket=")), "{url}");
    assert_eq!(t.json()["expiresIn"], json!(TICKET_TTL.as_secs()));
    let ticket = url.split("ticket=").nth(1).unwrap().to_string();

    // A plain URL, no sign-in: the file, with ranges.
    let r = host.get(Who::Plain, &url, Some("bytes=0-4")).await;
    assert_eq!((r.status, r.body.as_slice()), (StatusCode::PARTIAL_CONTENT, &b"audio"[..]));
    assert_eq!(host.send(Who::Plain, "HEAD", &url, &[], Body::empty()).await.status, StatusCode::OK);

    // Not another file, not by another route, not to change anything.
    let r = host.get(Who::Plain, &format!("/files/{other}?ticket={ticket}"), None).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED, "a ticket reaches only its own file");
    assert!(!String::from_utf8_lossy(&r.body).contains(&ticket), "the refusal doesn't echo the ticket");
    let r = host.get(Who::Plain, &format!("/projects/files/{att}/download?ticket={ticket}"), None).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED, "the same id of another kind is another file");
    let r = host.send(Who::Plain, "DELETE", &url, &[], Body::empty()).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED, "a ticket can't delete");
    let body =
        Body::from(json!({ "command": "get_file_text", "args": { "kind": "attachment", "id": att } }).to_string());
    let r = host.send(Who::Plain, "POST", &format!("/invoke?ticket={ticket}"), &[], body).await;
    assert_eq!(r.status, StatusCode::UNAUTHORIZED, "nor stand in for a sign-in elsewhere");
    assert_eq!(host.get(Who::Plain, "/files/1?ticket=deadbeef", None).await.status, StatusCode::UNAUTHORIZED);

    // Never in the logs.
    let logged = String::from_utf8_lossy(&logs.lock().unwrap()).to_string();
    assert!(!logged.contains(&ticket), "the ticket was logged: {logged}");

    // Lost access: the task leaves Bo's audience, and the same ticket finds nothing.
    host.invoke(Who::Loopback, "set_task_visibility", json!({ "taskId": open, "visibility": "admins" })).await;
    assert_eq!(host.get(Who::Plain, &url, None).await.status, StatusCode::NOT_FOUND);
    host.invoke(Who::Loopback, "set_task_visibility", json!({ "taskId": open, "visibility": "area" })).await;
    assert_eq!(host.get(Who::Plain, &url, None).await.status, StatusCode::OK);

    // A revoked device's tickets end with it.
    let (_, device) = auth::validate_device_token(&host.db, &bo).await.unwrap().unwrap();
    auth::revoke_device_token(&host.db, device).await.unwrap();
    assert_eq!(host.get(Who::Plain, &url, None).await.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_ticket_expires() {
    let host = Host::new("expiry").await;
    let (pid, _, _) = host.world().await;
    let id = host.upload(&format!("/projects/{pid}/files/upload?file_name=a.txt"), "abc").await;
    let owner = auth::ensure_owner(&host.db).await.unwrap();
    let file = FileRef { kind: StoredKind::Project, id };
    let live = issue(file, owner, None, Duration::from_secs(60)).unwrap();
    let dead = issue(file, owner, None, Duration::ZERO).unwrap();
    let path = |t: &str| format!("/projects/files/{id}/download?ticket={t}");
    assert_eq!(host.get(Who::Plain, &path(&live), None).await.status, StatusCode::OK);
    assert_eq!(host.get(Who::Plain, &path(&dead), None).await.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_member_reaches_nothing_of_a_task_outside_their_audience() {
    let host = Host::new("audience").await;
    let (pid, _, secret) = host.world().await;
    let hidden = host.upload(&format!("/files/upload?task_id={secret}&file_name=plan.md"), "# Plan").await;
    let bo = host.device(pid, "member", "Bo").await;
    let args = json!({ "kind": "attachment", "id": hidden });
    assert_eq!(host.get(Who::Device(&bo), &format!("/files/{hidden}"), None).await.status, StatusCode::NOT_FOUND);
    for command in ["get_file_ticket", "get_file_text"] {
        assert_eq!(
            host.invoke(Who::Device(&bo), command, args.clone()).await.status,
            StatusCode::NOT_FOUND,
            "{command}"
        );
    }
    let save = json!({ "kind": "attachment", "id": hidden, "text": "x", "version": file_text::version_of(b"# Plan") });
    assert_eq!(host.invoke(Who::Device(&bo), "save_file_text", save).await.status, StatusCode::NOT_FOUND);
    // Someone in the audience gets it.
    let ana = host.device(pid, "admin", "Ana").await;
    assert_eq!(host.invoke(Who::Device(&ana), "get_file_text", args).await.status, StatusCode::OK);
}

#[tokio::test]
async fn a_save_needs_the_right_to_edit_and_the_version_read() {
    let host = Host::new("save").await;
    let (pid, open, _) = host.world().await;
    let notes = host.upload(&format!("/files/upload?task_id={open}&file_name=notes.md"), "# Notes\n").await;
    let bo = host.device(pid, "member", "Bo").await;
    let args = json!({ "kind": "attachment", "id": notes });

    let read = host.invoke(Who::Device(&bo), "get_file_text", args.clone()).await.json();
    assert_eq!((read["text"].as_str(), read["size"].as_u64()), (Some("# Notes\n"), Some(8)));
    let save =
        |text: &str, version: &Value| json!({ "kind": "attachment", "id": notes, "text": text, "version": version });
    let saved = host.invoke(Who::Device(&bo), "save_file_text", save("# Notes\nBo\n", &read["version"])).await;
    assert_eq!(saved.status, StatusCode::OK, "{}", saved.json());

    // Someone saving on the version Bo started from is refused, told the version now.
    let stale = host.invoke(Who::Loopback, "save_file_text", save("# Mine\n", &read["version"])).await;
    assert_eq!(stale.status, StatusCode::CONFLICT);
    assert_eq!(stale.json()["code"], "FILE_CHANGED");
    assert_eq!(stale.json()["current"]["version"], saved.json()["version"]);
    let r = host.get(Who::Device(&bo), &format!("/files/{notes}"), None).await;
    assert_eq!(r.body, b"# Notes\nBo\n", "the newer text stands");

    // The file keeps its task, name and place.
    let listed = host.invoke(Who::Loopback, "get_file_attachments", json!({ "taskId": open })).await.json();
    let row = listed.as_array().unwrap().iter().find(|a| a["id"] == json!(notes)).unwrap().clone();
    assert_eq!((row["file_name"].as_str(), row["storage_size"].as_i64()), (Some("notes.md"), Some(11)));

    // Someone outside the project can't; the cap holds.
    let other = host.invoke(Who::Loopback, "create_project", json!({ "input": { "name": "Q" } })).await.json();
    let cy = host.device(other["id"].as_i64().unwrap(), "member", "Cy").await;
    let r = host.invoke(Who::Device(&cy), "save_file_text", save("x", &saved.json()["version"])).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    let r =
        host.invoke(Who::Device(&bo), "get_file_text", json!({ "kind": "attachment", "id": notes, "cap": 4 })).await;
    assert_eq!((r.status, r.json()["code"].as_str()), (StatusCode::BAD_REQUEST, Some("FILE_TOO_LARGE")));
}

#[tokio::test]
async fn an_events_files_are_saved_by_whoever_manages_them() {
    let host = Host::new("event").await;
    let (pid, _, _) = host.world().await;
    let event = json!({ "projectId": pid, "input": { "title": "Offsite", "event_date": "2026-12-01T09:00:00Z", "all_day": true, "notification_enabled": false } });
    let ev = host.invoke(Who::Loopback, "create_event", event).await.json()["id"].as_i64().unwrap();
    let id = host.upload(&format!("/event-files/upload?event_id={ev}&file_name=agenda.md"), "1. Coffee").await;
    let bo = host.device(pid, "member", "Bo").await;
    let read = host.invoke(Who::Device(&bo), "get_file_text", json!({ "kind": "event", "id": id })).await;
    assert_eq!((read.status, read.json()["text"].as_str()), (StatusCode::OK, Some("1. Coffee")), "a member reads it");
    let save = json!({ "kind": "event", "id": id, "text": "1. Tea", "version": read.json()["version"] });
    assert_eq!(host.invoke(Who::Device(&bo), "save_file_text", save.clone()).await.status, StatusCode::FORBIDDEN);
    assert_eq!(host.invoke(Who::Loopback, "save_file_text", save).await.status, StatusCode::OK);
}

/// What this thread logs, at every level, for as long as the guard lives.
fn capture_logs() -> (tracing::subscriber::DefaultGuard, Arc<std::sync::Mutex<Vec<u8>>>) {
    // See invoke_wiring_tests::capture_logs: a second, permanent dispatcher keeps
    // callsite registration on the list path, so no line is missed.
    static SECOND: std::sync::OnceLock<tracing::Dispatch> = std::sync::OnceLock::new();
    SECOND.get_or_init(|| tracing::Dispatch::new(tracing::subscriber::NoSubscriber::default()));
    #[derive(Clone)]
    struct Buf(Arc<std::sync::Mutex<Vec<u8>>>);
    impl std::io::Write for Buf {
        fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(b);
            Ok(b.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let logs = Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink = Buf(logs.clone());
    let subscriber = tracing_subscriber::fmt()
        .with_ansi(false)
        .with_max_level(tracing::Level::TRACE)
        .with_writer(move || sink.clone())
        .finish();
    (tracing::subscriber::set_default(subscriber), logs)
}
