//! Quick calls (docs/PROJECTS-PHASE-4.md, 4.2): one question to a mate's
//! agent, answered as text without its worker, its conversation or the
//! agent's own session history. The router (4.4) and consult (4.8) ask
//! through here.
//!
//! A call runs the SDK worker once in ask mode (`TTYL_ASK=1`,
//! channel/src/ask.ts) with the mate's profile and model, in
//! `<data>/quick/`. It gets nothing of the mate's session: no add-dirs, no
//! memory folders, no MCP config and so no ttyl tools, and no env file, so
//! it never reaches the hub. The question goes in on stdin and the worker
//! prints `{"text": …}`.
//!
//! The runner under it takes a profile, not a mate: the import's ACP
//! helper (`TTYL_SESSIONS=1`, core/scan/acp.rs) and its call for a team
//! (core/team.rs) run through it on the default profile. At most [`SLOTS`]
//! runs of either kind go at once; the
//! rest wait for a slot. A run that misses its deadline is killed with
//! every process it started.
//!
//! A call that asks for it ([`Ask::warm`], the router's) leaves a warm
//! worker for the next one (issue #494): started on the call's terms (its
//! worker, folder, environment, model and rules) with `TTYL_ASK_WARM`, its
//! agent comes up and waits for the question. The next call on the same
//! terms takes it and skips the start; any other starts its own. One is kept
//! per agent kind, as the spare worker for mates is (engine.rs): only while
//! mates are kept loaded, `TTYL_SPARE` isn't 0 and the machine can spare
//! it, and for [`WARM_IDLE`] at most.

use std::collections::HashMap;
use std::process::Stdio;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Context as _};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;

use super::{open_live, sessions, workspaces, Core, CoreError, Result};

/// Runs of the worker outside any mate that go at once.
pub const SLOTS: usize = 2;

/// What a run of the worker outside any mate does.
#[derive(Debug, Clone, Copy)]
pub(crate) enum Mode {
    /// Answers one question (channel/src/ask.ts).
    Ask,
    /// Lists an ACP agent's sessions, or loads one (channel/src/sessions.ts).
    Sessions,
}

impl Mode {
    /// The variable that puts the worker in this mode.
    fn var(self) -> &'static str {
        match self {
            Mode::Ask => "TTYL_ASK",
            Mode::Sessions => "TTYL_SESSIONS",
        }
    }

    /// The folder in ttyld's data folder it runs in.
    fn folder(self) -> &'static str {
        match self {
            Mode::Ask => "quick",
            Mode::Sessions => "scan",
        }
    }

    /// How its last line on stderr starts when it fails.
    fn failed(self) -> &'static str {
        match self {
            Mode::Ask => "ttyl-sdk ask: ",
            Mode::Sessions => "ttyl-sdk sessions: ",
        }
    }
}

/// One question for a mate's agent.
#[derive(Debug, Clone)]
pub struct Ask {
    pub prompt: String,
    /// Who the agent is and how it answers.
    pub system: String,
    /// The model in a mate's terms (`haiku`, `codex/gpt-5.5`); the mate's
    /// own when `None`.
    pub model: Option<String>,
    /// The answer comes within this, a wait for a slot included, or the
    /// call fails.
    pub deadline: Duration,
    /// Leave a warm worker for the next call on these terms: for a caller
    /// whose model and rules repeat, the router.
    pub warm: bool,
}

/// What the worker reads on stdin.
#[derive(Serialize)]
struct Question<'a> {
    prompt: &'a str,
    system: &'a str,
    model: Option<&'a str>,
}

#[derive(Deserialize)]
struct Answer {
    #[serde(default)]
    text: String,
    model_access_denied: Option<bool>,
}

/// A line a streamed call prints before its answer (channel/src/ask.ts).
#[derive(Debug, Deserialize, PartialEq)]
pub(super) struct Written {
    /// The agent began its message again: what came before isn't part of it.
    #[serde(default)]
    pub reset: bool,
    #[serde(default)]
    pub append: String,
}

/// A call that missed its deadline: the error inside its
/// [`CoreError::Internal`], so a caller can tell it from a failure.
#[derive(Debug)]
pub struct Timeout(pub Duration);

impl std::fmt::Display for Timeout {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "no answer in {:.1} s", self.0.as_secs_f64())
    }
}

impl std::error::Error for Timeout {}

impl CoreError {
    /// Whether it is a quick call's missed deadline.
    pub fn is_timeout(&self) -> bool {
        matches!(self, CoreError::Internal(e) if e.is::<Timeout>())
    }
}

impl Core {
    /// Asks mate `mate_id`'s agent one question and returns its answer. A
    /// sleeping mate stays asleep. Each call is audited as `quick_call`
    /// with its agent, model, time and bytes in and out.
    pub async fn quick_call(&self, mate_id: &str, ask: Ask) -> Result<String> {
        let (profile, model, n) = {
            let inner = self.lock();
            let rec = &open_live(&inner, mate_id)?.rec;
            let model = ask.model.clone().or_else(|| rec.model.clone());
            (
                rec.profile.clone(),
                model,
                sessions::runs_in(&inner.db, rec),
            )
        };
        self.ask_on(&profile, model, n, Some(mate_id), ask, None)
            .await
    }

    /// Asks one question with no mate: on `profile`'s login, in project
    /// `n`, on `ask.model` (the import's team call, 5.7). Audited as
    /// `quick_call` with no mate.
    pub(super) async fn quick_ask(&self, profile: &str, n: u32, ask: Ask) -> Result<String> {
        let model = ask.model.clone();
        let agent = crate::agents::agent_of(model.as_deref());
        if !agent.router {
            return Err(CoreError::BadRequest(format!(
                "{} can't run the router; use it for mates instead",
                agent.label
            )));
        }
        self.ask_on(profile, model, n, None, ask, None).await
    }

