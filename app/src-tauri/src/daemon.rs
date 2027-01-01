//! The shell's link to ttyld: a passthrough for the UI's API calls, the
//! live event stream (re-emitted to every window), the menu bar badge and
//! native notifications.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use futures_util::StreamExt;
use tauri::{AppHandle, Emitter, Manager};
use ttyl_api::api::{MateView, MergeState, MessageView, Role, StreamEvent};
use ttyl_api::Status;
use ttyl_client::{Client, Method, StreamCursor, StreamError};
use ttyl_desk::alerts::AlertKind;

use crate::platform::{self, Open};
use crate::{alerts, speech, windows};

/// The app's own data folder; `TTYL_APP_DATA_DIR` moves it, so a dev copy
/// (scripts/sandbox-app.sh) leaves the installed app's folder alone.
pub fn data_dir() -> PathBuf {
    data_dir_from(|k| std::env::var_os(k))
}

fn data_dir_from(var: impl Fn(&str) -> Option<std::ffi::OsString>) -> PathBuf {
    if let Some(dir) = var("TTYL_APP_DATA_DIR") {
        return PathBuf::from(dir);
    }
    let home = var(ttyl_setup::HOME_VAR)
        .map(PathBuf::from)
        .unwrap_or_default();
    if cfg!(target_os = "macos") {
        home.join("Library/Application Support/ttyl")
    } else if cfg!(windows) {
        // ttyld's folder (crates/ttyld/src/paths.rs). Its pipe is named for
        // the `ttyld.sock` path in it.
        var("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("AppData").join("Local"))
            .join("ttyl")
    } else {
        var("XDG_DATA_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".local/share"))
            .join("ttyl")
    }
}

pub fn socket_path() -> PathBuf {
    std::env::var_os("TTYL_SOCKET")
        .map(PathBuf::from)
        .unwrap_or_else(|| data_dir().join("ttyld.sock"))
}

/// Whether the app was pointed at a ttyld of its own with `TTYL_SOCKET`, as
/// a dev copy is. It then uses only that ttyld (never launchd's, never one
/// it starts or replaces) and leaves the installed app's launch agent,
/// global hotkeys and single instance alone.
pub fn own_socket() -> bool {
    std::env::var_os("TTYL_SOCKET").is_some()
}

pub struct Daemon {
    pub client: Client,
    mates: Mutex<HashMap<String, MateView>>,
    /// Pending approvals by id: (mate id, tool name).
    approvals: Mutex<HashMap<String, (String, String)>>,
    /// Recent prompts sent by routines, so their replies read "is ready".
    routine_prompts: Mutex<std::collections::VecDeque<String>>,
    /// Merge cards already announced, so a retry doesn't buzz twice.
    merges_seen: Mutex<std::collections::HashSet<String>>,
}

impl Daemon {
    pub fn new(socket: PathBuf) -> Self {
        Self {
            client: Client::new(socket),
            mates: Mutex::new(HashMap::new()),
            approvals: Mutex::new(HashMap::new()),
            routine_prompts: Mutex::new(Default::default()),
            merges_seen: Mutex::new(Default::default()),
        }
    }

    /// The pid of the ttyld answering on the socket, when one does and says.
    pub async fn pid(&self) -> Option<u32> {
        self.client.get::<Version>("/v1/version").await.ok()?.pid
    }

    pub fn view(&self, id: &str) -> Option<MateView> {
        self.mates.lock().unwrap().get(id).cloned()
    }

    pub fn views(&self) -> Vec<MateView> {
        let mut v: Vec<MateView> = self.mates.lock().unwrap().values().cloned().collect();
        v.sort_by_key(|c| c.number);
        v
    }

    /// Open mates, not counting helpers.
    pub fn open_count(&self) -> usize {
        self.mates
            .lock()
            .unwrap()
            .values()
            .filter(|c| c.parent.is_none())
            .count()
    }

    /// The box a mate shows in: its own, or for a helper its parent's.
    pub fn box_of(&self, id: &str) -> String {
        self.mates
            .lock()
            .unwrap()
            .get(id)
            .and_then(|c| c.parent.clone())
            .unwrap_or_else(|| id.to_owned())
    }

    fn name_of(&self, id: &str) -> String {
        self.mates
            .lock()
            .unwrap()
            .get(id)
            .map(|c| c.name.clone().unwrap_or_else(|| format!("#{}", c.number)))
            .unwrap_or_else(|| "a mate".into())
    }
}

fn method(m: &str) -> Result<Method, String> {
    Method::from_bytes(m.as_bytes()).map_err(|_| format!("bad method {m}"))
}

/// Passes one API call from the UI to ttyld.
#[tauri::command]
pub async fn api(
    daemon: tauri::State<'_, Arc<Daemon>>,
    method: String,
    path: String,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    if !path.starts_with("/v1/") {
        return Err("only /v1 paths".into());
    }
    // Integration tokens and keys are for sessions' header helpers and
    // `ttyld mcp`, never the UI.
    let bare = path.split('?').next().unwrap_or("");
    if bare.ends_with("/headers") || bare.ends_with("/launch") {
        return Err("not available to the app".into());
    }
    let bytes = daemon
        .client
        .raw(self::method(&method)?, &path, body.as_ref())
        .await
        .map_err(|e| e.to_string())?;
    if bytes.is_empty() {
        return Ok(serde_json::Value::Null);
    }
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}

/// Saves a file a mate sent to ~/Downloads and opens it (or shows it in
/// Finder).
#[tauri::command]
pub async fn open_file(
    daemon: tauri::State<'_, Arc<Daemon>>,
    id: String,
    name: String,
    reveal: bool,
) -> Result<(), String> {
    let bytes = daemon
        .client
        .raw(Method::GET, &format!("/v1/files/{id}"), None::<&()>)
        .await
        .map_err(|e| e.to_string())?;
    open_copy(&bytes, &name, &id, reveal)
}

/// Shows a file of a mate's project in Finder (the Files surface, #1088).
/// The app names it only as `root/rest`; ttyld resolves it, refuses one
/// outside the mate's folders, and says where it is (`abs`). Never opens it.
#[tauri::command]
pub async fn reveal_tree_file(
    daemon: tauri::State<'_, Arc<Daemon>>,
    id: String,
    path: String,
) -> Result<(), String> {
    if id.contains(':') {
        return Err("The file is on another host.".into());
    }
    #[derive(serde::Deserialize)]
    struct Read {
        abs: Option<String>,
    }
    // `router.<n>` is the Captain's panel: its workspace's folders.
    let tree = match id
        .strip_prefix("router.")
        .and_then(|n| n.parse::<u32>().ok())
    {
        Some(n) => format!("/v1/workspaces/{n}/tree"),
        None => format!("/v1/mates/{}/tree", query_escape(&id)),
    };
    let read: Read = daemon
        .client
        .get(&format!("{tree}/read?path={}", query_escape(&path)))
        .await
        .map_err(|e| e.to_string())?;
    let abs = read.abs.ok_or("ttyld did not say where the file is")?;
    let path = std::path::Path::new(&abs);
    if !path.is_absolute() {
        return Err("ttyld did not return an absolute path".into());
    }
    platform::open(Open::Reveal(path))
}

/// A project Mermaid file uses the same escaped renderer as an artifact.
#[tauri::command]
pub fn file_diagram(source: &str) -> String {
    use ttyl_api::frame::{diagram, CSP};
    // srcdoc has no response headers. Set the artifact CSP inside the
    // document. The iframe itself enforces the sandbox attribute.
    let policy = CSP.trim_end_matches("; sandbox allow-scripts");
    diagram(source).replacen(
        "<!doctype html>",
        &format!(
            "<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"{policy}\">"
        ),
        1,
    )
}

/// `s` percent-encoded for a URL's path segment or query value.
fn query_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Writes `bytes` to ~/Downloads as `name` and opens it, or shows it in
/// Finder. A copy already there with the same bytes is reused.
fn open_copy(bytes: &[u8], name: &str, fallback: &str, reveal: bool) -> Result<(), String> {
    let name = std::path::Path::new(name)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| fallback.to_string());
    let dir = ttyl_setup::home().join("Downloads");
    let mut path = dir.join(&name);
    let mut n = 1;
    while path.exists() && std::fs::read(&path).ok().as_deref() != Some(bytes) {
        path = dir.join(format!("{n} {name}"));
        n += 1;
    }
    if !path.exists() {
        std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    }
    platform::open(if reveal {
        Open::Reveal(&path)
    } else {
        Open::Item(path.as_os_str())
    })
}

/// Copies a dropped file into ttyld's uploads and returns the attachment. For
/// a file a sandboxed app handed over (the screenshot thumbnail): macOS lets
/// only this app read it, so ttyld and the mates get EPERM on its own path.
#[tauri::command]
pub async fn upload_path(
    daemon: tauri::State<'_, Arc<Daemon>>,
    path: String,
) -> Result<ttyl_api::api::Attachment, String> {
    let upload = tokio::task::spawn_blocking(move || {
        let path = handed_over_path(std::path::Path::new(&path), &std::env::temp_dir())?;
        upload_of(&path)
    })
    .await
    .map_err(|e| e.to_string())??;
    daemon
        .client
        .post("/v1/uploads", &upload)
        .await
        .map_err(|e| e.to_string())
}

/// Only a file macOS handed this app (the screenshot thumbnail) may be copied:
/// after resolving symlinks it must sit in a `TemporaryItems` folder inside
/// the user's temp dir. Anything else would let the webview read any file.
fn handed_over_path(
    path: &std::path::Path,
    temp: &std::path::Path,
) -> Result<std::path::PathBuf, String> {
    let refused = || format!("can't attach {}", path.display());
    let real =
        std::fs::canonicalize(path).map_err(|e| format!("can't read {}: {e}", path.display()))?;
    let temp = std::fs::canonicalize(temp).map_err(|_| refused())?;
    let inner = real.strip_prefix(&temp).map_err(|_| refused())?;
    let in_temp_items = inner
        .parent()
        .is_some_and(|d| d.components().any(|c| c.as_os_str() == "TemporaryItems"));
    if in_temp_items {
        Ok(real)
    } else {
        Err(refused())
    }
}

/// ttyld's limit on one upload (core.rs `MAX_UPLOAD_BYTES`).
const MAX_UPLOAD: u64 = 25 * 1024 * 1024;

fn upload_of(path: &std::path::Path) -> Result<ttyl_api::api::Upload, String> {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| format!("can't attach {}", path.display()))?;
    let meta = std::fs::metadata(path).map_err(|e| format!("can't read {name}: {e}"))?;
    if !meta.is_file() {
        return Err(format!("{name} isn't a file"));
    }
    if meta.len() > MAX_UPLOAD {
        return Err(format!(
            "{name} is over 25 MB. Save it, then drop it from Finder."
        ));
    }
    let data = std::fs::read(path).map_err(|e| format!("can't read {name}: {e}"))?;
    Ok(ttyl_api::api::Upload {
        name,
        data_b64: base64::engine::general_purpose::STANDARD.encode(data),
        idempotency_key: None,
    })
}

