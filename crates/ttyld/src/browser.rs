//! The workspace's shared browser, which mates drive with the `browser_*`
//! tools. One headless Chromium per workspace, started by the first
//! `open` and stopped when its last tab closes or it sits idle. Every tab
//! has an owner, the mate that opened it: mates see each other's tabs in
//! `tabs` so they can coordinate, and only the owner can drive a tab.
//! CDP stays in here; no mate is given the endpoint.

mod cdp;
mod find;
mod marks;
mod snapshot;
mod view;

pub use marks::Tell;
pub use view::ViewIn;

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::{broadcast, mpsc};
use ttyl_api::channel::{BrowserAct, BrowserCall, BrowserGo};

use crate::util::now_ms;
use cdp::{Cdp, Event};

/// A browser no mate has used for this long is stopped.
const IDLE: Duration = Duration::from_secs(15 * 60);
/// How long the browser may take to start listening.
const START_TIMEOUT: Duration = Duration::from_secs(15);
/// How long navigation waits for the page to finish loading.
const LOAD_TIMEOUT: Duration = Duration::from_secs(15);
/// The page size every tab gets, in CSS pixels.
const VIEWPORT: (u32, u32) = (1280, 800);
/// The console lines a tab keeps between reads.
const CONSOLE_KEEP: usize = 200;
/// The longest text `evaluate` returns.
const MAX_EVAL_CHARS: usize = 20_000;
/// The tallest full-page screenshot, in CSS pixels.
const MAX_SHOT_HEIGHT: f64 = 8000.0;

/// The owner of the tabs the person opens from the panel. Any mate may
/// drive them: the person and the mates work on the same page.
const PERSON: &str = "person";

/// The mate making a call.
pub struct Caller {
    pub id: String,
    /// `#2 mobile-ui`, as other mates see it in `tabs`.
    pub label: String,
}

/// What a call answers: text, and a PNG for a screenshot.
#[derive(Debug)]
pub struct Answer {
    pub text: String,
    pub png_b64: Option<String>,
}

impl From<String> for Answer {
    fn from(text: String) -> Self {
        Answer {
            text,
            png_b64: None,
        }
    }
}

type Running = Arc<tokio::sync::Mutex<HashMap<u32, Arc<Browser>>>>;

/// What a workspace's viewers get: page states and frames, as JSON
/// ([`view`]). It outlives the browser, so a panel left open sees the next one.
type Out = broadcast::Sender<Arc<str>>;

/// Every workspace's browser.
pub struct Browsers {
    data_dir: PathBuf,
    running: Running,
    outs: Mutex<HashMap<u32, Out>>,
    marks: Mutex<HashMap<u32, Arc<Mutex<marks::Marks>>>>,
    tell: std::sync::OnceLock<Tell>,
    /// Each workspace's panel page area, so a browser opens at its size.
    sizes: Mutex<HashMap<u32, (u32, u32)>>,
}

impl Browsers {
    pub fn new(data_dir: &Path) -> Self {
        Browsers {
            data_dir: data_dir.to_owned(),
            running: Running::default(),
            outs: Mutex::default(),
            marks: Mutex::default(),
            tell: std::sync::OnceLock::new(),
            sizes: Mutex::default(),
        }
    }

    fn out(&self, ws: u32) -> Out {
        self.outs
            .lock()
            .unwrap()
            .entry(ws)
            .or_insert_with(|| broadcast::channel(16).0)
            .clone()
    }

    async fn running(&self, ws: u32) -> Option<Arc<Browser>> {
        self.running
            .lock()
            .await
            .get(&ws)
            .filter(|b| b.alive())
            .cloned()
    }

    /// Runs `call` for `caller` on workspace `ws`'s browser. An error is a
    /// refusal the mate reads.
    pub async fn call(
        &self,
        ws: u32,
        caller: &Caller,
        call: BrowserCall,
    ) -> Result<Answer, String> {
        let (b, opening) = match &call {
            BrowserCall::Open { .. } => {
                let guard = self.start(ws).await?;
                (guard.browser.clone(), Some(guard))
            }
            _ => match self.running(ws).await {
                Some(b) => (b, None),
                None if matches!(call, BrowserCall::Tabs) => return Ok(no_tabs().into()),
                None => return Err("no tab is open; open one with browser_open".into()),
            },
        };
        b.last_used.store(now_ms() as u64, Ordering::Relaxed);
        let closing = matches!(call, BrowserCall::Close { .. });
        let out = b.run(caller, call).await;
        let open_failed = opening.is_some() && out.is_err();
        drop(opening);
        if !((closing || open_failed) && b.is_empty() && self.stop(ws, &b).await) {
            b.changed().await;
        }
        out
    }

