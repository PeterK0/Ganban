//! The desktop shell's relay for a stored file's bytes: video and audio from another host, and
//! a download streamed to disk.
//!
//! Why: a built desktop app loads from `tauri://localhost` on macOS and Linux, a secure origin,
//! so WebKit refuses (or upgrades to https) a plain-`http://` request to a remote host as mixed
//! content. A `<video>` pointing at a host on the network over http may never play. The player
//! loads `ganban-relay://localhost/<the ticket URL>` instead (`http://ganban-relay.localhost/…`
//! on Windows), and the shell fetches the byte range it asks for from the host, a few megabytes
//! at a time (the player asks again for the rest).
//!
//! It must not be an open proxy, since any page in the webview can name a URL. [`allowed_target`]
//! is the rule: only a host this profile is connected to (the app tells the shell its list,
//! [`relay_set_hosts`]), only the three byte routes (`/files/:id`,
//! `/projects/files/:id/download`, `/event-files/:id`), only with a ticket (which reaches that
//! one file, for the user who asked, for minutes) and nothing else in the query, never a host
//! on this machine (a loopback request reads as the owner there, with no credential), only
//! `GET` and `HEAD`, never a redirect, and never with the device's sign-in. A download
//! ([`relay_download`], asked by the app itself) follows the same rule but may reach this
//! machine's own host.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use reqwest::header::{HeaderMap, ACCEPT_RANGES, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, ETAG, IF_RANGE, RANGE};
use reqwest::Url;
use tauri::http::{Method, Request, Response, StatusCode};
use tauri::Manager;

/// The scheme the player loads from.
pub const SCHEME: &str = "ganban-relay";
/// The most bytes one relayed request carries.
pub const CHUNK: u64 = 4 * 1024 * 1024;

/// The hosts this profile is connected to (their origins), as the app last said, and the
/// HTTP clients the relay uses: no cookies, no default headers, no redirects. The player's
/// also refuses a name that resolves to this machine.
pub struct RelayHosts {
    origins: Mutex<Vec<String>>,
    player: reqwest::Client,
    download: reqwest::Client,
}

impl Default for RelayHosts {
    fn default() -> Self {
        let base = || {
            reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(10))
        };
        Self {
            origins: Mutex::new(Vec::new()),
            player: base().dns_resolver(std::sync::Arc::new(NotThisMachine)).build().unwrap_or_default(),
            download: base().build().unwrap_or_default(),
        }
    }
}

/// A resolver that drops this machine's addresses: a connected workspace's name that resolves
/// to loopback (a hosts-file entry, a rebinding name) would reach this machine's own host,
/// where a loopback request reads as the owner without a ticket.
struct NotThisMachine;