pub async fn artifact_raw(daemon: &Daemon, id: &str, version: u32) -> Result<Vec<u8>, String> {
    if !crate::artifact_scheme::valid_id(id) {
        return Err("bad artifact id".into());
    }
    let bytes = daemon
        .client
        .raw(
            Method::GET,
            &format!("/v1/artifacts/{id}/v/{version}/raw"),
            None::<&()>,
        )
        .await
        .map_err(|e| e.to_string())?;
    Ok(bytes.to_vec())
}

/// One version of an artifact, as bytes, for its side-panel tab.
#[tauri::command]
pub async fn artifact_bytes(
    daemon: tauri::State<'_, Arc<Daemon>>,
    id: String,
    version: u32,
) -> Result<tauri::ipc::Response, String> {
    Ok(tauri::ipc::Response::new(
        artifact_raw(&daemon, &id, version).await?,
    ))
}

/// What the artifact tab does with a version: `copy` puts its text on the
/// clipboard, `save` asks where to save it (false when cancelled), `open`
/// and `reveal` save a copy to ~/Downloads and open it or show it in Finder.
#[tauri::command]
pub async fn artifact_file(
    app: AppHandle,
    daemon: tauri::State<'_, Arc<Daemon>>,
    id: String,
    version: u32,
    name: String,
    action: String,
) -> Result<bool, String> {
    let bytes = artifact_raw(&daemon, &id, version).await?;
    match action.as_str() {
        "copy" => platform::copy(&bytes)?,
        "open" | "reveal" => open_copy(&bytes, &name, &id, action == "reveal")?,
        "save" => {
            use tauri_plugin_dialog::DialogExt;
            let (tx, rx) = tokio::sync::oneshot::channel();
            app.dialog()
                .file()
                .set_file_name(&name)
                .save_file(move |picked| {
                    let _ = tx.send(picked.and_then(|p| p.into_path().ok()));
                });
            let Some(path) = rx.await.map_err(|e| e.to_string())? else {
                return Ok(false);
            };
            std::fs::write(path, &bytes).map_err(|e| e.to_string())?;
        }
        _ => return Err(format!("unknown action {action}")),
    }
    Ok(true)
}