    /// The workspace's browser, started if it isn't running, with an
    /// [`OpeningGuard`] that keeps a concurrent `close` from stopping it
    /// before the new tab is registered.
    async fn start(&self, ws: u32) -> Result<OpeningGuard, String> {
        let mut running = self.running.lock().await;
        if let Some(b) = running.get(&ws).filter(|b| b.alive()) {
            return Ok(OpeningGuard::new(b.clone()));
        }
        let bin = find::chromium(&self.data_dir)?;
        let dir = self
            .data_dir
            .join("browser")
            .join("profiles")
            .join(format!("ws-{ws}"));
        let b = Browser::launch(&bin, &dir, self.out(ws)).await?;
        let _ = b.store.set(marks::Store {
            marks: self.marks_of(ws),
            tell: self.tell.get().cloned(),
        });
        b.view.lock().unwrap().size = self.sizes.lock().unwrap().get(&ws).copied();
        tracing::info!(ws, bin = %bin.display(), "browser started");
        let guard = OpeningGuard::new(b.clone());
        running.insert(ws, b.clone());
        reap_when_idle(self.running.clone(), ws, Arc::downgrade(&b));
        Ok(guard)
    }

    /// Stops every browser, for ttyld's shutdown: one left running outlives
    /// ttyld, since nothing else ever stops it.
    pub async fn stop_all(&self) {
        let all: Vec<_> = self.running.lock().await.drain().collect();
        for (ws, b) in all {
            let child = b.child.lock().unwrap().take();
            if let Some(mut c) = child {
                let _ = c.kill().await;
            }
            let _ = b.out.send(view::EMPTY.into());
            tracing::info!(ws, "browser stopped: ttyld is stopping");
        }
    }

    /// Stops `b` if it has no tabs left; true when it did.
    async fn stop(&self, ws: u32, b: &Arc<Browser>) -> bool {
        let mut running = self.running.lock().await;
        if !b.is_empty() || !running.get(&ws).is_some_and(|r| Arc::ptr_eq(r, b)) {
            return false;
        }
        running.remove(&ws);
        b.kill();
        let _ = b.out.send(view::EMPTY.into());
        tracing::info!(ws, "browser stopped: no tabs left");
        true
    }
}

/// Stops `ws`'s browser once no mate has used it for [`IDLE`].
fn reap_when_idle(running: Running, ws: u32, b: Weak<Browser>) {
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            let Some(browser) = b.upgrade() else { return };
            let idle = (now_ms() as u64).saturating_sub(browser.last_used.load(Ordering::Relaxed));
            let watched = browser.out.receiver_count() > 0;
            if (watched || idle < IDLE.as_millis() as u64) && browser.alive() {
                continue;
            }
            let mut r = running.lock().await;
            if r.get(&ws).is_some_and(|x| Arc::ptr_eq(x, &browser)) {
                r.remove(&ws);
            }
            browser.kill();
            let _ = browser.out.send(view::EMPTY.into());
            tracing::info!(ws, "browser stopped: idle");
            return;
        }
    });
}

fn no_tabs() -> String {
    "No tabs are open in this workspace's browser; browser_open opens one.".into()
}

struct Tab {
    /// `t1`, what mates call it.
    id: String,
    target: String,
    session: String,
    owner: String,
    owner_label: String,
    /// The latest snapshot's refs, ref to backend DOM node id.
    refs: HashMap<String, i64>,
    console: VecDeque<String>,
    /// Laid out at phone width (390x844) rather than [`VIEWPORT`].
    phone: bool,
}

#[derive(Default)]
struct Tabs {
    next: u32,
    list: Vec<Tab>,
    /// `browser_open` calls that have claimed this browser and not yet finished.
    opening: usize,
}

/// Keeps `Tabs::opening` incremented for the duration of an in-flight `open`.
struct OpeningGuard {
    browser: Arc<Browser>,
}

impl OpeningGuard {
    fn new(browser: Arc<Browser>) -> Self {
        browser.tabs.lock().unwrap().opening += 1;
        Self { browser }
    }
}

impl Drop for OpeningGuard {
    fn drop(&mut self) {
        if let Ok(mut tabs) = self.browser.tabs.lock() {
            tabs.opening = tabs.opening.saturating_sub(1);
        }
    }
}

struct Browser {
    child: Mutex<Option<tokio::process::Child>>,
    cdp: Cdp,
    tabs: Mutex<Tabs>,
    last_used: AtomicU64,
    out: Out,
    view: Mutex<view::Shown>,
    /// Held while the screencast starts or stops, so two changes can't
    /// interleave their CDP calls.
    casting: tokio::sync::Mutex<()>,
    store: std::sync::OnceLock<marks::Store>,
    /// Screencast frames Chromium sent, watched or not.
    #[cfg(test)]
    frames: AtomicU64,
}