impl reqwest::dns::Resolve for NotThisMachine {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_owned();
        Box::pin(async move {
            let found: Vec<std::net::SocketAddr> = tokio::net::lookup_host((host.as_str(), 0)).await?.collect();
            let kept = elsewhere(found);
            if kept.is_empty() {
                return Err("the name points at this machine".into());
            }
            Ok(Box::new(kept.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

/// The addresses that aren't this machine's.
pub fn elsewhere(addrs: Vec<std::net::SocketAddr>) -> Vec<std::net::SocketAddr> {
    addrs.into_iter().filter(|a| !ip_is_this_machine(a.ip())).collect()
}

/// A loopback or unspecified address, in either family (an IPv4-mapped one too).
pub fn ip_is_this_machine(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => v4.is_loopback() || v4.is_unspecified(),
        std::net::IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.to_ipv4_mapped().is_some_and(|m| m.is_loopback() || m.is_unspecified())
        }
    }
}

impl RelayHosts {
    fn origins(&self) -> Vec<String> {
        self.origins.lock().map(|o| o.clone()).unwrap_or_default()
    }
}

/// The app's connected workspaces' addresses (`http://studio:8765`): the hosts the relay may
/// reach. Replaces the list; an address that doesn't parse is left out.
#[tauri::command]
pub fn relay_set_hosts(state: tauri::State<'_, RelayHosts>, hosts: Vec<String>) {
    let list = origins_of(&hosts);
    if let Ok(mut o) = state.origins.lock() {
        *o = list;
    }
}

// ---- the allow rule (pure) ----------------------------------------------------------------

/// Each address's origin (scheme, host, port), normalised as a URL parser does it.
pub fn origins_of(hosts: &[String]) -> Vec<String> {
    let mut out: Vec<String> = hosts
        .iter()
        .filter_map(|h| Url::parse(h.trim()).ok())
        .filter(|u| matches!(u.scheme(), "http" | "https") && u.has_host())
        .map(|u| u.origin().ascii_serialization())
        .collect();
    out.sort();
    out.dedup();
    out
}

/// Whether a URL's host is this machine by name or address (any loopback form, the
/// unspecified address, `localhost` and its subdomains).
pub fn is_this_machine(url: &Url) -> bool {
    let Some(host) = url.host_str() else { return true };
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = bare.parse::<std::net::IpAddr>() {
        return ip_is_this_machine(ip);
    }
    let h = bare.trim_end_matches('.').to_ascii_lowercase();
    h == "localhost" || h.ends_with(".localhost")
}

/// Whether a path is one of the three byte routes: `/files/:id`, `/projects/files/:id/download`
/// or `/event-files/:id`, with a plain number for the id.
pub fn is_byte_route(path: &str) -> bool {
    let id = |s: &str| !s.is_empty() && s.len() <= 19 && s.bytes().all(|b| b.is_ascii_digit());
    let segs: Vec<&str> = path.strip_prefix('/').unwrap_or("").split('/').collect();
    match segs.as_slice() {
        ["files", n] | ["event-files", n] => id(n),
        ["projects", "files", n, "download"] => id(n),
        _ => false,
    }
}

/// The query a relayed URL may carry: one `ticket` (letters and digits) and, for the player,
/// `inline=1`. Anything else (a `token`, a second ticket) is refused.
fn query_ok(url: &Url) -> bool {
    let mut tickets = 0;
    for (k, v) in url.query_pairs() {
        match k.as_ref() {
            "ticket" if !v.is_empty() && v.len() <= 256 && v.bytes().all(|b| b.is_ascii_alphanumeric()) => tickets += 1,
            "inline" if v == "1" => {}
            _ => return false,
        }
    }
    tickets == 1
}

/// The URL the relay may fetch, or why not. `this_machine`: whether a host on this machine
/// may be reached (a download the app asked for; never the player's scheme).
pub fn allowed_target(raw: &str, origins: &[String], this_machine: bool) -> Result<Url, &'static str> {
    let url = Url::parse(raw).map_err(|_| "not a URL")?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("not http");
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("a URL with a sign-in");
    }
    if url.fragment().is_some() {
        return Err("a URL with a fragment");
    }
    if !origins.iter().any(|o| *o == url.origin().ascii_serialization()) {
        return Err("not a connected workspace");
    }
    if !this_machine && is_this_machine(&url) {
        return Err("a host on this machine");
    }
    if !is_byte_route(url.path()) {
        return Err("not a file's bytes");
    }
    if !query_ok(&url) {
        return Err("needs a ticket and nothing else");
    }
    Ok(url)
}

/// A relayed response's status: a redirect is never followed nor passed on (it could point
/// anywhere); everything else is the host's answer.
pub fn relayed_status(status: u16) -> Result<u16, &'static str> {
    if (300..400).contains(&status) && status != 304 {
        Err("the host answered with a redirect")
    } else {
        Ok(status)
    }
}

/// `%XX` decoded (the player's URL carries the target URL encoded as one path segment).
pub fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

// ---- the range arithmetic (pure) ----------------------------------------------------------