/// Opens an https URL (an integration sign-in or a provider's console) in
/// the default browser.
#[tauri::command]
pub fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") || url.chars().any(|c| c.is_control() || c == ' ') {
        return Err("only https links open from ttyl".into());
    }
    platform::open(Open::Item(url.as_ref()))
}

/// Opens the mate's session in Terminal, so the owner can accept the
/// development-channel dialog by hand (compliance rule 6).
#[tauri::command]
pub async fn open_terminal(
    daemon: tauri::State<'_, Arc<Daemon>>,
    id: String,
) -> Result<(), String> {
    #[derive(serde::Deserialize)]
    struct Attach {
        command: Option<String>,
    }
    let a: Attach = daemon
        .client
        .get(&format!("/v1/mates/{id}/attach"))
        .await
        .map_err(|e| e.to_string())?;
    let command = a.command.ok_or("this mate has no terminal")?;
    platform::run_in_terminal(&command)
}

/// Opens a mate's folder (its worktrees) in Finder, or with `editor` its
/// `ttyl.code-workspace` in the app that opens those (Cursor, VS Code),
/// falling back to the folder when there is none. A mate on another host
/// (docs/HOSTS.md) opens over SSH in the editor through the hub's
/// `vscode-remote` link: its folder isn't on this Mac.
#[tauri::command]
pub async fn open_mate_folder(
    daemon: tauri::State<'_, Arc<Daemon>>,
    id: String,
    editor: bool,
) -> Result<(), String> {
    #[derive(serde::Deserialize)]
    struct Set {
        root: String,
        editor_file: Option<String>,
        #[serde(default)]
        remote: Option<String>,
    }
    let set: Set = daemon
        .client
        .get(&format!("/v1/mates/{id}/set"))
        .await
        .map_err(|e| e.to_string())?;
    if let Some(link) = set
        .remote
        .filter(|l| l.starts_with("vscode://vscode-remote/"))
    {
        return platform::open(Open::Item(link.as_ref()));
    }
    let file = set.editor_file.filter(|_| editor);
    if let Some(f) = &file {
        if platform::open_and_wait(Open::Item(f.as_ref())).is_ok() {
            return Ok(());
        }
    }
    platform::open(Open::Item(set.root.as_ref()))
}