    /// Asks for something long, on any agent, and passes each line the
    /// worker prints to `live` as it comes ([`Written`], then the answer).
    /// It takes no slot: the caller says how many go at once
    /// (core/prototypes.rs).
    pub(super) async fn quick_write(
        &self,
        profile: &str,
        n: u32,
        ask: Ask,
        live: mpsc::UnboundedSender<String>,
    ) -> Result<String> {
        let model = ask.model.clone();
        self.ask_on(profile, model, n, None, ask, Some(live)).await
    }

    async fn ask_on(
        &self,
        profile: &str,
        model: Option<String>,
        n: u32,
        mate_id: Option<&str>,
        ask: Ask,
        live: Option<mpsc::UnboundedSender<String>>,
    ) -> Result<String> {
        if let Some(reason) = self.model_access(profile, model.as_deref()) {
            return Err(CoreError::ModelAccess(reason));
        }
        let mut cmd = self.worker(Mode::Ask, profile, Some(n))?;
        if live.is_some() {
            cmd.env("TTYL_ASK_STREAM", "1");
        }
        let input = serde_json::to_vec(&Question {
            prompt: &ask.prompt,
            system: &ask.system,
            model: model.as_deref(),
        })
        .map_err(anyhow::Error::from)?;
        let agent = crate::agents::agent_of(model.as_deref()).id;
        let mut warm = false;
        let began = Instant::now();
        let result = tokio::time::timeout(ask.deadline, async {
            let _slot = match live {
                Some(_) => None,
                None => Some(
                    self.quick_slots
                        .acquire()
                        .await
                        .map_err(anyhow::Error::from)?,
                ),
            };
            if let Some(reason) = self.model_access(profile, model.as_deref()) {
                return Err(CoreError::ModelAccess(reason));
            }
            let generation = self.agents.generation(agent);
            let parked = self.warm.take(
                agent,
                terms(&cmd, model.as_deref(), &ask.system, generation),
            );
            warm = parked.is_some();
            let start = parked.map_or(Start::Cold(cmd), Start::Warm);
            let (line, bytes) = self.run_once(Mode::Ask, start, &input, live).await?;
            let answer: Answer =
                serde_json::from_str(&line).context("the worker's answer isn't JSON")?;
            if answer.model_access_denied == Some(true) {
                if let Some(id) = model.as_deref() {
                    self.agents.deny_model(generation, id);
                    if let Some(reason) = self.model_access(profile, Some(id)) {
                        return Err(CoreError::ModelAccess(reason));
                    }
                }
                return Err(CoreError::Conflict(
                    "The provider rejected the requested model.".into(),
                ));
            }
            Ok((answer.text, bytes))
        })
        .await
        .unwrap_or_else(|_| Err(CoreError::Internal(Timeout(ask.deadline).into())));
        let detail = serde_json::json!({
            "agent": agent,
            "model": model,
            "ms": began.elapsed().as_millis() as u64,
            "bytes_in": input.len(),
            "bytes_out": result.as_ref().map_or(0, |(_, n)| *n),
            "warm": warm,
            "error": result.as_ref().err().map(|e| format!("{e:#}")),
        });
        Self::audit(&self.lock(), "quick_call", mate_id, &detail.to_string());
        if ask.warm {
            self.warm_later(profile, n, model, ask.system);
        }
        result.map(|(text, _)| text)
    }

    /// After a warm call: in [`WARM_DELAY`], a worker for the next call on
    /// the same terms, unless one waits already or the machine or the
    /// owner's settings don't allow it.
    fn warm_later(&self, profile: &str, n: u32, model: Option<String>, system: String) {
        let me = self.me.get().and_then(std::sync::Weak::upgrade);
        let (Some(me), Ok(rt)) = (me, tokio::runtime::Handle::try_current()) else {
            return;
        };
        let profile = profile.to_owned();
        rt.spawn(async move {
            tokio::time::sleep(me.warm.delay()).await;
            if !me.warm_wanted() {
                return;
            }
            let allow = me.warm.allow();
            if !tokio::task::spawn_blocking(allow).await.unwrap_or(false) {
                tracing::info!("no warm quick-call worker: the machine can't spare it now");
                return;
            }
            let started = (|| {
                let mut cmd = me.worker(Mode::Ask, &profile, Some(n))?;
                let agent = crate::agents::agent_of(model.as_deref()).id;
                if me.model_access(&profile, model.as_deref()).is_some() {
                    return Ok(None);
                }
                let terms = terms(&cmd, model.as_deref(), &system, me.agents.generation(agent));
                if me.warm.has(agent, terms) {
                    return Ok(None);
                }
                let spec = serde_json::json!({ "system": system, "model": model });
                cmd.env("TTYL_ASK_WARM", spec.to_string());
                let run = Running::spawn(cmd, None)?;
                Ok::<_, anyhow::Error>(Some((agent, terms, run)))
            })();
            match started {
                Ok(Some((agent, terms, run))) => {
                    tracing::info!("warm {agent} quick-call worker up (pid {:?})", run.pid());
                    me.warm.park(agent, terms, run);
                }
                Ok(None) => {}
                Err(e) => tracing::warn!("couldn't start a warm quick-call worker: {e:#}"),
            }
        });
    }

    /// Whether warm workers may be kept: as the spare worker for mates,
    /// not when the owner keeps no mate loaded or turned the spare off.
    fn warm_wanted(&self) -> bool {
        self.spare_wanted() && crate::engine::SparePool::enabled()
    }

    /// From the watchdog: stops the warm workers no call took for
    /// [`WARM_IDLE`], those that died, and every one when they aren't
    /// wanted or, asked every [`WARM_CHECK_EVERY`], the machine can't spare
    /// them.
    pub(super) fn tend_warm(&self) {
        if !self.warm.tend(self.warm_wanted()) {
            return;
        }
        let Some(me) = self.me.get().and_then(std::sync::Weak::upgrade) else {
            return;
        };
        std::thread::spawn(move || {
            if !(me.warm.allow())() {
                tracing::info!(
                    "dropping the warm quick-call workers: the machine can't spare them now"
                );
                me.warm.dismiss_all();
            }
        });
    }