/// What the player asked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Want {
    /// No range (or one this relay doesn't read: several, or malformed): from the start.
    Start,
    /// `bytes=a-` or `bytes=a-b`.
    From(u64, Option<u64>),
    /// `bytes=-n`: the last n bytes.
    Suffix(u64),
}

/// The player's `Range` header, read.
pub fn parse_range(header: Option<&str>) -> Want {
    let Some(spec) = header.map(str::trim).and_then(|h| h.strip_prefix("bytes=")) else { return Want::Start };
    if spec.contains(',') {
        return Want::Start;
    }
    let Some((a, b)) = spec.trim().split_once('-') else { return Want::Start };
    let (a, b) = (a.trim(), b.trim());
    match (a.is_empty(), b.is_empty()) {
        (true, false) => b.parse().map(Want::Suffix).unwrap_or(Want::Start),
        (false, _) => {
            let Ok(start) = a.parse::<u64>() else { return Want::Start };
            if b.is_empty() {
                return Want::From(start, None);
            }
            match b.parse::<u64>() {
                Ok(end) if end >= start => Want::From(start, Some(end)),
                _ => Want::Start,
            }
        }
        _ => Want::Start,
    }
}

/// Whether the file's size is needed first: a suffix longer than one chunk.
pub fn needs_total(want: Want, chunk: u64) -> bool {
    matches!(want, Want::Suffix(n) if n > chunk)
}

/// The `Range` the relay asks the host for: what the player wants, at most `chunk` bytes
/// of it. `total` is the file's size, when known (a long suffix needs it).
pub fn upstream_range(want: Want, total: Option<u64>, chunk: u64) -> String {
    let chunk = chunk.max(1);
    let from = |start: u64, end: Option<u64>| {
        let last = start.saturating_add(chunk - 1);
        format!("bytes={start}-{}", end.map_or(last, |e| e.min(last)))
    };
    match want {
        Want::Start => from(0, None),
        Want::From(a, b) => from(a, b),
        Want::Suffix(n) if n <= chunk => format!("bytes=-{n}"),
        Want::Suffix(n) => match total {
            Some(t) => from(t.saturating_sub(n), None),
            None => format!("bytes=-{chunk}"),
        },
    }
}

/// The partial file a download writes before it takes its name: beside it, marked with
/// `nonce` so it can't be a file of the user's.
pub fn part_path(dest: &Path, nonce: u64) -> PathBuf {
    let mut name = dest.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(format!(".{nonce:x}.ganban-part"));
    dest.with_file_name(name)
}

// ---- the player's scheme ------------------------------------------------------------------

/// The scheme's handler: one byte range of a file on a connected workspace.
pub fn handle(app: tauri::AppHandle, request: Request<Vec<u8>>, responder: tauri::UriSchemeResponder) {
    tauri::async_runtime::spawn(async move {
        responder.respond(relay(&app, request).await);
    });
}

fn plain(status: StatusCode, msg: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(msg.as_bytes().to_vec())
        .unwrap_or_default()
}