impl Browser {
    /// Starts `bin` headless with its own profile in `dir`, listening on a
    /// free loopback port, and connects to it.
    async fn launch(bin: &Path, dir: &Path, out: Out) -> Result<Arc<Browser>, String> {
        std::fs::create_dir_all(dir)
            .map_err(|e| format!("could not make the browser's profile folder: {e}"))?;
        stop_leftover(dir).await;
        let port_file = dir.join("DevToolsActivePort");
        let _ = std::fs::remove_file(&port_file);
        let mut child = tokio::process::Command::new(bin)
            .args([
                "--headless",
                "--remote-debugging-address=127.0.0.1",
                "--remote-debugging-port=0",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-background-networking",
                "--disable-component-update",
                "--disable-sync",
                "--disable-extensions",
                "--mute-audio",
                "--password-store=basic",
                "--use-mock-keychain",
                &format!("--window-size={},{}", VIEWPORT.0, VIEWPORT.1),
            ])
            .arg(format!("--user-data-dir={}", dir.display()))
            .arg("about:blank")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| format!("could not start {}: {e}", bin.display()))?;

        let started = std::time::Instant::now();
        let url = loop {
            if let Some(url) = std::fs::read_to_string(&port_file)
                .ok()
                .and_then(|s| endpoint(&s))
            {
                break url;
            }
            if let Ok(Some(status)) = child.try_wait() {
                return Err(format!("{} exited as it started ({status})", bin.display()));
            }
            if started.elapsed() > START_TIMEOUT {
                let _ = child.start_kill();
                return Err(format!(
                    "{} didn't start listening within {}s",
                    bin.display(),
                    START_TIMEOUT.as_secs()
                ));
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        };
        let (etx, erx) = mpsc::unbounded_channel();
        let cdp = Cdp::connect(&url, etx).await?;
        let b = Arc::new(Browser {
            child: Mutex::new(Some(child)),
            cdp,
            tabs: Mutex::default(),
            last_used: AtomicU64::new(now_ms() as u64),
            out,
            view: Mutex::default(),
            casting: tokio::sync::Mutex::default(),
            store: std::sync::OnceLock::new(),
            #[cfg(test)]
            frames: AtomicU64::new(0),
        });
        listen(Arc::downgrade(&b), erx);
        b.cdp
            .call(
                None,
                "Target.setDiscoverTargets",
                json!({ "discover": true }),
            )
            .await?;
        Ok(b)
    }

    fn is_empty(&self) -> bool {
        let tabs = self.tabs.lock().unwrap();
        tabs.list.is_empty() && tabs.opening == 0
    }

    fn alive(&self) -> bool {
        self.child
            .lock()
            .unwrap()
            .as_mut()
            .is_some_and(|c| matches!(c.try_wait(), Ok(None)))
    }

    fn kill(&self) {
        if let Some(mut c) = self.child.lock().unwrap().take() {
            let _ = c.start_kill();
        }
    }