/// Opens a memory folder in Finder: the mate's own with `mate`, else
/// workspace `workspace`'s project memory. ttyld names the folder and makes
/// it if it isn't there yet.
#[tauri::command]
pub async fn open_memory(
    daemon: tauri::State<'_, Arc<Daemon>>,
    mate: Option<String>,
    workspace: Option<u32>,
) -> Result<(), String> {
    #[derive(serde::Deserialize)]
    struct Folder {
        path: String,
    }
    let route = match (mate, workspace) {
        (Some(id), _) => format!("/v1/mates/{id}/memory"),
        (None, Some(n)) => format!("/v1/workspaces/{n}/memory"),
        (None, None) => return Err("which memory: a mate or a workspace?".into()),
    };
    let folder: Folder = daemon.client.get(&route).await.map_err(|e| e.to_string())?;
    platform::open(Open::Item(folder.path.as_ref()))
}

/// How long the app waits for the service's ttyld to answer, in 100 ms
/// steps, before it asks the service manager again.
const SERVICE_START_TRIES: u32 = 300;

/// Starts ttyld if nothing answers on the socket, and replaces one that is
/// older than this app (still running from before an update or a rebuild),
/// whose missing endpoints would make parts of the app fail.
async fn ensure_running(client: &Client) {
    if own_socket() {
        return;
    }
    if client
        .raw(Method::GET, "/v1/health", None::<&()>)
        .await
        .is_ok()
        && !replace_if_stale(client).await
    {
        return;
    }
    // With the launch agent installed, launchd owns ttyld, and the app
    // never starts a second one beside it: a ttyld that is slow to answer
    // (a large database, a migration after an update) is still starting.
    // Two at once each start a worker for every mate. The caller asks
    // again if this one doesn't come up.
    let env = ttyl_setup::Env::current();
    if tauri::async_runtime::spawn_blocking(move || ttyl_setup::kickstart_agent(&env))
        .await
        .unwrap_or(false)
    {
        for _ in 0..SERVICE_START_TRIES {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if client
                .raw(Method::GET, "/v1/health", None::<&()>)
                .await
                .is_ok()
            {
                break;
            }
        }
        return;
    }
    let env = ttyl_setup::Env::current();
    let beside = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(PathBuf::from));
    // `TTYLD_BIN` (set by `bun tauri dev`), next to the app, then PATH.
    let Some(bin) = ttyl_setup::find_ttyld(&env, beside.as_deref()) else {
        eprintln!(
            "ttyl: no ttyld to start. Run the app with `bun tauri dev` from app/ \
             (it builds ttyld), or set TTYLD_BIN to a ttyld binary."
        );
        return;
    };
    let log = data_dir().join("ttyld.log");
    let _ = std::fs::create_dir_all(data_dir());
    let out = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log);
    let mut cmd = std::process::Command::new(&bin);
    // Opened from Finder the app has a bare PATH; give ttyld one that
    // finds claude, tmux and bun where their installers put them.
    cmd.env("PATH", env.search_path());
    if let Some(claude) = env.find("claude") {
        cmd.env("TTYL_CLAUDE", claude);
    }
    if let Ok(f) = out {
        if let Ok(f2) = f.try_clone() {
            cmd.stdout(f).stderr(f2);
        }
    }
    if let Err(e) = ttyl_setup::windowless(&mut cmd).spawn() {
        eprintln!("ttyl: couldn't start {}: {e}", bin.display());
        return;
    }
    for _ in 0..30 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        if client
            .raw(Method::GET, "/v1/health", None::<&()>)
            .await
            .is_ok()
        {
            return;
        }
    }
    eprintln!(
        "ttyl: started {} but it didn't answer; see {}",
        bin.display(),
        log.display()
    );
}