    /// The worker for one run in `mode` with no mate: in its folder, with
    /// `profile`'s settings and login, and project `workspace`'s variables
    /// (an agent's own key can live there).
    pub(crate) fn worker(
        &self,
        mode: Mode,
        profile: &str,
        workspace: Option<u32>,
    ) -> Result<std::process::Command> {
        let mut cmd = self.engine.quick_command().ok_or_else(|| {
            CoreError::Conflict("quick calls need the SDK worker, and this ttyld runs none".into())
        })?;
        let dir = self.cfg.data_dir.join(mode.folder());
        std::fs::create_dir_all(&dir)?;
        cmd.current_dir(&dir)
            .envs(
                workspace
                    .map(|n| workspaces::load_env(&self.cfg.data_dir, n))
                    .unwrap_or_default(),
            )
            .env(mode.var(), "1")
            .env("TTYL_PROFILE_DIR", self.cfg.profiles_dir.join(profile))
            .env("TTYL_SDK_HOME", dir.join("home"));
        let dir = self.cfg.profiles_dir.join(profile);
        if super::profiles::profile_mode(&dir) == ttyl_api::api::ProfileMode::ApiKey {
            if let Some(key) = self.stored_key(profile) {
                cmd.env(super::profiles::KEY_VAR, key);
            }
        }
        Ok(cmd)
    }

    /// Runs `cmd` once, in a slot, with `input` on stdin: the last line it
    /// printed, and how much it printed. `deadline` counts the wait for a
    /// slot; past it, the run is killed with everything it started and the
    /// error is a [`Timeout`].
    pub(crate) async fn run_worker(
        &self,
        mode: Mode,
        cmd: std::process::Command,
        input: &[u8],
        deadline: Duration,
    ) -> Result<(String, usize)> {
        self.run_on(mode, Start::Cold(cmd), input, deadline).await
    }

    /// [`Core::run_worker`] on a worker started for it or ahead.
    async fn run_on(
        &self,
        mode: Mode,
        start: Start,
        input: &[u8],
        deadline: Duration,
    ) -> Result<(String, usize)> {
        tokio::time::timeout(deadline, async {
            let _slot = self.quick_slots.acquire().await?;
            self.run_once(mode, start, input, None).await
        })
        .await
        .unwrap_or_else(|_| Err(Timeout(deadline).into()))
        .map_err(CoreError::Internal)
    }

    async fn run_once(
        &self,
        mode: Mode,
        start: Start,
        input: &[u8],
        live: Option<mpsc::UnboundedSender<String>>,
    ) -> anyhow::Result<(String, usize)> {
        let run = match start {
            Start::Cold(cmd) => Running::spawn(cmd, live)?,
            Start::Warm(run) => run,
        };
        run.finish(mode, input).await
    }
}

/// How a call gets its worker.
enum Start {
    /// Started for it.
    Cold(std::process::Command),
    /// Taken from those started ahead.
    Warm(Running),
}

/// A worker started outside any mate, in its own process group, its output
/// read as it comes. Stopped with everything it started when dropped: a
/// missed deadline drops it.
struct Running {
    child: tokio::process::Child,
    group: Group,
    out: tokio::task::JoinHandle<Vec<u8>>,
    err: tokio::task::JoinHandle<Vec<u8>>,
}

impl Running {
    /// Starts `cmd`, each line it prints passed to `live` as it comes. Needs
    /// the tokio runtime.
    fn spawn(
        cmd: std::process::Command,
        live: Option<mpsc::UnboundedSender<String>>,
    ) -> anyhow::Result<Self> {
        let mut cmd = tokio::process::Command::from(cmd);
        // Its own group, so `Group` can kill what it leaves running. Windows
        // has no process groups; there only the worker itself is killed.
        #[cfg(unix)]
        cmd.process_group(0);
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child = cmd.spawn().context("couldn't start the worker")?;
        let group = Group(child.id());
        let out = match live {
            Some(live) => tokio::spawn(read_lines(child.stdout.take(), live)),
            None => tokio::spawn(read_all(child.stdout.take())),
        };
        let err = tokio::spawn(read_all(child.stderr.take()));
        Ok(Self {
            child,
            group,
            out,
            err,
        })
    }

    fn pid(&self) -> Option<u32> {
        self.child.id()
    }

    fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    /// Gives it `input` on stdin and waits for it to end: the last line it
    /// printed, and how much it printed.
    async fn finish(mut self, mode: Mode, input: &[u8]) -> anyhow::Result<(String, usize)> {
        if let Some(mut stdin) = self.child.stdin.take() {
            // A worker that fails before reading it says why on stderr.
            let _ = stdin.write_all(input).await;
        }
        let status = self.child.wait().await?;
        self.group.release();
        let (out, err) = (self.out.await?, self.err.await?);
        let err = String::from_utf8_lossy(&err);
        for line in err.lines() {
            tracing::debug!("{}: {line}", mode.var());
        }
        if !status.success() {
            let why = last_line(&err).map(|l| l.trim_start_matches(mode.failed()));
            bail!(
                "{}",
                why.map_or_else(|| format!("the worker ended with {status}"), str::to_owned)
            );
        }
        let line = last_line(&String::from_utf8_lossy(&out))
            .ok_or_else(|| anyhow!("the worker printed no answer"))?
            .to_owned();
        Ok((line, out.len()))
    }

    /// Lets a warm worker go unasked: its stdin closes, so it stops its
    /// agent and exits; what is left gets [`GRACE`], then is killed.
    fn dismiss(mut self) {
        drop(self.child.stdin.take());
        self.group.release_holding(self.child);
    }
}