async fn relay(app: &tauri::AppHandle, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let head = request.method() == Method::HEAD;
    if !head && request.method() != Method::GET {
        return plain(StatusCode::METHOD_NOT_ALLOWED, "only GET and HEAD");
    }
    let Some(target) = percent_decode(request.uri().path().trim_start_matches('/')) else {
        return plain(StatusCode::BAD_REQUEST, "not a URL");
    };
    let Some(state) = app.try_state::<RelayHosts>() else {
        return plain(StatusCode::SERVICE_UNAVAILABLE, "not ready");
    };
    let url = match allowed_target(&target, &state.origins(), false) {
        Ok(u) => u,
        Err(why) => return plain(StatusCode::FORBIDDEN, why),
    };
    let header = |name| request.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_owned);
    let client = &state.player;
    let timeout = Duration::from_secs(60);

    if head {
        return match client.head(url).timeout(timeout).send().await {
            Ok(r) => match relayed_status(r.status().as_u16()) {
                Ok(s) => respond(s, r.headers(), true, Vec::new()),
                Err(why) => plain(StatusCode::BAD_GATEWAY, why),
            },
            Err(_) => plain(StatusCode::BAD_GATEWAY, "the host can't be reached"),
        };
    }

    let want = parse_range(header(RANGE).as_deref());
    let total = if needs_total(want, CHUNK) {
        match client.head(url.clone()).timeout(timeout).send().await {
            Ok(r) if r.status().is_success() => r.content_length(),
            _ => None,
        }
    } else {
        None
    };
    let mut rb = client.get(url).timeout(timeout).header(RANGE, upstream_range(want, total, CHUNK));
    if let Some(v) = header(IF_RANGE) {
        rb = rb.header(IF_RANGE, v);
    }
    let mut resp = match rb.send().await {
        Ok(r) => r,
        Err(_) => return plain(StatusCode::BAD_GATEWAY, "the host can't be reached"),
    };
    let status = match relayed_status(resp.status().as_u16()) {
        Ok(s) => s,
        Err(why) => return plain(StatusCode::BAD_GATEWAY, why),
    };
    // At most one chunk in memory: a host that sends more (one that ignored the range) is refused.
    let mut body = Vec::new();
    loop {
        match resp.chunk().await {
            Ok(Some(bytes)) => {
                if (body.len() + bytes.len()) as u64 > CHUNK {
                    return plain(StatusCode::BAD_GATEWAY, "the host sent more than was asked");
                }
                body.extend_from_slice(&bytes);
            }
            Ok(None) => break,
            Err(_) => return plain(StatusCode::BAD_GATEWAY, "the host stopped mid-way"),
        }
    }
    respond(status, resp.headers(), false, body)
}

/// The host's answer passed on: its status, the headers a player reads, and the body.
fn respond(status: u16, from: &HeaderMap, head: bool, body: Vec<u8>) -> Response<Vec<u8>> {
    let mut b = Response::builder()
        .status(status)
        .header("cache-control", "no-store")
        .header("x-content-type-options", "nosniff");
    for name in [CONTENT_TYPE, CONTENT_RANGE, ACCEPT_RANGES, ETAG] {
        if let Some(v) = from.get(&name) {
            b = b.header(name, v.as_bytes());
        }
    }
    if head {
        if let Some(v) = from.get(CONTENT_LENGTH) {
            b = b.header(CONTENT_LENGTH, v.as_bytes());
        }
    }
    b.body(body).unwrap_or_default()
}

// ---- a download to disk -------------------------------------------------------------------

/// How far a download has come.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub received: u64,
    pub total: Option<u64>,
}

/// Where a download went.
#[derive(serde::Serialize)]
pub struct Saved {
    pub path: String,
    pub bytes: u64,
}

/// Save a file to a place the user chooses here (the system's save dialog, opened by the
/// shell, so no page can name a path), streamed from its host: `url` is its ticket URL on a
/// connected workspace. None when the user cancels.
#[tauri::command]
pub async fn relay_download(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, RelayHosts>,
    url: String,
    file_name: String,
    on_progress: tauri::ipc::Channel<DownloadProgress>,
) -> Result<Option<Saved>, String> {
    use tauri_plugin_dialog::DialogExt;
    let url = allowed_target(&url, &state.origins(), true).map_err(|why| format!("Not downloaded: {why}."))?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().set_title(format!("Save {file_name}")).set_file_name(file_name).set_parent(&window).save_file(
        move |p| {
            let _ = tx.send(p);
        },
    );
    let Some(chosen) = rx.await.ok().flatten() else { return Ok(None) };
    let dest = chosen.into_path().map_err(|e| format!("Not downloaded: {e}"))?;
    if !dest.is_absolute() || dest.file_name().is_none() {
        return Err("Not downloaded: choose a place to save it.".into());
    }
    let resp = state.download.get(url).send().await.map_err(|e| format!("The host can't be reached: {e}"))?;
    let status = relayed_status(resp.status().as_u16()).map_err(str::to_string)?;
    if status != 200 {
        return Err(format!("The host refused (HTTP {status})."));
    }
    let bytes = save_stream(resp, &dest, |p| {
        let _ = on_progress.send(p);
    })
    .await?;
    Ok(Some(Saved { path: dest.display().to_string(), bytes }))
}