#[derive(serde::Deserialize)]
struct Version {
    api: u32,
    /// The wire types' fingerprint; absent from ttylds before it existed.
    #[serde(default)]
    schema: Option<String>,
    #[serde(default)]
    version: Option<String>,
    pid: Option<u32>,
    /// The running binary's path and its modified time when it started;
    /// absent from ttylds before they reported it.
    #[serde(default)]
    exe: Option<String>,
    #[serde(default)]
    built: Option<u64>,
}

/// Whether a ttyld speaks exactly the app's protocol (its level is not
/// below the app's and it was built from the same wire types) and its
/// binary hasn't been rebuilt since it started.
fn current(v: &Version) -> bool {
    v.api >= ttyl_api::API_LEVEL && v.schema.as_deref() == Some(ttyl_api::API_SCHEMA) && !rebuilt(v)
}

/// Whether the file the ttyld runs from is newer than when it started, as
/// after `bun tauri dev` rebuilds it under a launchd-owned ttyld. One that
/// doesn't report its binary predates this check, so it's older than the app.
fn rebuilt(v: &Version) -> bool {
    let (Some(exe), Some(built)) = (v.exe.as_deref(), v.built) else {
        return true;
    };
    std::fs::metadata(exe)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .is_some_and(|d| d.as_secs() > built)
}

/// Set once the app has replaced a ttyld, so one that still doesn't match
/// (the only ttyld it can start is the same old build) is flagged once and
/// kept, not restarted on every reconnect.
static REPLACED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Whether the running ttyld was built from other sources than the app
/// (older, still running after an update) and is being replaced.
async fn replace_if_stale(client: &Client) -> bool {
    use std::sync::atomic::Ordering;
    let v: Option<Version> = client.get("/v1/version").await.ok();
    if v.as_ref().is_some_and(current) {
        return false;
    }
    if REPLACED.swap(true, Ordering::Relaxed) {
        static WARNED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        if !WARNED.swap(true, Ordering::Relaxed) {
            eprintln!(
                "ttyl: the restarted ttyld ({}) still doesn't match this app; live steps and \
                 newer features won't work until it is updated",
                v.as_ref()
                    .and_then(|v| v.version.as_deref())
                    .unwrap_or("unknown version"),
            );
        }
        return false;
    }
    eprintln!(
        "ttyl: the running ttyld ({}, api {}, schema {}) doesn't match the app (api {}, schema {}); restarting it",
        v.as_ref().and_then(|v| v.version.as_deref()).unwrap_or("unknown version"),
        v.as_ref().map_or(0, |v| v.api),
        v.as_ref().and_then(|v| v.schema.as_deref()).unwrap_or("none"),
        ttyl_api::API_LEVEL,
        ttyl_api::API_SCHEMA,
    );
    let env = ttyl_setup::Env::current();
    let beside = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(PathBuf::from));
    let bin = ttyl_setup::find_ttyld(&env, beside.as_deref());
    if bin.is_none() && !ttyl_setup::agent_installed(&env) {
        // Nothing newer to start: keep the old one rather than none.
        eprintln!("ttyl: no matching ttyld found; keeping the running one");
        return false;
    }
    let log = data_dir().join("ttyld.log");
    let pid = v.and_then(|v| v.pid);
    let _ = tauri::async_runtime::spawn_blocking(move || {
        ttyl_setup::replace_ttyld(&env, bin.as_deref(), &log, pid)
    })
    .await;
    // Wait for the old one to let go of the socket (launchd may already have
    // the new one up, which the caller's health check then finds).
    for _ in 0..30 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let up = client.get::<Version>("/v1/version").await.ok();
        if up.as_ref().is_some_and(current) {
            break;
        }
        if client
            .raw(Method::GET, "/v1/health", None::<&()>)
            .await
            .is_err()
        {
            break;
        }
    }
    true
}