/// What a warm worker must have been started on to take a call: the call's
/// worker command, folder and environment, and its question's model and
/// rules.
fn terms(cmd: &std::process::Command, model: Option<&str>, system: &str, generation: u64) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    cmd.get_program().hash(&mut h);
    cmd.get_args().for_each(|a| a.hash(&mut h));
    cmd.get_current_dir().hash(&mut h);
    cmd.get_envs().for_each(|e| e.hash(&mut h));
    (model, system, generation).hash(&mut h);
    h.finish()
}

/// How long after a warm call its successor starts, so it doesn't compete
/// for the CPU with the mate the call woke, as the spare worker waits
/// (engine.rs).
const WARM_DELAY: Duration = Duration::from_secs(10);
/// A warm worker no call took for this long is stopped. The owner's router
/// calls on 2026-12-08 came 74 to 179 minutes apart through the day: this
/// keeps a working day's calls warm and gives the memory back overnight.
const WARM_IDLE: Duration = Duration::from_secs(3 * 60 * 60);
/// How often the machine is asked whether it can still spare them.
const WARM_CHECK_EVERY: Duration = Duration::from_secs(30);

/// Quick-call workers started ahead (issue #494): one per agent kind.
pub(crate) struct Warm(Mutex<WarmState>);

struct WarmState {
    parked: HashMap<&'static str, Parked>,
    checked: Option<Instant>,
    /// Whether the machine can spare a worker now: memory and power
    /// (host.rs). Replaced in tests, as the two below.
    allow: fn() -> bool,
    delay: Duration,
    idle: Duration,
}

struct Parked {
    /// The [`terms`] it was started on.
    terms: u64,
    run: Running,
    since: Instant,
}

impl Default for Warm {
    fn default() -> Self {
        Self(Mutex::new(WarmState {
            parked: HashMap::new(),
            checked: None,
            allow: || crate::host::spare_ok(&crate::host::sample()),
            delay: WARM_DELAY,
            idle: WARM_IDLE,
        }))
    }
}

impl Warm {
    fn state(&self) -> std::sync::MutexGuard<'_, WarmState> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn allow(&self) -> fn() -> bool {
        self.state().allow
    }

    fn delay(&self) -> Duration {
        self.state().delay
    }

    /// Agent kind `agent`'s worker if it was started on `terms` and still
    /// runs. One on other terms stays for its own calls.
    fn take(&self, agent: &str, terms: u64) -> Option<Running> {
        let mut st = self.state();
        if st.parked.get(agent)?.terms != terms {
            return None;
        }
        let mut p = st.parked.remove(agent)?;
        drop(st);
        p.run.alive().then_some(p.run)
    }

    /// Whether `agent` has a running worker started on `terms`.
    fn has(&self, agent: &str, terms: u64) -> bool {
        self.state()
            .parked
            .get_mut(agent)
            .is_some_and(|p| p.terms == terms && p.run.alive())
    }

    /// Keeps `run` as `agent`'s worker, in place of the one before.
    fn park(&self, agent: &'static str, terms: u64, run: Running) {
        let since = Instant::now();
        let old = self
            .state()
            .parked
            .insert(agent, Parked { terms, run, since });
        if let Some(old) = old {
            old.run.dismiss();
        }
    }

    fn dismiss_all(&self) {
        let all: Vec<Parked> = self.state().parked.drain().map(|(_, p)| p).collect();
        all.into_iter().for_each(|p| p.run.dismiss());
    }

    /// Stops every worker when not `wanted`, else those idle too long or
    /// dead. True when the machine is due to be asked whether it can still
    /// spare those left.
    fn tend(&self, wanted: bool) -> bool {
        if !wanted {
            self.dismiss_all();
            return false;
        }
        let mut st = self.state();
        let idle = st.idle;
        let gone: Vec<&'static str> = st
            .parked
            .iter_mut()
            .filter_map(|(agent, p)| {
                (p.since.elapsed() >= idle || !p.run.alive()).then_some(*agent)
            })
            .collect();
        let gone: Vec<Parked> = gone.iter().filter_map(|a| st.parked.remove(a)).collect();
        let due =
            !st.parked.is_empty() && st.checked.is_none_or(|at| at.elapsed() >= WARM_CHECK_EVERY);
        if due {
            st.checked = Some(Instant::now());
        }
        drop(st);
        gone.into_iter().for_each(|p| p.run.dismiss());
        due
    }
}

fn last_line(text: &str) -> Option<&str> {
    text.lines().map(str::trim).rfind(|l| !l.is_empty())
}

async fn read_all(pipe: Option<impl AsyncRead + Unpin>) -> Vec<u8> {
    let mut buf = Vec::new();
    if let Some(mut p) = pipe {
        let _ = p.read_to_end(&mut buf).await;
    }
    buf
}

/// [`read_all`], passing each whole line on as it comes.
async fn read_lines(
    pipe: Option<impl AsyncRead + Unpin>,
    live: mpsc::UnboundedSender<String>,
) -> Vec<u8> {
    let mut all = Vec::new();
    let Some(pipe) = pipe else { return all };
    let mut pipe = BufReader::new(pipe);
    loop {
        let from = all.len();
        match pipe.read_until(b'\n', &mut all).await {
            Ok(0) | Err(_) => return all,
            Ok(_) => {
                let _ = live.send(String::from_utf8_lossy(&all[from..]).trim().to_owned());
            }
        }
    }
}

/// How long an agent the worker stopped may take to finish shutting down
/// after the worker is gone. Gemini CLI takes about 0.3 s from SIGTERM to
/// exit; Antigravity, OpenCode and Cursor under 0.03 s (measured
/// 2026-12-02). Claude Code takes under a second, or up to 25 s while it
/// renews the owner's login, which a kill in the middle would lose.
const GRACE: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 30 });