    async fn run(&self, caller: &Caller, call: BrowserCall) -> Result<Answer, String> {
        match call {
            BrowserCall::Tabs => self.list(caller).await.map(Into::into),
            BrowserCall::Open { url } => self.open(caller, &url).await.map(Into::into),
            BrowserCall::Navigate { tab, url } => {
                let (id, session) = self.mine(caller, tab.as_deref())?;
                self.navigate(&session, &url).await?;
                Ok(self.page_line(&id).await.into())
            }
            BrowserCall::Go { tab, to } => {
                let (id, session) = self.mine(caller, tab.as_deref())?;
                self.go(&session, to).await?;
                Ok(self.page_line(&id).await.into())
            }
            BrowserCall::Snapshot { tab } => {
                self.snapshot(caller, tab.as_deref()).await.map(Into::into)
            }
            BrowserCall::Act {
                tab,
                kind,
                target,
                text,
            } => self
                .act(
                    caller,
                    tab.as_deref(),
                    kind,
                    target.as_deref(),
                    text.as_deref(),
                )
                .await
                .map(Into::into),
            BrowserCall::Screenshot { tab, full_page } => {
                self.screenshot(caller, tab.as_deref(), full_page).await
            }
            BrowserCall::Console { tab } => {
                let (id, _) = self.mine(caller, tab.as_deref())?;
                let mut tabs = self.tabs.lock().unwrap();
                let t = tabs
                    .list
                    .iter_mut()
                    .find(|t| t.id == id)
                    .ok_or("that tab closed")?;
                let lines: Vec<String> = t.console.drain(..).collect();
                let text = if lines.is_empty() {
                    format!("{id}: no console messages since the last read.")
                } else {
                    format!(
                        "{id}: {} console message(s) since the last read:\n{}",
                        lines.len(),
                        lines.join("\n")
                    )
                };
                Ok(text.into())
            }
            BrowserCall::Evaluate { tab, expression } => {
                let (_, session) = self.mine(caller, tab.as_deref())?;
                self.evaluate(&session, &expression).await.map(Into::into)
            }
            BrowserCall::WaitFor {
                tab,
                text,
                timeout_ms,
            } => {
                let (id, session) = self.mine(caller, tab.as_deref())?;
                let limit = Duration::from_millis(timeout_ms.unwrap_or(10_000).min(30_000));
                let js = format!(
                    "!!document.body && document.body.innerText.includes({})",
                    serde_json::to_string(&text).unwrap_or_default()
                );
                let started = std::time::Instant::now();
                loop {
                    if self.eval(&session, &js).await?.get("value") == Some(&Value::Bool(true)) {
                        return Ok(format!("{id} shows {text:?}").into());
                    }
                    if started.elapsed() > limit {
                        return Err(format!(
                            "{id} didn't show {text:?} within {} ms",
                            limit.as_millis()
                        ));
                    }
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
            }
            BrowserCall::Marks { tab } => self
                .read_marks(caller, tab.as_deref())
                .await
                .map(Into::into),
            BrowserCall::Mark {
                tab,
                kind,
                target,
                points,
                text,
            } => self
                .leave_mark(
                    caller,
                    tab.as_deref(),
                    kind,
                    target.as_deref(),
                    points,
                    text,
                )
                .await
                .map(Into::into),
            BrowserCall::Reply { id, text, resolve } => self
                .answer(
                    marks::Who {
                        id: caller.id.clone(),
                        label: caller.label.clone(),
                    },
                    id,
                    &text,
                    resolve,
                )
                .await
                .map(Into::into),
            BrowserCall::Close { tab } => {
                let (id, _) = self.mine(caller, tab.as_deref())?;
                let target = {
                    let mut tabs = self.tabs.lock().unwrap();
                    let i = tabs
                        .list
                        .iter()
                        .position(|t| t.id == id)
                        .ok_or("that tab closed")?;
                    tabs.list.remove(i).target
                };
                self.cdp
                    .call(None, "Target.closeTarget", json!({ "targetId": target }))
                    .await?;
                Ok(format!("closed {id}").into())
            }
        }
    }

    /// The caller's tab `tab`, or its latest when `None`: its id and session.
    /// Someone else's tab is refused with its owner's name.
    fn mine(&self, caller: &Caller, tab: Option<&str>) -> Result<(String, String), String> {
        let tabs = self.tabs.lock().unwrap();
        let t = match tab {
            Some(id) => tabs
                .list
                .iter()
                .find(|t| t.id == id)
                .ok_or_else(|| format!("there is no tab {id}; browser_tabs lists them"))?,
            None => tabs
                .list
                .iter()
                .rev()
                .find(|t| t.owner == caller.id)
                .or_else(|| {
                    let shown = self.view.lock().unwrap().tab.clone();
                    tabs.list
                        .iter()
                        .find(|t| Some(&t.id) == shown.as_ref() && t.owner == PERSON)
                })
                .ok_or("you have no tab open; open one with browser_open")?,
        };
        if t.owner != caller.id && t.owner != PERSON {
            return Err(format!(
                "{} is {}'s tab; open your own with browser_open, or ask {} with consult",
                t.id, t.owner_label, t.owner_label
            ));
        }
        Ok((t.id.clone(), t.session.clone()))
    }

    async fn list(&self, caller: &Caller) -> Result<String, String> {
        let tabs: Vec<(String, String, String, bool)> = {
            let tabs = self.tabs.lock().unwrap();
            tabs.list
                .iter()
                .map(|t| {
                    (
                        t.id.clone(),
                        t.target.clone(),
                        t.owner_label.clone(),
                        t.owner == caller.id,
                    )
                })
                .collect()
        };
        if tabs.is_empty() {
            return Ok(no_tabs());
        }
        let mut lines = vec![format!(
            "{} tab(s) in this workspace's browser:",
            tabs.len()
        )];
        for (id, target, owner, yours) in tabs {
            let (title, url) = self.page(&target).await;
            let whose = if yours { "yours".to_owned() } else { owner };
            let watched = self.out.receiver_count() > 0;
            let whose = if watched && self.view.lock().unwrap().tab.as_deref() == Some(id.as_str())
            {
                format!("{whose}, on the person's panel")
            } else {
                whose
            };
            lines.push(format!("- {id} ({whose}): {title:?} {url}"));
        }
        Ok(lines.join("\n"))
    }

    async fn open(&self, caller: &Caller, url: &str) -> Result<String, String> {
        check_url(url)?;
        let created = self
            .cdp
            .call(None, "Target.createTarget", json!({ "url": "about:blank" }))
            .await?;
        let target = str_of(&created, "targetId")?;
        let attached = self
            .cdp
            .call(
                None,
                "Target.attachToTarget",
                json!({ "targetId": target, "flatten": true }),
            )
            .await?;
        let session = str_of(&attached, "sessionId")?;
        for method in [
            "Page.enable",
            "Runtime.enable",
            "Log.enable",
            "DOM.enable",
            "Accessibility.enable",
        ] {
            self.cdp.call(Some(&session), method, json!({})).await?;
        }
        self.cdp
            .call(
                Some(&session),
                "Emulation.setDeviceMetricsOverride",
                json!({ "width": VIEWPORT.0, "height": VIEWPORT.1, "deviceScaleFactor": 1, "mobile": false }),
            )
            .await?;
        let id = {
            let mut tabs = self.tabs.lock().unwrap();
            tabs.next += 1;
            let id = format!("t{}", tabs.next);
            tabs.list.push(Tab {
                id: id.clone(),
                target,
                session: session.clone(),
                owner: caller.id.clone(),
                owner_label: caller.label.clone(),
                refs: HashMap::new(),
                console: VecDeque::new(),
                phone: false,
            });
            id
        };
        self.view.lock().unwrap().tab = Some(id.clone());
        if url != "about:blank" {
            self.navigate(&session, url).await?;
        }
        Ok(format!("opened {}", self.page_line(&id).await))
    }

    async fn go(&self, session: &str, to: BrowserGo) -> Result<(), String> {
        match to {
            BrowserGo::Reload => {
                self.cdp
                    .call(Some(session), "Page.reload", json!({}))
                    .await?;
            }
            BrowserGo::Back | BrowserGo::Forward => {
                let js = if to == BrowserGo::Back {
                    "history.back()"
                } else {
                    "history.forward()"
                };
                self.eval(session, js).await?;
            }
        }
        self.settle(session).await;
        Ok(())
    }

    async fn navigate(&self, session: &str, url: &str) -> Result<(), String> {
        check_url(url)?;
        let nav = self
            .cdp
            .call(Some(session), "Page.navigate", json!({ "url": url }))
            .await?;
        if let Some(err) = nav
            .get("errorText")
            .and_then(Value::as_str)
            .filter(|e| !e.is_empty())
        {
            return Err(format!("{url} didn't load: {err}"));
        }
        self.settle(session).await;
        Ok(())
    }

    /// Waits, up to [`LOAD_TIMEOUT`], for the page to finish loading.
    async fn settle(&self, session: &str) {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let started = std::time::Instant::now();
        while started.elapsed() < LOAD_TIMEOUT {
            match self.eval(session, "document.readyState").await {
                Ok(v) if v.get("value").and_then(Value::as_str) == Some("complete") => return,
                Ok(_) => {}
                // A navigation mid-call swaps the context out; ask again.
                Err(_) => {}
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    /// `t1: "Title" https://…`.
    async fn page_line(&self, id: &str) -> String {
        let target = {
            let tabs = self.tabs.lock().unwrap();
            tabs.list
                .iter()
                .find(|t| t.id == id)
                .map(|t| t.target.clone())
        };
        match target {
            Some(target) => {
                let (title, url) = self.page(&target).await;
                format!("{id}: {title:?} {url}")
            }
            None => format!("{id} closed"),
        }
    }

    async fn page(&self, target: &str) -> (String, String) {
        let info = self
            .cdp
            .call(None, "Target.getTargetInfo", json!({ "targetId": target }))
            .await
            .unwrap_or_default();
        let get = |k: &str| {
            info.get("targetInfo")
                .and_then(|i| i.get(k))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned()
        };
        (get("title"), get("url"))
    }

    async fn snapshot(&self, caller: &Caller, tab: Option<&str>) -> Result<String, String> {
        let (id, session) = self.mine(caller, tab)?;
        let tree = self
            .cdp
            .call(Some(&session), "Accessibility.getFullAXTree", json!({}))
            .await?;
        let nodes = tree
            .get("nodes")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let snap = snapshot::render(&nodes);
        if let Some(t) = self
            .tabs
            .lock()
            .unwrap()
            .list
            .iter_mut()
            .find(|t| t.id == id)
        {
            t.refs = snap.refs;
        }
        Ok(format!("{}\n{}", self.page_line(&id).await, snap.text))
    }

    async fn act(
        &self,
        caller: &Caller,
        tab: Option<&str>,
        kind: BrowserAct,
        target: Option<&str>,
        text: Option<&str>,
    ) -> Result<String, String> {
        let (id, session) = self.mine(caller, tab)?;
        let node = match target {
            Some(r) => {
                let tabs = self.tabs.lock().unwrap();
                let t = tabs
                    .list
                    .iter()
                    .find(|t| t.id == id)
                    .ok_or("that tab closed")?;
                Some(*t.refs.get(r).ok_or_else(|| {
                    format!(
                        "{id} has no ref {r}, or the page changed since the snapshot; take a new snapshot and use a ref from it"
                    )
                })?)
            }
            None => None,
        };
        let need_node =
            || node.ok_or_else(|| format!("{kind:?} needs a ref from a snapshot").to_lowercase());
        let need_text = || text.ok_or_else(|| format!("{kind:?} needs text").to_lowercase());
        let gone = |e: String| {
            format!(
                "{} is no longer on the page ({e}); take a new snapshot",
                target.unwrap_or("that element")
            )
        };
        let s = Some(session.as_str());
        let did = match kind {
            BrowserAct::Click | BrowserAct::Hover => {
                let (x, y) = self.center(&session, need_node()?).await.map_err(gone)?;
                let mouse = |kind: &str, clicks: u32| json!({ "type": kind, "x": x, "y": y, "button": "left", "clickCount": clicks });
                self.cdp
                    .call(s, "Input.dispatchMouseEvent", mouse("mouseMoved", 0))
                    .await?;
                if kind == BrowserAct::Click {
                    self.cdp
                        .call(s, "Input.dispatchMouseEvent", mouse("mousePressed", 1))
                        .await?;
                    self.cdp
                        .call(s, "Input.dispatchMouseEvent", mouse("mouseReleased", 1))
                        .await?;
                    "clicked"
                } else {
                    "hovered"
                }
            }
            BrowserAct::Type => {
                let obj = self.object(&session, need_node()?).await.map_err(gone)?;
                self.call_on(
                    &session,
                    &obj,
                    "function(){this.focus(); if (this.select) this.select(); else document.execCommand('selectAll')}",
                    json!([]),
                )
                .await?;
                self.cdp
                    .call(s, "Input.insertText", json!({ "text": need_text()? }))
                    .await?;
                "typed into"
            }
            BrowserAct::Press => {
                if let Some(n) = node {
                    let obj = self.object(&session, n).await.map_err(gone)?;
                    self.call_on(&session, &obj, "function(){this.focus()}", json!([]))
                        .await?;
                }
                for event in key_events(need_text()?)? {
                    self.cdp.call(s, "Input.dispatchKeyEvent", event).await?;
                }
                "pressed a key on"
            }
            BrowserAct::Select => {
                let obj = self.object(&session, need_node()?).await.map_err(gone)?;
                self.call_on(
                    &session,
                    &obj,
                    "function(v){const o=[...(this.options||[])].find(o=>o.value===v||o.label===v||o.text.trim()===v); \
                     if(!o) throw new Error('no option '+JSON.stringify(v)); this.value=o.value; \
                     this.dispatchEvent(new Event('input',{bubbles:true})); this.dispatchEvent(new Event('change',{bubbles:true}))}",
                    json!([{ "value": need_text()? }]),
                )
                .await?;
                "selected in"
            }
            BrowserAct::Scroll => {
                match node {
                    Some(n) => {
                        self.cdp
                            .call(
                                s,
                                "DOM.scrollIntoViewIfNeeded",
                                json!({ "backendNodeId": n }),
                            )
                            .await
                            .map_err(gone)?;
                    }
                    None => {
                        let sign = if text == Some("up") { "-" } else { "" };
                        self.eval(
                            &session,
                            &format!("window.scrollBy(0, {sign}innerHeight * 0.8)"),
                        )
                        .await?;
                    }
                }
                "scrolled"
            }
        };
        self.settle(&session).await;
        if let Some(n) = node {
            self.picked_by(caller, &session, n).await;
        }
        let what = target.unwrap_or("the page");
        Ok(format!("{did} {what}; now {}", self.page_line(&id).await))
    }

    async fn center(&self, session: &str, node: i64) -> Result<(f64, f64), String> {
        let s = Some(session);
        self.cdp
            .call(
                s,
                "DOM.scrollIntoViewIfNeeded",
                json!({ "backendNodeId": node }),
            )
            .await?;
        let model = self
            .cdp
            .call(s, "DOM.getBoxModel", json!({ "backendNodeId": node }))
            .await?;
        let q: Vec<f64> = model
            .pointer("/model/content")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_f64).collect())
            .unwrap_or_default();
        if q.len() < 8 {
            return Err("it has no box".into());
        }
        Ok((
            (q[0] + q[2] + q[4] + q[6]) / 4.0,
            (q[1] + q[3] + q[5] + q[7]) / 4.0,
        ))
    }

    async fn object(&self, session: &str, node: i64) -> Result<String, String> {
        let r = self
            .cdp
            .call(
                Some(session),
                "DOM.resolveNode",
                json!({ "backendNodeId": node }),
            )
            .await?;
        r.pointer("/object/objectId")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .ok_or_else(|| "it can't be reached".into())
    }

    async fn call_on(
        &self,
        session: &str,
        obj: &str,
        f: &str,
        args: Value,
    ) -> Result<Value, String> {
        let r = self
            .cdp
            .call(
                Some(session),
                "Runtime.callFunctionOn",
                json!({ "objectId": obj, "functionDeclaration": f, "arguments": args, "returnByValue": true, "userGesture": true }),
            )
            .await?;
        match r.get("exceptionDetails") {
            Some(e) => Err(thrown(e)),
            None => Ok(r.get("result").cloned().unwrap_or_default()),
        }
    }

    /// Evaluates `js` in the page: its result object, or what it threw.
    async fn eval(&self, session: &str, js: &str) -> Result<Value, String> {
        let r = self
            .cdp
            .call(
                Some(session),
                "Runtime.evaluate",
                json!({ "expression": js, "returnByValue": true, "awaitPromise": true, "userGesture": true }),
            )
            .await?;
        match r.get("exceptionDetails") {
            Some(e) => Err(thrown(e)),
            None => Ok(r.get("result").cloned().unwrap_or_default()),
        }
    }

    /// `evaluate` for a mate: the value as JSON, or what it threw.
    async fn evaluate(&self, session: &str, js: &str) -> Result<String, String> {
        let text = match self.eval(session, js).await {
            Ok(v) => match v.get("value") {
                Some(value) => serde_json::to_string_pretty(value).unwrap_or_default(),
                None => v
                    .get("description")
                    .and_then(Value::as_str)
                    .or_else(|| v.get("type").and_then(Value::as_str))
                    .unwrap_or("undefined")
                    .to_owned(),
            },
            Err(e) => format!("threw: {e}"),
        };
        Ok(clip(text, MAX_EVAL_CHARS))
    }

    async fn screenshot(
        &self,
        caller: &Caller,
        tab: Option<&str>,
        full: bool,
    ) -> Result<Answer, String> {
        let (id, session) = self.mine(caller, tab)?;
        let mut params = json!({ "format": "png" });
        if full {
            let m = self
                .cdp
                .call(Some(&session), "Page.getLayoutMetrics", json!({}))
                .await?;
            let w = m
                .pointer("/cssContentSize/width")
                .and_then(Value::as_f64)
                .unwrap_or(VIEWPORT.0 as f64);
            let h = m
                .pointer("/cssContentSize/height")
                .and_then(Value::as_f64)
                .unwrap_or(VIEWPORT.1 as f64);
            params["captureBeyondViewport"] = true.into();
            params["clip"] =
                json!({ "x": 0, "y": 0, "width": w, "height": h.min(MAX_SHOT_HEIGHT), "scale": 1 });
        }
        let shot = self
            .cdp
            .call(Some(&session), "Page.captureScreenshot", params)
            .await?;
        Ok(Answer {
            text: self.page_line(&id).await,
            png_b64: Some(str_of(&shot, "data")?),
        })
    }
}

/// Files what tabs say unasked: console lines, and tabs that went away.
fn listen(b: Weak<Browser>, mut events: mpsc::UnboundedReceiver<Event>) {
    tokio::spawn(async move {
        while let Some(e) = events.recv().await {
            let Some(b) = b.upgrade() else { return };
            if view::on_event(&b, &e) {
                continue;
            }
            let mut tabs = b.tabs.lock().unwrap();
            if e.method == "Target.detachedFromTarget" {
                let gone = e.params.get("sessionId").and_then(Value::as_str);
                tabs.list.retain(|t| Some(t.session.as_str()) != gone);
                drop(tabs);
                b.spawn_changed();
                continue;
            }
            // A new document makes the last snapshot's refs point at nothing.
            if e.method == "Page.frameNavigated" && e.params.pointer("/frame/parentId").is_none() {
                if let Some(t) = tabs
                    .list
                    .iter_mut()
                    .find(|t| Some(&t.session) == e.session.as_ref())
                {
                    t.refs.clear();
                }
                drop(tabs);
                b.spawn_changed();
                continue;
            }
            let Some(line) = console_line(&e) else {
                continue;
            };
            if let Some(t) = tabs
                .list
                .iter_mut()
                .find(|t| Some(&t.session) == e.session.as_ref())
            {
                if t.console.len() == CONSOLE_KEEP {
                    t.console.pop_front();
                }
                t.console.push_back(line);
            }
        }
        // Chromium went away. Unless ttyld stopped it (and told the viewers),
        // it crashed: the panel shows no page now, not at the reaper's next round.
        if let Some(b) = b.upgrade().filter(|b| b.child.lock().unwrap().is_some()) {
            let _ = b.out.send(view::EMPTY.into());
        }
    });
}

/// A console call, an uncaught error, or a browser log entry as one line.
fn console_line(e: &Event) -> Option<String> {
    let p = &e.params;
    match e.method.as_str() {
        "Runtime.consoleAPICalled" => {
            let level = p.get("type").and_then(Value::as_str).unwrap_or("log");
            let args: Vec<String> = p
                .get("args")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .map(|a| match a.get("value") {
                    Some(Value::String(s)) => s.clone(),
                    Some(v) => v.to_string(),
                    None => a
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or("?")
                        .to_owned(),
                })
                .collect();
            Some(clip(format!("{level}: {}", args.join(" ")), 2000))
        }
        "Runtime.exceptionThrown" => Some(clip(
            format!(
                "uncaught: {}",
                thrown(p.get("exceptionDetails").unwrap_or(&Value::Null))
            ),
            2000,
        )),
        "Log.entryAdded" => {
            let entry = p.get("entry")?;
            let level = entry.get("level").and_then(Value::as_str).unwrap_or("info");
            if level != "error" && level != "warning" {
                return None;
            }
            let text = entry.get("text").and_then(Value::as_str).unwrap_or("");
            let url = entry.get("url").and_then(Value::as_str).unwrap_or("");
            Some(clip(
                format!("{level}: {text} {url}").trim_end().to_owned(),
                2000,
            ))
        }
        _ => None,
    }
}

/// What `exceptionDetails` says was thrown.
fn thrown(e: &Value) -> String {
    e.pointer("/exception/description")
        .and_then(Value::as_str)
        .or_else(|| e.get("text").and_then(Value::as_str))
        .unwrap_or("an error")
        .to_owned()
}

fn str_of(v: &Value, key: &str) -> Result<String, String> {
    v.get(key)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| format!("the browser's answer had no {key}"))
}

fn clip(s: String, max: usize) -> String {
    if s.chars().count() <= max {
        return s;
    }
    format!(
        "{}… ({} more characters)",
        s.chars().take(max).collect::<String>(),
        s.chars().count() - max
    )
}

/// The pages a mate may open: the web, local files and blank or data pages.
fn check_url(url: &str) -> Result<(), String> {
    let scheme = url.split(':').next().unwrap_or("").to_ascii_lowercase();
    if url.contains(':')
        && matches!(
            scheme.as_str(),
            "http" | "https" | "file" | "about" | "data"
        )
    {
        Ok(())
    } else {
        Err(format!(
            "open an http(s), file, about or data URL, not {url:?}"
        ))
    }
}

/// A named key: its `key`, its Windows key code, and the text it types.
fn named_key(key: &str) -> Option<(&'static str, i64, &'static str)> {
    Some(match key {
        "Enter" => ("Enter", 13, "\r"),
        "Tab" => ("Tab", 9, ""),
        "Escape" => ("Escape", 27, ""),
        "Backspace" => ("Backspace", 8, ""),
        "Delete" => ("Delete", 46, ""),
        "Space" | " " => (" ", 32, " "),
        "ArrowUp" => ("ArrowUp", 38, ""),
        "ArrowDown" => ("ArrowDown", 40, ""),
        "ArrowLeft" => ("ArrowLeft", 37, ""),
        "ArrowRight" => ("ArrowRight", 39, ""),
        "Home" => ("Home", 36, ""),
        "End" => ("End", 35, ""),
        "PageUp" => ("PageUp", 33, ""),
        "PageDown" => ("PageDown", 34, ""),
        _ => return None,
    })
}

/// The key events that press `key`: a named key or one character.
fn key_events(key: &str) -> Result<Vec<Value>, String> {
    let named = named_key(key);
    let (k, code, text) = match named {
        Some(n) => (n.0.to_owned(), n.1, n.2.to_owned()),
        None if key.chars().count() == 1 => {
            let c = key.chars().next().unwrap();
            (
                key.to_owned(),
                c.to_ascii_uppercase() as i64,
                key.to_owned(),
            )
        }
        None => {
            return Err(format!(
            "press takes a key like Enter, Tab, Escape or ArrowDown, or one character, not {key:?}"
        ))
        }
    };
    let down = if text.is_empty() {
        "rawKeyDown"
    } else {
        "keyDown"
    };
    let mut d = json!({ "type": down, "key": k, "windowsVirtualKeyCode": code });
    if !text.is_empty() {
        d["text"] = text.into();
    }
    Ok(vec![
        d,
        json!({ "type": "keyUp", "key": k, "windowsVirtualKeyCode": code }),
    ])
}

/// Stops a browser an earlier ttyld left running on the profile in `dir`
/// (it crashed, or was killed): Chromium hands a second launch on the same
/// profile to the first and exits. Its `SingletonLock` names it, `host-pid`.
async fn stop_leftover(dir: &Path) {
    let Some(pid) = std::fs::read_link(dir.join("SingletonLock"))
        .ok()
        .and_then(|l| l.to_str()?.rsplit('-').next()?.parse::<u32>().ok())
    else {
        return;
    };
    // Only if it is still that browser: the pid may since be someone else's.
    let running = tokio::process::Command::new("/bin/ps")
        .args(["-o", "command=", "-p", &pid.to_string()])
        .output()
        .await
        .is_ok_and(|o| matches_profile_dir(&String::from_utf8_lossy(&o.stdout), dir));
    if !running {
        return;
    }
    let killed = tokio::process::Command::new("/bin/kill")
        .arg(pid.to_string())
        .stderr(std::process::Stdio::null())
        .status()
        .await
        .is_ok_and(|s| s.success());
    if killed {
        tracing::info!(pid, "stopped a browser left on the profile");
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

/// Whether a `ps` command line is using `dir` as its `--user-data-dir` (not a
/// prefix like `ws-1` matching `ws-10`).
fn matches_profile_dir(cmd: &str, dir: &Path) -> bool {
    let flag = format!("--user-data-dir={}", dir.display());
    cmd.match_indices(&flag).any(|(i, _)| {
        let before_ok = cmd[..i].chars().next_back().is_none_or(char::is_whitespace);
        let after_ok = cmd[i + flag.len()..]
            .chars()
            .next()
            .is_none_or(char::is_whitespace);
        before_ok && after_ok
    })
}

/// The DevTools endpoint in a `DevToolsActivePort` file: the port, then the path.
fn endpoint(file: &str) -> Option<String> {
    let mut lines = file.lines();
    let port: u16 = lines.next()?.trim().parse().ok()?;
    let path = lines.next()?.trim();
    path.starts_with("/devtools/")
        .then(|| format!("ws://127.0.0.1:{port}{path}"))
}

#[cfg(test)]
mod tests;