pub fn spawn_stream(app: AppHandle, daemon: Arc<Daemon>) {
    tauri::async_runtime::spawn(async move {
        // Where to pick up after a drop, so ttyld replays what we missed.
        let mut cursor = StreamCursor::default();
        loop {
            ensure_running(&daemon.client).await;
            if daemon
                .client
                .raw(Method::GET, "/v1/health", None::<&()>)
                .await
                .is_ok()
            {
                crate::launch::mark("ttyld answered");
            }
            match daemon.client.stream_from(&cursor).await {
                Ok(mut frames) => {
                    crate::language::tell_daemon(&daemon).await;
                    crate::launch::mark("stream connected");
                    let _ = app.emit("ttyl://connection", true);
                    while let Some(item) = frames.next().await {
                        match item {
                            Ok(frame) => {
                                cursor.see(&frame);
                                handle(&app, &daemon, &frame.event);
                                let _ = app.emit("ttyl://event", &frame.event);
                            }
                            // One frame this build can't read (a newer
                            // ttyld's event): skip it, keep the stream.
                            Err(e @ StreamError::Malformed { .. }) => eprintln!("ttyl: {e}"),
                            Err(e) => {
                                eprintln!("ttyl: {e}");
                                break;
                            }
                        }
                    }
                }
                Err(e) => eprintln!("ttyl: can't reach ttyld: {e:#}"),
            }
            let _ = app.emit("ttyl://connection", false);
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    });
}

fn handle(app: &AppHandle, daemon: &Daemon, ev: &StreamEvent) {
    let mut menu_changed = false;
    match ev {
        StreamEvent::Snapshot { mates, approvals } => {
            menu_changed = true;
            *daemon.approvals.lock().unwrap() = approvals
                .iter()
                .map(|a| (a.id.clone(), (a.mate_id.clone(), a.tool_name.clone())))
                .collect();
            *daemon.mates.lock().unwrap() =
                mates.iter().map(|c| (c.id.clone(), c.clone())).collect();
        }
        StreamEvent::Mate { mate } => {
            let prev = daemon
                .mates
                .lock()
                .unwrap()
                .insert(mate.id.clone(), mate.clone());
            menu_changed |= prev.is_none();
        }
        StreamEvent::MateClosed { id } => {
            menu_changed = true;
            daemon.mates.lock().unwrap().remove(id);
        }
        StreamEvent::ApprovalResolved { id, .. } => {
            menu_changed = true;
            daemon.approvals.lock().unwrap().remove(id);
        }
        StreamEvent::Approval { approval } => {
            menu_changed = true;
            daemon.approvals.lock().unwrap().insert(
                approval.id.clone(),
                (approval.mate_id.clone(), approval.tool_name.clone()),
            );
        }
        StreamEvent::Message { message } => on_message(app, daemon, message),
        // A routed message's decision: the bar reads it; its message
        // follows as `message`.
        StreamEvent::Route { .. } => {}
        // Handoffs show in the boxes and the stand-up; replies notify.
        StreamEvent::Handoff { .. } => {}
        // Nothing on the Mac lists sessions yet.
        StreamEvent::Session { .. } => {}
        // Workspace settings and artifacts only matter to the pages, which get every event.
        StreamEvent::Workspace { .. }
        | StreamEvent::WorkspaceRemoved { .. }
        | StreamEvent::Artifact { .. }
        | StreamEvent::ArtifactDraft { .. }
        | StreamEvent::Prototype { .. }
        | StreamEvent::PrototypeRemoved { .. }
        | StreamEvent::PrototypeDraft { .. }
        | StreamEvent::StepInput { .. }
        | StreamEvent::TurnChanges { .. }
        | StreamEvent::ArtifactComment { .. } => {}
        StreamEvent::AgentCatalog { .. }
        | StreamEvent::Plugins { .. }
        | StreamEvent::Skills { .. }
        | StreamEvent::Github { .. }
        | StreamEvent::Usage { .. }
        | StreamEvent::Appearance { .. } => {}
        // Subagents and live turns show in their mate's box, which gets every event.
        StreamEvent::Subagent { .. } | StreamEvent::Turn { .. } => {}
        // A queued message taken back: the boxes drop it themselves.
        StreamEvent::MessageDeleted { .. } => {}
        // A rating changed on a reply already shown: the boxes patch it.
        StreamEvent::MessageRated { .. } => {}
        // A mate consulted, read a box or searched memory: the panels show it.
        StreamEvent::Talk { .. } => {}
        // A talk between mates started or ended: the panels show it.
        StreamEvent::Talking { .. } => {}
        // A mate's Crew Feed changed: the Feed view reads it.
        StreamEvent::CrewFeed { .. } => {}
        // A workspace's crew bounds changed: the Captain's panel reads them.
        StreamEvent::CrewBounds { .. } => {}
        StreamEvent::Merge { merge } => {
            let fresh = merge.state == MergeState::Open
                && daemon.merges_seen.lock().unwrap().insert(merge.id.clone());
            if fresh {
                windows::tell(
                    app,
                    windows::Show::Merge {
                        mate_id: merge.mate_id.clone(),
                    },
                );
            }
        }
        // ttyld decides what deserves a notification; this Mac applies
        // the owner's settings and its noise rules.
        StreamEvent::Alert { alert } => {
            // A group summary isn't needed while the huddle shows replies.
            let skip = alert.kind == AlertKind::Group && windows::shows_huddle(app);
            if !skip {
                alerts::show(
                    app,
                    alert.mate_id.as_deref(),
                    alert.kind,
                    &alert.title,
                    &alert.body,
                );
            }
        }
        StreamEvent::Hello { .. }
        | StreamEvent::Remote { .. }
        | StreamEvent::Hosts { .. }
        | StreamEvent::Import { .. } => {}
        // A streamed scan's next view: the import sheet reads it.
        StreamEvent::Scan { .. } => {}
        // The call view follows its own room.
        StreamEvent::Call { .. } => {}
        // The router panel reads its chat's new messages itself.
        StreamEvent::RouterChat { .. } => {}
        StreamEvent::Routine { .. }
        | StreamEvent::RoutineDeleted { .. }
        | StreamEvent::Notify { .. }
        | StreamEvent::Integration { .. }
        | StreamEvent::IntegrationRemoved { .. }
        | StreamEvent::Passed { .. } => {}
        StreamEvent::Term { .. } | StreamEvent::TermClosed { .. } => {}
        StreamEvent::AppAction { action } => crate::hotkeys::dispatch(app, *action),
        // The window's (lib/studio.ts); ttyld sends `show_box` with it.
        StreamEvent::StudioOpen { .. } => {}
        StreamEvent::ShowBox { mate_id, .. } => {
            // A mate's `show_box`: beside the others, keyboard stays put.
            windows::tell(
                app,
                windows::Show::Mate {
                    id: mate_id.clone(),
                    focus: false,
                },
            );
        }
    }
    update_badge(app, daemon);
    if menu_changed {
        refresh_menu(app.clone());
    }
}

/// Rebuilds the menu bar menu with what's waiting on you and what can be
/// reopened.
pub(crate) fn refresh_menu(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let daemon = app.state::<Arc<Daemon>>();
        let archived: Vec<ttyl_api::api::ArchivedMate> =
            daemon.client.get("/v1/archived").await.unwrap_or_default();
        let waiting: Vec<(String, String)> = {
            let approvals = daemon.approvals.lock().unwrap();
            let mut v: Vec<(String, String)> = approvals
                .values()
                .map(|(cid, tool)| {
                    (
                        cid.clone(),
                        ttyl_api::i18n::trf(
                            "{name} needs a yes: {tool}",
                            &[("name", &daemon.name_of(cid)), ("tool", tool)],
                        ),
                    )
                })
                .collect();
            v.sort();
            v
        };
        if let (Some(tray), Ok(menu)) = (
            app.tray_by_id(crate::TRAY_ID),
            crate::tray_menu(&app, &waiting, &archived),
        ) {
            let _ = tray.set_menu(Some(menu));
        }
        // Off a Mac the app menu would land on the window again (windows.rs).
        #[cfg(target_os = "macos")]
        if let Ok(menu) = crate::menus::app_menu(&app, &archived) {
            let _ = app.set_menu(menu);
        }
    });
}