/// The worker's process group: it and every process it started, so nothing
/// a call started outlives it.
struct Group(Option<u32>);

impl Group {
    /// After the worker ended by itself: what it left running gets
    /// [`GRACE`] to exit, then is killed. In the background, so the answer
    /// doesn't wait.
    fn release(self) {
        self.release_holding(());
    }

    /// [`Group::release`], holding `keep` (a worker told to stop, which
    /// would be killed when dropped) until the group is gone.
    fn release_holding<T: Send + 'static>(mut self, keep: T) {
        let Some(pgid) = self.0.take() else { return };
        std::thread::spawn(move || {
            kill_after_grace(pgid);
            drop(keep);
        });
    }
}

impl Drop for Group {
    /// Told to stop now, killed after [`GRACE`].
    fn drop(&mut self) {
        if let Some(pgid) = self.0 {
            if signal("-TERM", pgid) {
                std::thread::spawn(move || kill_after_grace(pgid));
            }
        }
    }
}

fn kill_after_grace(pgid: u32) {
    let until = Instant::now() + GRACE;
    while signal("-0", pgid) && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(50));
    }
    signal("-KILL", pgid);
}

/// Sends `sig` to process group `pgid`; false when the group is gone, and
/// always on Windows, where the worker has no group.
fn signal(sig: &str, pgid: u32) -> bool {
    cfg!(unix)
        && std::process::Command::new("kill")
            .args([sig, "--", &format!("-{pgid}")])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
}

#[cfg(test)]
// Most tests here run a /bin/sh script as the quick-call worker, so on
// Windows, where they are left out, their helpers go unused.
#[cfg_attr(not(unix), allow(dead_code, unused_imports))]
mod tests {
    use std::path::Path;
    use std::sync::Arc;

    use ttyl_api::api::CreateMate;

    use super::*;
    use crate::core::Config;
    use crate::engine::{Engine, LaunchSpec};

    /// Starts no mate, and runs `script` with `sh -c` for each quick call.
    struct Fake(String);

    impl Engine for Fake {
        fn start(&self, _spec: &LaunchSpec) -> anyhow::Result<()> {
            Ok(())
        }
        fn stop(&self, _mate_id: &str) {}
        fn alive(&self, _mate_id: &str) -> Option<bool> {
            None
        }
        fn quick_command(&self) -> Option<std::process::Command> {
            let mut c = std::process::Command::new("/bin/sh");
            c.args(["-c", &self.0]);
            Some(c)
        }
    }

    fn core_on(dir: &Path, engine: Arc<dyn Engine>) -> Arc<Core> {
        Core::new(
            Config {
                data_dir: dir.join("data"),
                profiles_dir: dir.join("profiles"),
                memory_dir: dir.join("memory"),
                channel_command: vec!["bun".into(), "channel.ts".into()],
            },
            engine,
            crate::db::open_memory().unwrap(),
        )
        .unwrap()
    }

    /// A Core whose quick calls run `script`, and a mate on Haiku.
    fn fixture(dir: &Path, script: &str) -> (Arc<Core>, String) {
        let core = core_on(dir, Arc::new(Fake(script.into())));
        let mate = core
            .create(CreateMate {
                model: Some("haiku".into()),
                ..Default::default()
            })
            .unwrap();
        (core, mate.id)
    }

    fn lantern(deadline: Duration) -> Ask {
        Ask {
            prompt: "Answer with the word lantern and nothing else.".into(),
            system: "Answer directly.".into(),
            model: None,
            deadline,
            warm: false,
        }
    }