/// How long a download waits for the host's next bytes before it gives up.
const STALL: Duration = Duration::from_secs(60);

/// Write a response's body to `dest` through a part file of its own, which takes the name only
/// once the body is whole (as long as the host said it was); on any failure the part is
/// removed and nothing is left under `dest`.
async fn save_stream(
    mut resp: reqwest::Response,
    dest: &Path,
    progress: impl Fn(DownloadProgress),
) -> Result<u64, String> {
    let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos() as u64)
        ^ u64::from(std::process::id());
    let part = part_path(dest, nonce);
    let total = resp.content_length();
    // A new file only: never one already there (it isn't ours to remove).
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&part)
        .await
        .map_err(|e| format!("Can't write there: {e}"))?;
    let written = async {
        use tokio::io::AsyncWriteExt;
        let mut received = 0u64;
        let mut told = Instant::now();
        progress(DownloadProgress { received, total });
        while let Some(bytes) = tokio::time::timeout(STALL, resp.chunk())
            .await
            .map_err(|_| "The host stopped sending.".to_string())?
            .map_err(|e| format!("The download stopped: {e}"))?
        {
            file.write_all(&bytes).await.map_err(|e| format!("Can't write there: {e}"))?;
            received += bytes.len() as u64;
            if told.elapsed() >= Duration::from_millis(250) {
                told = Instant::now();
                progress(DownloadProgress { received, total });
            }
        }
        if total.is_some_and(|t| t != received) {
            return Err("The download stopped before the end.".to_string());
        }
        file.flush().await.map_err(|e| format!("Can't write there: {e}"))?;
        file.sync_all().await.map_err(|e| format!("Can't write there: {e}"))?;
        tokio::fs::rename(&part, dest).await.map_err(|e| format!("Can't save it under that name: {e}"))?;
        progress(DownloadProgress { received, total });
        Ok(received)
    }
    .await;
    drop(file);
    if written.is_err() {
        let _ = tokio::fs::remove_file(&part).await;
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hosts() -> Vec<String> {
        origins_of(&[
            "http://studio.lan:8765/".into(),
            "https://Team.Example.com".into(),
            "http://127.0.0.1:8765".into(),
        ])
    }
    const T: &str = "?ticket=ab12CD34";

    fn allow(url: &str) -> Result<Url, &'static str> {
        allowed_target(url, &hosts(), false)
    }

    #[test]
    fn the_three_byte_routes_on_a_connected_host() {
        for path in ["/files/12", "/projects/files/7/download", "/event-files/3"] {
            assert!(allow(&format!("http://studio.lan:8765{path}{T}")).is_ok(), "{path}");
            assert!(allow(&format!("http://studio.lan:8765{path}{T}&inline=1")).is_ok(), "{path} inline");
        }
        assert!(allow(&format!("https://team.example.com/files/1{T}")).is_ok(), "default port, case of the host");
        assert!(allow(&format!("https://team.example.com:443/files/1{T}")).is_ok(), "the default port written out");
    }

    #[test]
    fn another_host_or_port_or_scheme_is_refused() {
        assert!(allow(&format!("http://other.lan:8765/files/1{T}")).is_err(), "another host");
        assert!(allow(&format!("http://studio.lan:8766/files/1{T}")).is_err(), "another port");
        assert!(allow(&format!("https://studio.lan:8765/files/1{T}")).is_err(), "another scheme");
        assert!(allow(&format!("http://team.example.com/files/1{T}")).is_err(), "http where https is connected");
        assert!(allow(&format!("file:///etc/passwd{T}")).is_err(), "file");
        assert!(allowed_target(&format!("http://studio.lan:8765/files/1{T}"), &[], false).is_err(), "no hosts known");
    }

    #[test]
    fn a_lookalike_host_name_is_refused() {
        for url in [
            "http://studio.lan.evil.com:8765/files/1",
            "http://studio.lan.:8765/files/1",
            "http://evil.com:8765@studio.lan:8765/files/1",
            "http://studio.lan:8765@evil.com:8765/files/1",
            "https://team.example.com.evil.com/files/1",
            "https://xn--tam-example-xyz.com/files/1",
        ] {
            assert!(allow(&format!("{url}{T}")).is_err(), "{url}");
        }
    }

    #[test]
    fn this_machine_in_any_form_is_refused_to_the_player() {
        let local = vec![
            "http://127.0.0.1:8765".to_string(),
            "http://localhost:8765".to_string(),
            "http://[::1]:8765".to_string(),
        ];
        let local = origins_of(&local);
        for url in [
            "http://127.0.0.1:8765/files/1",
            "http://2130706433:8765/files/1",
            "http://0x7f.0.0.1:8765/files/1",
            "http://127.1:8765/files/1",
            "http://localhost:8765/files/1",
            "http://[::1]:8765/files/1",
        ] {
            assert!(allowed_target(&format!("{url}{T}"), &local, false).is_err(), "{url}");
        }
        // The other forms of 127.0.0.1 parse to it: a download may reach the local host, by any spelling.
        assert!(allowed_target(&format!("http://2130706433:8765/files/1{T}"), &local, true).is_ok());
        assert!(is_this_machine(&Url::parse("http://[::ffff:127.0.0.1]/").unwrap()));
        assert!(is_this_machine(&Url::parse("http://0.0.0.0/").unwrap()));
        assert!(is_this_machine(&Url::parse("http://app.localhost/").unwrap()));
        assert!(!is_this_machine(&Url::parse("http://192.168.1.20/").unwrap()));
    }

    #[test]
    fn an_ip_in_another_form_matches_only_its_own_address() {
        let ip = origins_of(&["http://192.168.1.20:8765".to_string()]);
        assert!(
            allowed_target(&format!("http://3232235796:8765/files/1{T}"), &ip, false).is_ok(),
            "the same address, as a number"
        );
        assert!(
            allowed_target(&format!("http://0xc0.0xa8.1.20:8765/files/1{T}"), &ip, false).is_ok(),
            "the same, in hex"
        );
        assert!(allowed_target(&format!("http://192.168.1.21:8765/files/1{T}"), &ip, false).is_err(), "the next one");
        assert!(
            allowed_target(&format!("http://3232235797:8765/files/1{T}"), &ip, false).is_err(),
            "the next one as a number"
        );
    }

    #[test]
    fn another_path_is_refused() {
        for path in [
            "/invoke",
            "/files",
            "/files/",
            "/files/1/extra",
            "/files/abc",
            "/files/%31",
            "/files/1/../../invoke",
            "/projects/files/1",
            "/projects/1/files",
            "/event-files/upload",
            "/files/12345678901234567890",
            "/",
        ] {
            assert!(allow(&format!("http://studio.lan:8765{path}{T}")).is_err(), "{path}");
        }
    }

    #[test]
    fn the_query_holds_one_ticket_and_nothing_else() {
        let base = "http://studio.lan:8765/files/1";
        assert!(allow(base).is_err(), "no ticket");
        assert!(allow(&format!("{base}?ticket=")).is_err(), "an empty ticket");
        assert!(allow(&format!("{base}?token=abc")).is_err(), "the device's sign-in");
        assert!(allow(&format!("{base}?ticket=ab&token=abc")).is_err(), "a ticket and the sign-in");
        assert!(allow(&format!("{base}?ticket=ab&ticket=cd")).is_err(), "two tickets");
        assert!(allow(&format!("{base}?ticket=a%20b")).is_err(), "a ticket that isn't letters and digits");
        assert!(allow(&format!("{base}?ticket=ab&inline=0")).is_err(), "another inline");
        assert!(allow(&format!("{base}?ticket=ab#x")).is_err(), "a fragment");
        assert!(allow(&format!("http://me:pw@studio.lan:8765/files/1{T}")).is_err(), "a sign-in in the URL");
    }

    #[test]
    fn a_redirect_is_never_passed_on() {
        for s in [301, 302, 303, 307, 308] {
            assert!(relayed_status(s).is_err(), "{s}");
        }
        for s in [200, 206, 304, 401, 404, 416] {
            assert_eq!(relayed_status(s), Ok(s));
        }
    }

    #[test]
    fn the_target_url_is_decoded_from_the_path() {
        let enc = "http%3A%2F%2Fstudio.lan%3A8765%2Ffiles%2F1%3Fticket%3Dab%26inline%3D1";
        assert_eq!(percent_decode(enc).as_deref(), Some("http://studio.lan:8765/files/1?ticket=ab&inline=1"));
        assert_eq!(percent_decode("bad%2"), None);
        assert_eq!(percent_decode("bad%zz"), None);
    }

    #[test]
    fn ranges_are_read() {
        assert_eq!(parse_range(None), Want::Start);
        assert_eq!(parse_range(Some("bytes=0-")), Want::From(0, None));
        assert_eq!(parse_range(Some("bytes=0-1")), Want::From(0, Some(1)));
        assert_eq!(parse_range(Some("bytes=100-199")), Want::From(100, Some(199)));
        assert_eq!(parse_range(Some("bytes=-500")), Want::Suffix(500));
        assert_eq!(parse_range(Some("bytes=5-3")), Want::Start, "backwards");
        assert_eq!(parse_range(Some("bytes=0-1,5-9")), Want::Start, "several");
        assert_eq!(parse_range(Some("items=0-1")), Want::Start, "another unit");
        assert_eq!(parse_range(Some("bytes=x-")), Want::Start, "malformed");
    }

    #[test]
    fn at_most_a_chunk_is_asked_for() {
        let c = 1000;
        assert_eq!(upstream_range(Want::Start, None, c), "bytes=0-999");
        assert_eq!(upstream_range(Want::From(0, None), None, c), "bytes=0-999");
        assert_eq!(upstream_range(Want::From(0, Some(1)), None, c), "bytes=0-1", "a probe stays small");
        assert_eq!(upstream_range(Want::From(5000, Some(5999)), None, c), "bytes=5000-5999", "exactly a chunk");
        assert_eq!(upstream_range(Want::From(5000, Some(9999)), None, c), "bytes=5000-5999", "more: capped");
        assert_eq!(upstream_range(Want::From(5000, None), None, c), "bytes=5000-5999");
        assert_eq!(upstream_range(Want::Suffix(300), None, c), "bytes=-300");
        assert!(!needs_total(Want::Suffix(300), c));
        assert!(needs_total(Want::Suffix(3000), c));
        assert_eq!(
            upstream_range(Want::Suffix(3000), Some(10_000), c),
            "bytes=7000-7999",
            "a long suffix starts where it should"
        );
        assert_eq!(upstream_range(Want::Suffix(3000), Some(2000), c), "bytes=0-999", "longer than the file");
        assert_eq!(
            upstream_range(Want::From(u64::MAX - 1, None), None, c),
            format!("bytes={}-{}", u64::MAX - 1, u64::MAX),
            "no overflow"
        );
    }

    #[test]
    fn a_download_writes_beside_its_name() {
        assert_eq!(part_path(Path::new("/tmp/a/film.mp4"), 255), PathBuf::from("/tmp/a/film.mp4.ff.ganban-part"));
    }

    /// A one-shot HTTP server on loopback that answers with `head` and `body`, then hangs up.
    fn serve_once(head: &'static str, body: Vec<u8>) -> String {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = l.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut s, _)) = l.accept() {
                let mut buf = [0u8; 2048];
                let _ = s.read(&mut buf);
                let _ = s.write_all(head.as_bytes());
                let _ = s.write_all(&body);
            }
        });
        format!("http://{addr}/files/1?ticket=ab")
    }

    /// The parts left beside `dest`.
    fn leftovers(dest: &Path) -> usize {
        std::fs::read_dir(dest.parent().unwrap())
            .unwrap()
            .filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().ends_with(".ganban-part"))
            .count()
    }

    #[tokio::test]
    async fn a_name_that_resolves_to_this_machine_is_refused_to_the_player() {
        use reqwest::dns::Resolve;
        use std::str::FromStr;
        let name = reqwest::dns::Name::from_str("localhost").unwrap();
        assert!(NotThisMachine.resolve(name).await.is_err(), "localhost, through the system's resolver");
        let a = |s: &str| s.parse::<std::net::SocketAddr>().unwrap();
        assert_eq!(
            elsewhere(vec![
                a("127.0.0.1:0"),
                a("[::1]:0"),
                a("0.0.0.0:0"),
                a("[::ffff:127.0.0.1]:0"),
                a("192.168.1.20:0")
            ]),
            vec![a("192.168.1.20:0")]
        );
    }

    #[tokio::test]
    async fn a_failed_download_leaves_a_users_part_file_alone() {
        let url = serve_once("HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\n", vec![7u8; 10]);
        let dest = tmp_dest("theirs");
        let theirs = dest.with_file_name("film.mp4.part");
        std::fs::write(&theirs, b"theirs").unwrap();
        let resp = reqwest::get(url).await.unwrap();
        assert!(save_stream(resp, &dest, |_| {}).await.is_err());
        assert_eq!(std::fs::read(&theirs).unwrap(), b"theirs");
        let _ = std::fs::remove_dir_all(dest.parent().unwrap());
    }

    fn tmp_dest(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ganban_relay_{tag}_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("film.mp4")
    }

    #[tokio::test]
    async fn a_whole_download_takes_its_name() {
        let url = serve_once("HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\n", b"hello".to_vec());
        let dest = tmp_dest("whole");
        let resp = reqwest::get(url).await.unwrap();
        assert_eq!(save_stream(resp, &dest, |_| {}).await, Ok(5));
        assert_eq!(std::fs::read(&dest).unwrap(), b"hello");
        assert_eq!(leftovers(&dest), 0);
        let _ = std::fs::remove_dir_all(dest.parent().unwrap());
    }

    #[tokio::test]
    async fn a_download_cut_half_way_leaves_nothing() {
        let url = serve_once("HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\n", vec![7u8; 40]);
        let dest = tmp_dest("cut");
        let resp = reqwest::get(url).await.unwrap();
        assert!(save_stream(resp, &dest, |_| {}).await.is_err());
        assert!(!dest.exists(), "no half file under the name");
        assert_eq!(leftovers(&dest), 0, "and no part left");
        let _ = std::fs::remove_dir_all(dest.parent().unwrap());
    }

    #[tokio::test]
    async fn a_failed_download_keeps_the_file_it_would_replace() {
        let url = serve_once("HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\n", vec![7u8; 10]);
        let dest = tmp_dest("keep");
        std::fs::write(&dest, b"mine").unwrap();
        let resp = reqwest::get(url).await.unwrap();
        assert!(save_stream(resp, &dest, |_| {}).await.is_err());
        assert_eq!(std::fs::read(&dest).unwrap(), b"mine");
        let _ = std::fs::remove_dir_all(dest.parent().unwrap());
    }
}