fn on_message(app: &AppHandle, daemon: &Daemon, m: &MessageView) {
    match m.role {
        Role::User => {
            if m.routine.is_some() {
                let mut r = daemon.routine_prompts.lock().unwrap();
                r.push_back(m.id.clone());
                if r.len() > 50 {
                    r.pop_front();
                }
            }
        }
        // A helper's replies reach its parent, which speaks for it, and an
        // answer to a wrap-up is read in the box, not aloud.
        Role::Mate if m.wrap_up || daemon.view(&m.mate_id).is_some_and(|c| c.parent.is_some()) => {}
        Role::Mate => {
            let routine = m
                .reply_to
                .as_ref()
                .is_some_and(|r| daemon.routine_prompts.lock().unwrap().contains(r));
            speech::on_reply(app, m, daemon.view(&m.mate_id).as_ref(), routine);
        }
        Role::System => {}
    }
}

/// The menu bar icon mirrors the most urgent state: a count of mates in
/// `ask`, or else in `error`.
fn update_badge(app: &AppHandle, daemon: &Daemon) {
    let mates = daemon.mates.lock().unwrap();
    let ask = mates.values().filter(|c| c.status == Status::Ask).count();
    let err = mates.values().filter(|c| c.status == Status::Error).count();
    let count = match (ask, err) {
        (0, 0) => String::new(),
        (0, e) => format!("!{e}"),
        (a, _) => format!("?{a}"),
    };
    *BADGE.lock().unwrap() = count;
    drop(mates);
    paint_title(app);
}

static BADGE: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());
static MIC_LIVE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// A red-dot prefix on the menu bar title while the microphone is open, so
/// listening is never invisible (docs/DESIGN.md, "Voice").
pub fn set_mic_indicator(app: &AppHandle, live: bool) {
    MIC_LIVE.store(live, std::sync::atomic::Ordering::SeqCst);
    paint_title(app);
}

