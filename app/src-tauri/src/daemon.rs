//! The shell's link to ttyld: a passthrough for the UI's API calls, the
//! live event stream (re-emitted to every window), the menu bar badge and
//! native notifications.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::StreamExt;
use tauri::{AppHandle, Emitter, Manager};
use ttyl_api::api::{MateView, MergeState, MessageView, Role, StreamEvent};
use ttyl_api::Status;
use ttyl_client::{Client, Method};
use ttyl_desk::alerts::AlertKind;

use crate::{alerts, speech, windows};

/// A question or approval that has waited this long gets one reminder.
const ASK_REMINDER: Duration = Duration::from_secs(5 * 60);

pub fn data_dir() -> PathBuf {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_default();
    if cfg!(target_os = "macos") {
        home.join("Library/Application Support/ttyl")
    } else {
        std::env::var_os("XDG_DATA_HOME")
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

pub struct Daemon {
    pub client: Client,
    mates: Mutex<HashMap<String, MateView>>,
    /// Pending approvals by id: (mate id, tool name).
    approvals: Mutex<HashMap<String, (String, String)>>,
    /// Recent group messages, so `@all` makes one notification.
    groups: Mutex<std::collections::BTreeMap<String, GroupTally>>,
    /// Recent prompts sent by routines, so their replies read "is ready".
    routine_prompts: Mutex<std::collections::VecDeque<String>>,
    /// Merge cards already announced, so a retry doesn't buzz twice.
    merges_seen: Mutex<std::collections::HashSet<String>>,
}

#[derive(Default)]
struct GroupTally {
    msgs: Vec<String>,
    replied: u32,
    passed: u32,
    scheduled: bool,
}

impl Daemon {
    pub fn new(socket: PathBuf) -> Self {
        Self {
            client: Client::new(socket),
            mates: Mutex::new(HashMap::new()),
            approvals: Mutex::new(HashMap::new()),
            groups: Mutex::new(Default::default()),
            routine_prompts: Mutex::new(Default::default()),
            merges_seen: Mutex::new(Default::default()),
        }
    }

    pub fn view(&self, id: &str) -> Option<MateView> {
        self.mates.lock().unwrap().get(id).cloned()
    }

    pub fn views(&self) -> Vec<MateView> {
        let mut v: Vec<MateView> = self.mates.lock().unwrap().values().cloned().collect();
        v.sort_by_key(|c| c.number);
        v
    }

    pub fn open_count(&self) -> usize {
        self.mates.lock().unwrap().len()
    }

    fn has_approval(&self, mate_id: &str) -> bool {
        self.approvals
            .lock()
            .unwrap()
            .values()
            .any(|(cid, _)| cid == mate_id)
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
    // Integration tokens are for sessions' header helpers, never the UI.
    if path.split('?').next().unwrap_or("").ends_with("/headers") {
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
    let name = std::path::Path::new(&name)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| id.clone());
    let dir = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_default()
        .join("Downloads");
    let mut path = dir.join(&name);
    let mut n = 1;
    while path.exists() {
        path = dir.join(format!("{n} {name}"));
        n += 1;
    }
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    let mut cmd = std::process::Command::new("open");
    if reveal {
        cmd.arg("-R");
    }
    cmd.arg(&path).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

/// Opens an https URL (an integration sign-in or a provider's console) in
/// the default browser.
#[tauri::command]
pub fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") || url.chars().any(|c| c.is_control() || c == ' ') {
        return Err("only https links open from ttyl".into());
    }
    std::process::Command::new("open")
        .arg(&url)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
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
    // The command comes from ttyld (`tmux attach -t ttyl-<id>`); quote it
    // for AppleScript anyway.
    let escaped = command.replace('\\', "\\\\").replace('"', "\\\"");
    std::process::Command::new("osascript")
        .args([
            "-e",
            &format!("tell application \"Terminal\" to do script \"{escaped}\""),
            "-e",
            "tell application \"Terminal\" to activate",
        ])
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Starts ttyld if nothing answers on the socket.
async fn ensure_running(client: &Client) {
    if client
        .raw(Method::GET, "/v1/health", None::<&()>)
        .await
        .is_ok()
    {
        return;
    }
    // With the launch agent installed, launchd owns ttyld.
    let env = ttyl_setup::Env::current();
    if tauri::async_runtime::spawn_blocking(move || ttyl_setup::kickstart_agent(&env))
        .await
        .unwrap_or(false)
    {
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
    if let Err(e) = cmd.spawn() {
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

pub fn spawn_stream(app: AppHandle, daemon: Arc<Daemon>) {
    tauri::async_runtime::spawn(async move {
        loop {
            ensure_running(&daemon.client).await;
            match daemon.client.stream().await {
                Ok(mut events) => {
                    let _ = app.emit("ttyl://connection", true);
                    while let Some(Ok(ev)) = events.next().await {
                        handle(&app, &daemon, &ev);
                        let _ = app.emit("ttyl://event", &ev);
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
            let first = {
                let mut map = daemon.mates.lock().unwrap();
                let first = map.is_empty();
                *map = mates.iter().map(|c| (c.id.clone(), c.clone())).collect();
                first
            };
            if first {
                windows::restore_boxes(app, mates);
            }
        }
        StreamEvent::Mate { mate } => {
            let prev = daemon
                .mates
                .lock()
                .unwrap()
                .insert(mate.id.clone(), mate.clone());
            menu_changed |= prev.is_none();
            let was = prev.map(|p| p.status);
            if mate.status == Status::Error && was != Some(Status::Error) {
                alerts::show(
                    app,
                    Some(&mate.id),
                    AlertKind::Error,
                    &format!("{} hit a problem", daemon.name_of(&mate.id)),
                    mate.status_note
                        .as_deref()
                        .unwrap_or("Open its box to see what failed."),
                );
            }
            if mate.status == Status::Ask && was != Some(Status::Ask) {
                // An approval or a merge card announces itself; a question
                // is the mate's own `set_status blocked`.
                let merge = mate.status_note.as_deref() == Some("waiting for your merge");
                if !daemon.has_approval(&mate.id) && !merge {
                    alerts::show(
                        app,
                        Some(&mate.id),
                        AlertKind::Question,
                        &format!("{} has a question", daemon.name_of(&mate.id)),
                        mate.status_note
                            .as_deref()
                            .unwrap_or("Open its box to answer."),
                    );
                }
                remind_if_still_asking(app, mate);
            }
        }
        StreamEvent::MateClosed { id } => {
            menu_changed = true;
            daemon.mates.lock().unwrap().remove(id);
            windows::close_box_window(app, id);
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
            alerts::show(
                app,
                Some(&approval.mate_id),
                AlertKind::Approval,
                &format!("{} needs a yes", daemon.name_of(&approval.mate_id)),
                &format!(
                    "{}: {}",
                    approval.tool_name,
                    first_line(&approval.input_preview)
                ),
            );
        }
        StreamEvent::Message { message } => on_message(app, daemon, message),
        // Handoffs show in the boxes and the stand-up; replies notify.
        StreamEvent::Handoff { .. } => {}
        // Workspace settings only matter to the pages, which get every event.
        StreamEvent::Workspace { .. } | StreamEvent::WorkspaceRemoved { .. } => {}
        StreamEvent::Plugins { .. } | StreamEvent::Github { .. } => {}
        // A queued message taken back: the boxes drop it themselves.
        StreamEvent::MessageDeleted { .. } => {}
        StreamEvent::Merge { merge } => {
            let fresh = merge.state == MergeState::Open
                && daemon.merges_seen.lock().unwrap().insert(merge.id.clone());
            if fresh {
                alerts::show(
                    app,
                    Some(&merge.mate_id),
                    AlertKind::Approval,
                    &format!(
                        "{} asks you to merge {}#{}",
                        daemon.name_of(&merge.mate_id),
                        merge.repo,
                        merge.number
                    ),
                    first_line(&merge.summary),
                );
                windows::show_huddle(app.clone());
            }
        }
        StreamEvent::Routine { routine } => {
            // A routine that just ran but couldn't send says why; a sent one
            // speaks through its mate's reply.
            let fresh = routine.last_run_at.is_some_and(|t| now_ms() - t < 15_000);
            if let (true, Some(result)) = (fresh, routine.last_result.as_deref()) {
                if result != "sent" {
                    alerts::show(
                        app,
                        None,
                        AlertKind::Routine,
                        &format!("Routine for {} didn't run", routine.mate),
                        result.trim_start_matches("skipped: "),
                    );
                }
            }
        }
        StreamEvent::RoutineDeleted { .. } => {}
        StreamEvent::Notify {
            mate_id,
            title,
            body,
        } => {
            let name = daemon.name_of(mate_id);
            let title = match title {
                Some(t) => format!("{name}: {t}"),
                None => name,
            };
            alerts::show(app, Some(mate_id), AlertKind::Note, &title, body);
        }
        StreamEvent::ShowBox { mate_id, .. } => {
            // A mate's `show_box`: beside the others, keyboard stays put.
            let (app, id) = (app.clone(), mate_id.clone());
            tauri::async_runtime::spawn(async move {
                let _ = crate::windows::open_box(app, id, false, false).await;
            });
        }
        StreamEvent::Integration { integration: i } => {
            use ttyl_api::api::IntegrationState;
            let alert = match i.state {
                IntegrationState::Connected => {
                    Some((format!("{} is connected", i.name), AlertKind::Note))
                }
                IntegrationState::Expired => Some((
                    format!("{} needs you to sign in again", i.name),
                    AlertKind::Error,
                )),
                IntegrationState::Error => {
                    Some((format!("{} didn't connect", i.name), AlertKind::Error))
                }
                _ => None,
            };
            if let Some((title, kind)) = alert {
                let body = match (&i.note, i.state) {
                    (Some(note), IntegrationState::Expired | IntegrationState::Error) => {
                        first_line(note).to_owned()
                    }
                    _ => format!("Mates in {} can use it from now on.", i.profile),
                };
                alerts::show(app, None, kind, &title, &body);
            }
        }
        StreamEvent::Passed { msg_id, .. } => {
            let group = {
                let groups = daemon.groups.lock().unwrap();
                groups
                    .iter()
                    .find(|(_, g)| g.msgs.contains(msg_id))
                    .map(|(id, _)| id.clone())
            };
            if let Some(g) = group {
                on_group_activity(app, &g, false);
            }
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
        let closed: Vec<ttyl_api::api::ClosedMate> =
            daemon.client.get("/v1/closed").await.unwrap_or_default();
        let waiting: Vec<(String, String)> = {
            let approvals = daemon.approvals.lock().unwrap();
            let mut v: Vec<(String, String)> = approvals
                .values()
                .map(|(cid, tool)| {
                    (
                        cid.clone(),
                        format!("{} needs a yes: {tool}", daemon.name_of(cid)),
                    )
                })
                .collect();
            v.sort();
            v
        };
        if let (Some(tray), Ok(menu)) = (
            app.tray_by_id(crate::TRAY_ID),
            crate::tray_menu(&app, &waiting, &closed),
        ) {
            let _ = tray.set_menu(Some(menu));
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
            if let Some(g) = &m.group {
                let mut groups = daemon.groups.lock().unwrap();
                let entry = groups.entry(g.clone()).or_default();
                entry.msgs.push(m.id.clone());
                if groups.len() > 50 {
                    if let Some(oldest) = groups.keys().next().cloned() {
                        groups.remove(&oldest);
                    }
                }
            }
        }
        Role::Mate => {
            let group = m.reply_to.as_ref().and_then(|r| {
                let groups = daemon.groups.lock().unwrap();
                groups
                    .iter()
                    .find(|(_, g)| g.msgs.contains(r))
                    .map(|(id, _)| id.clone())
            });
            let routine = m
                .reply_to
                .as_ref()
                .is_some_and(|r| daemon.routine_prompts.lock().unwrap().contains(r));
            speech::on_reply(app, m, daemon.view(&m.mate_id).as_ref(), routine);
            let name = daemon.name_of(&m.mate_id);
            match group {
                Some(g) => on_group_activity(app, &g, true),
                None if routine => {
                    alerts::show(
                        app,
                        Some(&m.mate_id),
                        AlertKind::Routine,
                        &format!("{name} is ready"),
                        first_line(&m.text),
                    );
                }
                None => {
                    alerts::show(
                        app,
                        Some(&m.mate_id),
                        AlertKind::Reply,
                        &name,
                        first_line(&m.text),
                    );
                }
            }
        }
        Role::System => {}
    }
}

/// Counts group replies and passes, and shows one notification for the
/// whole group a few seconds after the first one, unless the huddle is up.
fn on_group_activity(app: &AppHandle, group: &str, replied: bool) {
    let daemon = app.state::<Arc<Daemon>>();
    let first = {
        let mut groups = daemon.groups.lock().unwrap();
        let Some(g) = groups.get_mut(group) else {
            return;
        };
        if replied {
            g.replied += 1;
        } else {
            g.passed += 1;
        }
        let first = !g.scheduled;
        g.scheduled = true;
        first
    };
    if !first {
        return;
    }
    let app = app.clone();
    let group = group.to_owned();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(8)).await;
        if windows::huddle_visible(&app) {
            return;
        }
        let daemon = app.state::<Arc<Daemon>>();
        let (replied, passed) = {
            let groups = daemon.groups.lock().unwrap();
            match groups.get(&group) {
                Some(g) => (g.replied, g.passed),
                None => return,
            }
        };
        let body = if passed > 0 {
            format!("{replied} replied, {passed} passed")
        } else {
            format!("{replied} mates replied")
        };
        alerts::show(&app, None, AlertKind::Group, "ttyl", &body);
    });
}

/// Five minutes after a mate starts waiting on you, one more nudge if it
/// still is (docs/DESIGN.md, "Escalation").
fn remind_if_still_asking(app: &AppHandle, mate: &MateView) {
    let app = app.clone();
    let (id, since) = (mate.id.clone(), mate.status_since);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(ASK_REMINDER).await;
        let daemon = app.state::<Arc<Daemon>>();
        let Some(c) = daemon.view(&id) else {
            return;
        };
        if c.status != Status::Ask || c.status_since != since {
            return;
        }
        let body = if daemon.has_approval(&id) {
            "An approval is still waiting in its box.".to_owned()
        } else {
            c.status_note
                .clone()
                .unwrap_or_else(|| "Still waiting on your answer.".into())
        };
        alerts::show(
            &app,
            Some(&id),
            AlertKind::Reminder,
            &format!("{} is still waiting", daemon.name_of(&id)),
            &body,
        );
    });
}

fn first_line(s: &str) -> &str {
    s.lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("")
        .trim()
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

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