    /// Mate `id`'s `quick_call` rows in the audit log, as JSON.
    fn audited(core: &Core, id: &str) -> Vec<serde_json::Value> {
        let inner = core.lock();
        let mut stmt = inner
            .db
            .prepare(
                "SELECT detail FROM audit_log WHERE kind = 'quick_call' AND mate_id = ?1
                 ORDER BY id",
            )
            .unwrap();
        stmt.query_map([id], |r| r.get::<_, String>(0))
            .unwrap()
            .map(|d| serde_json::from_str(&d.unwrap()).unwrap())
            .collect()
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn the_answer_comes_back_from_the_quick_folder_with_none_of_the_mates_session() {
        let tmp = tempfile::tempdir().unwrap();
        let (core, id) = fixture(
            tmp.path(),
            r#"cat > question.json; env > env.txt; printf '{"text":"lantern"}\n'"#,
        );
        let text = core
            .quick_call(&id, lantern(Duration::from_secs(10)))
            .await
            .unwrap();
        assert_eq!(text, "lantern");

        let quick = tmp.path().join("data/quick");
        let question: serde_json::Value =
            serde_json::from_slice(&std::fs::read(quick.join("question.json")).unwrap()).unwrap();
        assert_eq!(
            question,
            serde_json::json!({
                "prompt": "Answer with the word lantern and nothing else.",
                "system": "Answer directly.",
                "model": "haiku",
            })
        );
        let env = std::fs::read_to_string(quick.join("env.txt")).unwrap();
        let var = |k: &str| {
            env.lines()
                .find_map(|l| l.strip_prefix(&format!("{k}=")).map(str::to_owned))
        };
        assert_eq!(var("TTYL_ASK").as_deref(), Some("1"));
        let profile = tmp.path().join("profiles/default");
        assert_eq!(var("TTYL_PROFILE_DIR"), Some(profile.display().to_string()));
        assert_eq!(
            var("TTYL_SDK_HOME"),
            Some(quick.join("home").display().to_string())
        );
        for absent in [
            "TTYL_ENV_FILE",
            "TTYL_MCP_CONFIG",
            "TTYL_ADD_DIRS",
            "TTYL_ARTIFACTS",
            "TTYL_PROJECT_MEMORY",
            "TTYL_MATE_MEMORY",
            "TTYL_TEAM_MEMORY",
            "TTYL_PLUGINS",
        ] {
            assert_eq!(var(absent), None, "{absent}");
        }

        let audit = audited(&core, &id);
        assert_eq!(audit.len(), 1);
        let a = &audit[0];
        assert_eq!(
            (&a["agent"], &a["model"]),
            (&"claude".into(), &"haiku".into())
        );
        assert_eq!(
            a["bytes_in"],
            std::fs::metadata(quick.join("question.json"))
                .unwrap()
                .len()
        );
        assert_eq!(a["bytes_out"], r#"{"text":"lantern"}"#.len() + 1);
        assert!(a["ms"].as_u64().is_some());
        assert!(a["error"].is_null());
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn the_model_asked_for_wins_over_the_mates() {
        let tmp = tempfile::tempdir().unwrap();
        let (core, id) = fixture(
            tmp.path(),
            r#"cat > question.json; printf '{"text":"ok"}\n'"#,
        );
        let ask = Ask {
            model: Some("codex/gpt-5.5-mini".into()),
            ..lantern(Duration::from_secs(10))
        };
        core.quick_call(&id, ask).await.unwrap();
        let q = std::fs::read_to_string(tmp.path().join("data/quick/question.json")).unwrap();
        assert!(q.contains(r#""model":"codex/gpt-5.5-mini""#), "{q}");
        assert_eq!(audited(&core, &id)[0]["agent"], "codex");
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn the_deadline_kills_the_call_and_everything_it_started() {
        let tmp = tempfile::tempdir().unwrap();
        let (core, id) = fixture(tmp.path(), "sleep 30 & echo $! > straggler; wait");
        let began = Instant::now();
        let err = core
            .quick_call(&id, lantern(Duration::from_millis(500)))
            .await
            .unwrap_err();
        assert!(began.elapsed() < Duration::from_secs(5));
        assert_eq!(err.to_string(), "no answer in 0.5 s");
        assert!(err.is_timeout());
        // The shell's own child, a stand-in for the agent the worker starts.
        let pid = std::fs::read_to_string(tmp.path().join("data/quick/straggler")).unwrap();
        let alive = || {
            std::process::Command::new("kill")
                .args(["-0", pid.trim()])
                .stderr(Stdio::null())
                .status()
                .unwrap()
                .success()
        };
        let gone = Instant::now() + Duration::from_secs(2);
        while alive() && Instant::now() < gone {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(!alive(), "the call's child outlived its deadline");
        assert_eq!(audited(&core, &id)[0]["error"], "no answer in 0.5 s");
    }

    /// The agent may be renewing its login: a kill in the middle loses it.
    #[tokio::test]
    #[cfg(unix)]
    async fn past_the_deadline_the_agent_may_still_finish_up() {
        let tmp = tempfile::tempdir().unwrap();
        let (core, id) = fixture(
            tmp.path(),
            "(trap 'sleep 0.3; : > renewed; exit' TERM; : > ready; while :; do sleep 0.05; done) & wait",
        );
        let err = core
            .quick_call(&id, lantern(Duration::from_millis(500)))
            .await
            .unwrap_err();
        assert!(err.is_timeout());
        let quick = tmp.path().join("data/quick");
        assert!(quick.join("ready").exists() && !quick.join("renewed").exists());
        let until = Instant::now() + GRACE;
        while !quick.join("renewed").exists() && Instant::now() < until {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(quick.join("renewed").exists(), "killed before it was done");
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn what_the_worker_leaves_running_is_stopped_after_a_grace() {
        let tmp = tempfile::tempdir().unwrap();
        let (core, id) = fixture(
            tmp.path(),
            r#"sleep 30 </dev/null >/dev/null 2>&1 & echo $! > straggler; printf '{"text":"ok"}\n'"#,
        );
        let began = Instant::now();
        let text = core
            .quick_call(&id, lantern(Duration::from_secs(10)))
            .await
            .unwrap();
        assert_eq!(text, "ok");
        assert!(began.elapsed() < GRACE, "the answer waited for the grace");
        let pid = std::fs::read_to_string(tmp.path().join("data/quick/straggler")).unwrap();
        let alive = || {
            std::process::Command::new("kill")
                .args(["-0", pid.trim()])
                .stderr(Stdio::null())
                .status()
                .unwrap()
                .success()
        };
        assert!(alive(), "killed before its grace");
        let gone = Instant::now() + GRACE + Duration::from_secs(3);
        while alive() && Instant::now() < gone {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(!alive(), "the worker's child outlived the call");
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn a_nonzero_exit_is_an_error_that_says_why() {
        let tmp = tempfile::tempdir().unwrap();
        let (core, id) = fixture(
            tmp.path(),
            "cat > /dev/null; echo 'ttyl-sdk ask +80ms: starting' >&2; \
             echo 'ttyl-sdk ask: Gemini CLI is out of quota' >&2; exit 3",
        );
        let err = core
            .quick_call(&id, lantern(Duration::from_secs(10)))
            .await
            .unwrap_err();
        assert_eq!(err.to_string(), "Gemini CLI is out of quota");
        assert!(!err.is_timeout());
        // Silent, it says how it ended.
        let (core, id) = fixture(tmp.path(), "exit 3");
        let err = core
            .quick_call(&id, lantern(Duration::from_secs(10)))
            .await
            .unwrap_err();
        assert_eq!(err.to_string(), "the worker ended with exit status: 3");
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn a_third_call_waits_for_a_free_slot() {
        let tmp = tempfile::tempdir().unwrap();
        let (core, id) = fixture(
            tmp.path(),
            r#"touch "started.$$"; while [ ! -e release ]; do sleep 0.02; done; printf '{"text":"ok"}\n'"#,
        );
        let quick = tmp.path().join("data/quick");
        let calls: Vec<_> = (0..3)
            .map(|_| {
                let (core, id) = (core.clone(), id.clone());
                tokio::spawn(
                    async move { core.quick_call(&id, lantern(Duration::from_secs(20))).await },
                )
            })
            .collect();
        let started = || {
            std::fs::read_dir(&quick)
                .map(|d| {
                    d.filter(|e| {
                        e.as_ref()
                            .is_ok_and(|e| e.file_name().to_string_lossy().starts_with("started."))
                    })
                    .count()
                })
                .unwrap_or(0)
        };
        let until = Instant::now() + Duration::from_secs(10);
        while started() < SLOTS && Instant::now() < until {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(started(), SLOTS, "a third call ran without a free slot");
        std::fs::write(quick.join("release"), "").unwrap();
        for call in calls {
            assert_eq!(call.await.unwrap().unwrap(), "ok");
        }
        assert_eq!(started(), 3);
    }

    /// A worker that says whether it was started ahead: one with
    /// `TTYL_ASK_WARM` writes it to `warm.<pid>` before it reads its
    /// question, and each writes `done.<pid>` once stdin closes.
    const WARM_WORKER: &str = r#"[ -n "$TTYL_ASK_WARM" ] && printf '%s' "$TTYL_ASK_WARM" > "warm.$$"
cat > "question.$$"; touch "done.$$"
if [ -n "$TTYL_ASK_WARM" ]; then printf '{"text":"warm"}\n'; else printf '{"text":"cold"}\n'; fi"#;

    /// A Core whose quick calls run [`WARM_WORKER`], with warm workers
    /// that start 50 ms after their call on any machine.
    fn warm_fixture(dir: &Path) -> (Arc<Core>, String) {
        let (core, id) = fixture(dir, WARM_WORKER);
        let mut st = core.warm.state();
        st.delay = Duration::from_millis(50);
        st.allow = || true;
        drop(st);
        (core, id)
    }

    fn routed(deadline: Duration) -> Ask {
        Ask {
            warm: true,
            ..lantern(deadline)
        }
    }

    /// The pids of the warm workers started in `quick`, oldest first.
    fn warm_pids(quick: &Path) -> Vec<String> {
        let mut found: Vec<(std::time::SystemTime, String)> = std::fs::read_dir(quick)
            .map(|d| {
                d.filter_map(|e| {
                    let e = e.ok()?;
                    let pid = e.file_name().to_str()?.strip_prefix("warm.")?.to_owned();
                    Some((e.metadata().ok()?.modified().ok()?, pid))
                })
                .collect()
            })
            .unwrap_or_default();
        found.sort();
        found.into_iter().map(|(_, pid)| pid).collect()
    }

    async fn until(what: impl Fn() -> bool) {
        let end = Instant::now() + Duration::from_secs(10);
        while !what() && Instant::now() < end {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(what());
    }

    /// Whether `pid` runs, and isn't a zombie waiting to be reaped.
    fn running(pid: &str) -> bool {
        let out = std::process::Command::new("ps")
            .args(["-o", "stat=", "-p", pid])
            .output()
            .unwrap();
        let stat = String::from_utf8_lossy(&out.stdout);
        !stat.trim().is_empty() && !stat.trim().starts_with('Z')
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn a_router_call_leaves_a_warm_worker_that_the_next_one_takes() {
        let tmp = tempfile::tempdir().unwrap();
        let (core, id) = warm_fixture(tmp.path());
        let quick = tmp.path().join("data/quick");
        let call = || core.quick_call(&id, routed(Duration::from_secs(10)));
        assert_eq!(call().await.unwrap(), "cold");
        // Up on the call's terms before any question comes.
        until(|| warm_pids(&quick).len() == 1).await;
        let pid = &warm_pids(&quick)[0];
        let spec: serde_json::Value =
            serde_json::from_slice(&std::fs::read(quick.join(format!("warm.{pid}"))).unwrap())
                .unwrap();
        assert_eq!(
            spec,
            serde_json::json!({ "system": "Answer directly.", "model": "haiku" })
        );
        assert!(!quick.join(format!("done.{pid}")).exists());
        assert_eq!(call().await.unwrap(), "warm");
        let question = std::fs::read_to_string(quick.join(format!("question.{pid}"))).unwrap();
        assert!(question.contains("lantern"), "{question}");
        let warm: Vec<_> = audited(&core, &id)
            .iter()
            .map(|a| a["warm"].clone())
            .collect();
        assert_eq!(warm, [false, true]);
        // And it leaves the next.
        until(|| warm_pids(&quick).len() == 2).await;
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn a_call_on_other_terms_starts_its_own_and_leaves_the_warm_worker() {
        let tmp = tempfile::tempdir().unwrap();
        let (core, id) = warm_fixture(tmp.path());
        let quick = tmp.path().join("data/quick");
        core.quick_call(&id, routed(Duration::from_secs(10)))
            .await
            .unwrap();
        until(|| warm_pids(&quick).len() == 1).await;
        let consult = Ask {
            system: "Other rules.".into(),
            ..lantern(Duration::from_secs(10))
        };
        assert_eq!(core.quick_call(&id, consult).await.unwrap(), "cold");
        let codex = Ask {
            model: Some("codex".into()),
            ..routed(Duration::from_secs(10))
        };
        assert_eq!(core.quick_call(&id, codex).await.unwrap(), "cold");
        assert_eq!(
            core.quick_call(&id, routed(Duration::from_secs(10)))
                .await
                .unwrap(),
            "warm"
        );
        // A call that doesn't ask for one leaves none: the router's and
        // the Codex call's successors only.
        until(|| warm_pids(&quick).len() == 3).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(warm_pids(&quick).len(), 3);
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn warm_workers_go_when_unwanted_idle_dead_or_the_machine_cant_spare_them() {
        let tmp = tempfile::tempdir().unwrap();
        let (core, id) = warm_fixture(tmp.path());
        let quick = tmp.path().join("data/quick");
        // One is up: the last of those started so far.
        let fresh = |n: usize| {
            let (core, id, quick) = (core.clone(), id.clone(), quick.clone());
            async move {
                core.quick_call(&id, routed(Duration::from_secs(10)))
                    .await
                    .unwrap();
                until(|| warm_pids(&quick).len() == n).await;
                warm_pids(&quick).pop().unwrap()
            }
        };
        // Told to stop, it closes its agent and exits; no question came.
        let stopped = |pid: String| {
            let quick = quick.clone();
            async move {
                until(|| quick.join(format!("done.{pid}")).exists()).await;
                let q = std::fs::read_to_string(quick.join(format!("question.{pid}"))).unwrap();
                assert_eq!(q, "");
                until(|| !running(&pid)).await;
            }
        };

        let pid = fresh(1).await;
        core.warm.tend(false);
        stopped(pid).await;

        let pid = fresh(2).await;
        core.warm.state().idle = Duration::ZERO;
        core.tend_warm();
        stopped(pid).await;
        core.warm.state().idle = WARM_IDLE;

        let pid = fresh(3).await;
        core.warm.state().allow = || false;
        core.tend_warm();
        stopped(pid).await;
        core.warm.state().allow = || true;

        // One that died is passed over.
        let pid = fresh(4).await;
        std::process::Command::new("kill")
            .args(["-KILL", &pid])
            .status()
            .unwrap();
        until(|| !running(&pid)).await;
        assert_eq!(
            core.quick_call(&id, lantern(Duration::from_secs(10)))
                .await
                .unwrap(),
            "cold"
        );
        // Wanted no more, none starts.
        core.warm.state().allow = || false;
        core.quick_call(&id, routed(Duration::from_secs(10)))
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(warm_pids(&quick).len(), 4);
    }

    /// Starts no mate, and runs the real worker for quick calls.
    struct Live(crate::engine::CommandEngine);

    impl Engine for Live {
        fn start(&self, _spec: &LaunchSpec) -> anyhow::Result<()> {
            Ok(())
        }
        fn stop(&self, _mate_id: &str) {}
        fn alive(&self, _mate_id: &str) -> Option<bool> {
            None
        }
        fn quick_command(&self) -> Option<std::process::Command> {
            self.0.quick_command()
        }
    }

    /// The live check and timings (docs/PROJECTS-PHASE-4.md, 4.2): one mate
    /// per model in `TTYL_QUICK_MODELS`, `TTYL_QUICK_RUNS` cold calls each
    /// (10 by default), on the real worker and agents, in throwaway
    /// folders, never the owner's:
    ///
    /// ```text
    /// TTYL_DATA_DIR=/tmp/t4b/d TTYL_PROFILES_DIR=/tmp/t4b/p TTYL_MEMORY_DIR=/tmp/t4b/m \
    /// TTYL_QUICK_MODELS="haiku gemini" \
    /// cargo test -p ttyld --lib quick::tests::live -- --ignored --nocapture
    /// ```
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn live() {
        // The worker's stderr: each tool call it saw, and where the time went.
        let _ = tracing_subscriber::fmt()
            .with_env_filter("ttyld=debug")
            .with_writer(std::io::stderr)
            .try_init();
        let var = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("set {k}"));
        let dirs = ["TTYL_DATA_DIR", "TTYL_PROFILES_DIR", "TTYL_MEMORY_DIR"].map(var);
        let worker = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../channel/src/sdk-main.ts");
        let claude = std::env::var("TTYL_CLAUDE").unwrap_or_else(|_| "claude".into());
        let sdk = crate::engine::CommandEngine::new(
            "bun".into(),
            vec![worker.canonicalize().unwrap().display().to_string()],
        )
        .with_env("TTYL_CLAUDE", &claude);
        std::fs::create_dir_all(&dirs[0]).unwrap();
        let core = Core::new(
            Config {
                data_dir: dirs[0].clone().into(),
                profiles_dir: dirs[1].clone().into(),
                memory_dir: dirs[2].clone().into(),
                channel_command: vec!["bun".into(), "channel.ts".into()],
            },
            Arc::new(Live(sdk)),
            crate::db::open(&Path::new(&dirs[0]).join("ttyl.db")).unwrap(),
        )
        .unwrap();
        let runs: usize = std::env::var("TTYL_QUICK_RUNS").map_or(10, |r| r.parse().unwrap());
        println!("| Model | Answers | p50 ms | p95 ms | Bytes in | Bytes out |");
        println!("| --- | --- | ---: | ---: | ---: | ---: |");
        for model in var("TTYL_QUICK_MODELS").split_whitespace() {
            let mate = core
                .create(CreateMate {
                    model: Some(model.into()),
                    ..Default::default()
                })
                .unwrap();
            let mut answers = std::collections::BTreeMap::<String, usize>::new();
            for _ in 0..runs {
                let r = core
                    .quick_call(&mate.id, lantern(Duration::from_secs(60)))
                    .await;
                let a = r.unwrap_or_else(|e| format!("error: {e}"));
                eprintln!("{model}: {a}");
                *answers.entry(a).or_default() += 1;
            }
            let rows = audited(&core, &mate.id);
            let mut ms: Vec<u64> = rows.iter().map(|a| a["ms"].as_u64().unwrap()).collect();
            ms.sort_unstable();
            let rank = |p: f64| ms[((p * ms.len() as f64).ceil() as usize).max(1) - 1];
            let answers: Vec<String> = answers.iter().map(|(a, n)| format!("{n}× {a}")).collect();
            println!(
                "| {model} | {} | {} | {} | {} | {} |",
                answers.join(", "),
                rank(0.5),
                rank(0.95),
                rows[0]["bytes_in"],
                rows.iter()
                    .map(|a| a["bytes_out"].as_u64().unwrap())
                    .max()
                    .unwrap(),
            );
        }
    }
}