fn paint_title(app: &AppHandle) {
    let count = BADGE.lock().unwrap().clone();
    let mic = MIC_LIVE.load(std::sync::atomic::Ordering::SeqCst);
    let title = match (mic, count.is_empty()) {
        (false, true) => None,
        (false, false) => Some(count),
        (true, true) => Some("●".to_owned()),
        (true, false) => Some(format!("● {count}")),
    };
    if let Some(tray) = app.tray_by_id(crate::TRAY_ID) {
        let _ = tray.set_title(title.as_deref());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsString;

    #[test]
    fn a_tree_path_is_escaped_whole() {
        assert_eq!(query_escape("web/src/a b.ts"), "web%2Fsrc%2Fa%20b.ts");
        assert_eq!(query_escape("../x?y=1&z"), "..%2Fx%3Fy%3D1%26z");
        assert_eq!(query_escape("ação"), "a%C3%A7%C3%A3o");
    }

    #[test]
    fn file_diagram_uses_the_artifact_sandbox_and_escapes_its_source() {
        let html = file_diagram("graph TD\nA --> B</pre><script>alert(1)</script>");
        assert!(html.starts_with(r#"<!doctype html><meta http-equiv="Content-Security-Policy""#));
        assert!(html.contains("connect-src 'none'"));
        assert!(html.contains("B&lt;/pre&gt;&lt;script&gt;alert(1)&lt;/script&gt;"));
        assert!(!html.contains("<script>alert(1)</script>"));
    }

    #[cfg(unix)]
    #[test]
    fn only_a_temporary_item_in_the_temp_dir_may_be_copied() {
        let root = std::env::temp_dir().join(format!("ttyl-handed-{}", std::process::id()));
        let temp = root.join("T");
        let items = temp.join("TemporaryItems").join("NSIRD_screencaptureui_1");
        std::fs::create_dir_all(&items).unwrap();
        // A TemporaryItems folder outside the temp dir.
        let elsewhere = root.join("TemporaryItems");
        std::fs::create_dir_all(&elsewhere).unwrap();
        let shot = items.join("shot.png");
        let secret = temp.join("secret.txt");
        let outside = elsewhere.join("shot.png");
        for f in [&shot, &secret, &outside] {
            std::fs::write(f, b"x").unwrap();
        }
        let ok = |p: &std::path::Path| handed_over_path(p, &temp);

        assert_eq!(ok(&shot).unwrap(), std::fs::canonicalize(&shot).unwrap());
        assert!(ok(&secret).is_err(), "in the temp dir, not TemporaryItems");
        assert!(ok(&outside).is_err(), "TemporaryItems outside the temp dir");
        assert!(ok(std::path::Path::new("/etc/hosts")).is_err());
        assert!(ok(&items.join("missing.png")).is_err());
        // A symlink in TemporaryItems resolves to where it points.
        let link = items.join("link.png");
        std::os::unix::fs::symlink(&secret, &link).unwrap();
        assert!(ok(&link).is_err(), "symlink out of TemporaryItems");
        // `..` can't climb out either.
        assert!(ok(&items.join("..").join("..").join("secret.txt")).is_err());
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn a_dropped_file_goes_to_ttyld_as_its_bytes_up_to_the_limit() {
        let dir = std::env::temp_dir().join(format!("ttyl-upload-of-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let shot = dir.join("Screenshot 2026-12-08 at 05.58.19.png");
        std::fs::write(&shot, b"\x89PNG pixels").unwrap();
        let up = upload_of(&shot).unwrap();
        assert_eq!(up.name, "Screenshot 2026-12-08 at 05.58.19.png");
        let data = base64::engine::general_purpose::STANDARD
            .decode(&up.data_b64)
            .unwrap();
        assert_eq!(data, b"\x89PNG pixels");

        let big = dir.join("recording.mov");
        std::fs::File::create(&big)
            .unwrap()
            .set_len(MAX_UPLOAD + 1)
            .unwrap();
        assert!(upload_of(&big).is_err());
        assert!(upload_of(&dir).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn data_dir_follows_the_override() {
        let dir = data_dir_from(|k| match k {
            "TTYL_APP_DATA_DIR" => Some(OsString::from("/tmp/ttyl-sandbox/app")),
            "HOME" => Some(OsString::from("/Users/someone")),
            _ => None,
        });
        assert_eq!(dir, PathBuf::from("/tmp/ttyl-sandbox/app"));
    }

    #[test]
    fn data_dir_defaults_to_the_installed_apps_folder() {
        let dir = data_dir_from(|k| match k {
            ttyl_setup::HOME_VAR => Some(OsString::from("/Users/someone")),
            "LOCALAPPDATA" => Some(OsString::from(r"C:\Users\someone\AppData\Local")),
            _ => None,
        });
        let want = if cfg!(target_os = "macos") {
            "/Users/someone/Library/Application Support/ttyl"
        } else if cfg!(windows) {
            r"C:\Users\someone\AppData\Local\ttyl"
        } else {
            "/Users/someone/.local/share/ttyl"
        };
        assert_eq!(dir, PathBuf::from(want));
    }
}
