//! Starts and stops the session behind each mate.
//!
//! By default every mate runs headless through the Agent SDK worker
//! (`channel/src/sdk-main.ts`), which drives the owner's own `claude`, so
//! nothing opens a terminal. The older tmux engine runs the unmodified
//! `claude` binary with the ttyl channel (compliance rules 1 and 6): ttyld
//! never types into it, and the owner accepts the development-channel
//! dialog by hand.

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, Read, Write};
use std::path::PathBuf;
use std::process::{Command, ExitStatus, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use anyhow::{bail, Context};
use ttyl_api::api::ProfileMode;

/// How many of a worker's last stderr lines are kept, and how long each may
/// be, for the audit log when it dies (issue #468).
const STDERR_TAIL_LINES: usize = 10;
const STDERR_LINE_CHARS: usize = 300;
/// How long a dead worker's stderr gets to drain into its tail.
const STDERR_DRAIN: Duration = Duration::from_millis(100);

/// How a mate's worker ended, for the audit log.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkerExit {
    /// Its exit code or the signal that ended it.
    pub status: ExitStatus,
    /// Its last lines on stderr, oldest first.
    pub stderr: Vec<String>,
}

impl std::fmt::Display for WorkerExit {
    /// `exit status: 3` or `signal: 9 (SIGKILL)`, then the stderr lines.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.status)?;
        for line in &self.stderr {
            write!(f, "\n{line}")?;
        }
        Ok(())
    }
}

/// A worker process. Its stderr still reaches ttyld's own (ttyld.log); the
/// last lines are also kept, so [`Worker::exit`] can say why it died.
struct Worker {
    child: std::process::Child,
    stderr: Arc<Mutex<VecDeque<String>>>,
    /// Disconnects once all of its stderr has been read.
    drained: mpsc::Receiver<()>,
}

impl Worker {
    fn spawn(cmd: &mut Command) -> std::io::Result<Self> {
        let mut child = cmd.stderr(Stdio::piped()).spawn()?;
        let stderr = Arc::new(Mutex::new(VecDeque::new()));
        let (done, drained) = mpsc::channel::<()>();
        if let Some(pipe) = child.stderr.take() {
            let tail = Arc::clone(&stderr);
            std::thread::spawn(move || {
                let _done = done;
                keep_tail(pipe, &tail);
            });
        }
        Ok(Self {
            child,
            stderr,
            drained,
        })
    }

    /// How it ended; `None` while it runs.
    fn exit(&mut self) -> Option<WorkerExit> {
        let Ok(Some(status)) = self.child.try_wait() else {
            return None;
        };
        // Its stderr closes as it exits: let the last lines in.
        let _ = self.drained.recv_timeout(STDERR_DRAIN);
        let stderr = self.stderr.lock().unwrap().iter().cloned().collect();
        Some(WorkerExit { status, stderr })
    }
}

/// Copies a worker's stderr to ttyld's, keeping its last non-blank lines in
/// `tail`. A line with no end in sight is taken in pieces.
fn keep_tail(pipe: impl Read, tail: &Mutex<VecDeque<String>>) {
    let mut pipe = std::io::BufReader::new(pipe);
    let mut line = Vec::new();
    while matches!(pipe.by_ref().take(8192).read_until(b'\n', &mut line), Ok(n) if n > 0) {
        let _ = std::io::stderr().write_all(&line);
        let text = String::from_utf8_lossy(&line);
        let text = text.trim_end();
        if !text.is_empty() {
            let mut tail = tail.lock().unwrap();
            if tail.len() == STDERR_TAIL_LINES {
                tail.pop_front();
            }
            tail.push_back(text.chars().take(STDERR_LINE_CHARS).collect());
        }
        line.clear();
    }
}

/// Everything an engine needs to start one mate's session.
#[derive(Debug, Clone)]
pub struct LaunchSpec {
    pub mate_id: String,
    /// The session this worker is for when it is one of a mate's extra
    /// lanes (core/lanes.rs); `None` for the mate's own worker.
    pub lane: Option<String>,
    pub profile_dir: PathBuf,
    /// The mate's own folder: its worktrees live here.
    pub workspace: PathBuf,
    /// Where the session runs: the workspace's first directory, or with
    /// worktrees on, the mate's worktree (several: `workspace`, core/set.rs).
    pub cwd: PathBuf,
    /// Extra environment from the mate's workspace.
    pub env: Vec<(String, String)>,
    /// The model the mate picked; `None` uses the profile's.
    pub model: Option<String>,
    /// The mate's `0600` env file with its id, secret and hub URL.
    pub env_file: PathBuf,
    /// MCP config that registers the ttyl channel for this session.
    pub mcp_config: PathBuf,
    pub mode: ProfileMode,
    /// API-key mode: a private folder for the SDK's config and session id.
    pub sdk_home: PathBuf,
    /// Local checkouts the mate gets a worktree of, in its workspace; empty
    /// unless the workspace has worktrees on.
    pub repos: Vec<PathBuf>,
    /// Folders of a `.code-workspace` that aren't in git, shared as they are.
    pub shared: Vec<PathBuf>,
    /// The workspace's first directory, when it has one.
    pub owner_dir: Option<PathBuf>,
    /// Folders outside the workspace the session may also use: the git
    /// folders behind those worktrees, where commits are written, and
    /// `artifacts`.
    pub add_dirs: Vec<PathBuf>,
    /// The mate's own artifacts folder, outside the workspace
    /// (`TTYL_ARTIFACTS`): ttyld publishes what's in it when a turn ends.
    pub artifacts: PathBuf,
    /// The project's memory folder (`TTYL_PROJECT_MEMORY`, core/memory.rs),
    /// also in `add_dirs`.
    pub project_memory: PathBuf,
    /// The mate's own memory folder (`TTYL_MATE_MEMORY`), also in
    /// `add_dirs`; `None` for a helper.
    pub mate_memory: Option<PathBuf>,
    /// The memory folders of the other mates in its project's roster
    /// (`TTYL_TEAM_MEMORY`), which it reads without asking and never
    /// writes. Not in `add_dirs`, which would let Claude write there.
    pub team_memory: Vec<PathBuf>,
    /// The shared plugins' folders, loaded by every session.
    pub plugins: Vec<PathBuf>,
    /// `plugins.json`, which the SDK worker re-reads before each turn.
    pub plugins_file: PathBuf,
}

/// What an engine knows a worker by: the mate's id for its own worker,
/// `mate#session` for a lane's, so one mate can have several.
pub fn worker_key(mate_id: &str, lane: Option<&str>) -> String {
    match lane {
        Some(session) => format!("{mate_id}#{session}"),
        None => mate_id.to_string(),
    }
}

impl LaunchSpec {
    /// The key this worker is started, stopped and looked up by.
    pub fn key(&self) -> String {
        worker_key(&self.mate_id, self.lane.as_deref())
    }
}

pub trait Engine: Send + Sync {
    fn start(&self, spec: &LaunchSpec) -> anyhow::Result<()>;
    fn stop(&self, mate_id: &str);
    /// `Some(false)` when the session is known to be gone, `None` when this
    /// engine can't tell.
    fn alive(&self, mate_id: &str) -> Option<bool>;
    /// How the mate's worker ended, once it has; `None` when this engine
    /// can't tell.
    fn exit(&self, _mate_id: &str) -> Option<WorkerExit> {
        None
    }
    /// A shell command that attaches the owner to the session, if any.
    fn attach_command(&self, _mate_id: &str) -> Option<String> {
        None
    }
    /// The worker, with this engine's environment, for one quick call
    /// (core/quick.rs); `None` when this engine runs no worker.
    fn quick_command(&self) -> Option<Command> {
        None
    }
    /// The worker's process id, for what it costs (`GET /v1/stats`); `None`
    /// when this engine has no process of its own to name.
    fn pid(&self, _mate_id: &str) -> Option<u32> {
        None
    }
    /// Whether the mate's last session took the warm spare worker (issue
    /// #491) instead of starting one.
    fn used_spare(&self, _mate_id: &str) -> bool {
        false
    }
    /// Keeps the spare worker in step with what the machine allows: starts
    /// one when `want` and the machine can spare it, drops it when not.
    /// Cheap and not blocking; called often.
    fn tend_spare(&self, _want: bool) {}
    /// The spare's process id, for what it costs.
    fn spare_pid(&self) -> Option<u32> {
        None
    }
}

/// Starts nothing. The channel is run by hand (or by a test).
pub struct ManualEngine;

impl Engine for ManualEngine {
    fn start(&self, _spec: &LaunchSpec) -> anyhow::Result<()> {
        Ok(())
    }
    fn stop(&self, _mate_id: &str) {}
    fn alive(&self, _mate_id: &str) -> Option<bool> {
        None
    }
}

pub fn tmux_session(mate_id: &str) -> String {
    format!("ttyl-{mate_id}")
}

/// Runs `claude` with the ttyl channel in a detached tmux session.
pub struct TmuxEngine {
    pub claude: String,
    pub extra_args: Vec<String>,
}

impl TmuxEngine {
    pub fn command(&self, spec: &LaunchSpec) -> Vec<String> {
        let mut cmd = vec![
            "tmux".into(),
            "new-session".into(),
            "-d".into(),
            "-s".into(),
            tmux_session(&spec.key()),
            "-c".into(),
            spec.cwd.display().to_string(),
            "-e".into(),
            format!("TTYL_ENV_FILE={}", spec.env_file.display()),
            "-e".into(),
            format!("TTYL_ARTIFACTS={}", spec.artifacts.display()),
            "-e".into(),
            format!("TTYL_PROJECT_MEMORY={}", spec.project_memory.display()),
            // Without it Claude Code reads no `--add-dir` folder's CLAUDE.md:
            // not the profile's persona, not the memory indexes.
            "-e".into(),
            "CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1".into(),
        ];
        if let Some(dir) = &spec.mate_memory {
            cmd.push("-e".into());
            cmd.push(format!("TTYL_MATE_MEMORY={}", dir.display()));
        }
        // A lane's hello must name its session, or channel_hello would
        // attach it to the mate's own channel.
        if let Some(lane) = &spec.lane {
            cmd.push("-e".into());
            cmd.push(format!("TTYL_SESSION={lane}"));
        }
        for (k, v) in &spec.env {
            cmd.push("-e".into());
            cmd.push(format!("{k}={v}"));
        }
        cmd.extend([
            self.claude.clone(),
            "--dangerously-load-development-channels".into(),
            "server:ttyl".into(),
            "--mcp-config".into(),
            spec.mcp_config.display().to_string(),
            "--add-dir".into(),
            spec.profile_dir.display().to_string(),
        ]);
        for dir in &spec.add_dirs {
            cmd.push("--add-dir".into());
            cmd.push(dir.display().to_string());
        }
        for dir in &spec.plugins {
            cmd.push("--plugin-dir".into());
            cmd.push(dir.display().to_string());
        }
        if let Some(m) = &spec.model {
            cmd.push("--model".into());
            cmd.push(m.clone());
        }
        let settings = spec.profile_dir.join(".claude/settings.json");
        if settings.exists() {
            cmd.push("--settings".into());
            cmd.push(settings.display().to_string());
        }
        cmd.extend(self.extra_args.iter().cloned());
        cmd
    }
}

impl Engine for TmuxEngine {
    fn start(&self, spec: &LaunchSpec) -> anyhow::Result<()> {
        let cmd = self.command(spec);
        let out = Command::new(&cmd[0])
            .args(&cmd[1..])
            .output()
            .context("could not run tmux; is it installed?")?;
        if !out.status.success() {
            bail!(
                "tmux could not start the session: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            );
        }
        Ok(())
    }

    fn stop(&self, mate_id: &str) {
        let _ = Command::new("tmux")
            .args(["kill-session", "-t", &tmux_session(mate_id)])
            .output();
    }

    fn alive(&self, mate_id: &str) -> Option<bool> {
        Command::new("tmux")
            .args(["has-session", "-t", &tmux_session(mate_id)])
            .output()
            .ok()
            .map(|o| o.status.success())
    }

    fn attach_command(&self, mate_id: &str) -> Option<String> {
        Some(format!("tmux attach -t {}", tmux_session(mate_id)))
    }
}

/// Runs an arbitrary command per mate with `TTYL_ENV_FILE` set. Used in
/// development and tests to run the channel against a stand-in for Claude.
pub struct CommandEngine {
    pub program: String,
    pub args: Vec<String>,
    /// Extra environment for every child.
    pub env: Vec<(String, String)>,
    children: Mutex<HashMap<String, Worker>>,
    /// Warm spare for Claude mates, when this engine runs the SDK worker.
    spare: Option<std::sync::Arc<SparePool>>,
    /// Mates whose current worker came from the spare.
    spared: Mutex<std::collections::HashSet<String>>,
}

impl CommandEngine {
    pub fn new(program: String, args: Vec<String>) -> Self {
        Self {
            program,
            args,
            env: Vec::new(),
            children: Mutex::new(HashMap::new()),
            spare: None,
            spared: Mutex::new(Default::default()),
        }
    }

    /// Takes workers for Claude mates from `pool` when it has one.
    pub fn with_spare(mut self, pool: std::sync::Arc<SparePool>) -> Self {
        self.spare = Some(pool);
        self
    }

    /// Everything a worker for `spec` is told through its environment.
    fn env_for(&self, spec: &LaunchSpec) -> Vec<(String, std::ffi::OsString)> {
        let mut env: Vec<(String, std::ffi::OsString)> = Vec::new();
        let mut set = |k: &str, v: std::ffi::OsString| {
            env.retain(|(have, _)| have != k);
            env.push((k.to_string(), v));
        };
        for (k, v) in self.env.iter().chain(spec.env.iter()) {
            set(k, v.into());
        }
        set("TTYL_ENV_FILE", spec.env_file.clone().into());
        set("TTYL_PROFILE_DIR", spec.profile_dir.clone().into());
        set("TTYL_SDK_HOME", spec.sdk_home.clone().into());
        set("TTYL_MCP_CONFIG", spec.mcp_config.clone().into());
        set("TTYL_PLUGINS", spec.plugins_file.clone().into());
        if let Some(lane) = &spec.lane {
            set("TTYL_SESSION", lane.into());
        }
        set("TTYL_MODEL", spec.model.as_deref().unwrap_or("").into());
        if let Some(d) = cli_dir() {
            set("TTYL_CLI_DIR", d.into());
        }
        set(
            "TTYL_ADD_DIRS",
            std::env::join_paths(&spec.add_dirs).unwrap_or_default(),
        );
        // The warm agent pool's broker exits when this ttyld does.
        set("TTYL_DAEMON_PID", std::process::id().to_string().into());
        set("TTYL_ARTIFACTS", spec.artifacts.clone().into());
        set("TTYL_PROJECT_MEMORY", spec.project_memory.clone().into());
        if let Some(d) = &spec.mate_memory {
            set("TTYL_MATE_MEMORY", d.clone().into());
        }
        set(
            "TTYL_TEAM_MEMORY",
            std::env::join_paths(&spec.team_memory).unwrap_or_default(),
        );
        env
    }

    pub fn with_env(mut self, key: &str, value: &str) -> Self {
        self.env.push((key.into(), value.into()));
        self
    }
}

/// How long after a spare is used (or the machine allows one again) before
/// the next one starts, so it doesn't compete with the session that is
/// starting for the CPU.
const SPARE_REFILL_DELAY: std::time::Duration = std::time::Duration::from_secs(10);
/// How often the machine is asked whether it can spare a worker.
const SPARE_CHECK_EVERY: std::time::Duration = std::time::Duration::from_secs(30);

/// A started SDK worker that belongs to no mate yet (issue #491): Bun has
/// booted and the Agent SDK is loaded, and it waits on stdin for the mate it
/// is handed (channel/src/spare.ts). Claude binds its folder, resume id, MCP
/// config and plugins at spawn, so only the worker's own boot is saved.
struct Spare {
    worker: Worker,
    stdin: std::process::ChildStdin,
}

impl Spare {
    /// Gives the worker its mate: the folder and environment it would have
    /// been started with. Returns it, now that mate's worker.
    fn hand_over(
        mut self,
        cwd: &std::path::Path,
        env: &[(String, std::ffi::OsString)],
    ) -> anyhow::Result<Worker> {
        if !matches!(self.worker.child.try_wait(), Ok(None)) {
            bail!("it had exited");
        }
        let env: serde_json::Map<String, serde_json::Value> = env
            .iter()
            .map(|(k, v)| (k.clone(), v.to_string_lossy().into_owned().into()))
            .collect();
        let line = serde_json::json!({ "cwd": cwd, "env": env });
        let sent = writeln!(self.stdin, "{line}").and_then(|()| self.stdin.flush());
        if let Err(e) = sent {
            let _ = self.worker.child.kill();
            let _ = self.worker.child.wait();
            return Err(e).context("couldn't tell it its mate");
        }
        // Closing stdin is harmless now: the worker has read its line.
        Ok(self.worker)
    }

    fn discard(mut self) {
        // EOF on stdin ends a worker that is waiting; make sure anyway.
        drop(self.stdin);
        let _ = self.worker.child.kill();
        let _ = self.worker.child.wait();
    }
}

/// The one spare SDK worker ttyld keeps for the next Claude mate that wakes.
pub struct SparePool {
    program: String,
    args: Vec<String>,
    env: Vec<(String, String)>,
    /// Decides whether the machine can spare a worker now. Replaced in
    /// tests; the real one reads memory and power (host.rs).
    allow: Box<dyn Fn() -> bool + Send + Sync>,
    delay: std::time::Duration,
    state: Mutex<SpareState>,
}

#[derive(Default)]
struct SpareState {
    spare: Option<Spare>,
    /// A Claude mate has started, so a next one is likely.
    armed: bool,
    /// A thread is starting one.
    filling: bool,
    checked: Option<std::time::Instant>,
    /// Spares handed out.
    given: u32,
}

impl SparePool {
    pub fn new(program: String, args: Vec<String>, env: Vec<(String, String)>) -> Self {
        Self {
            program,
            args,
            env,
            allow: Box::new(|| crate::host::spare_ok(&crate::host::sample())),
            delay: SPARE_REFILL_DELAY,
            state: Mutex::new(SpareState::default()),
        }
    }

    /// `TTYL_SPARE=0` turns the spare off.
    pub fn enabled() -> bool {
        std::env::var("TTYL_SPARE").map_or(true, |v| v.trim() != "0")
    }

    fn arm(&self) {
        self.state.lock().unwrap().armed = true;
    }

    /// The spare, if one is up and still running. The next check refills
    /// at once.
    fn take(&self) -> Option<Spare> {
        let mut st = self.state.lock().unwrap();
        let mut spare = st.spare.take()?;
        if !matches!(spare.worker.child.try_wait(), Ok(None)) {
            return None;
        }
        st.checked = None;
        st.given += 1;
        Some(spare)
    }

    pub fn pid(&self) -> Option<u32> {
        self.state
            .lock()
            .unwrap()
            .spare
            .as_ref()
            .map(|s| s.worker.child.id())
    }

    /// Whether a spare is up now.
    pub fn ready(&self) -> bool {
        self.pid().is_some()
    }

    /// Without blocking: drops the spare when `want` is false or the
    /// machine can't spare it, and (after a Claude mate has started) fills
    /// the slot in the background when it can.
    pub fn tend(self: &std::sync::Arc<Self>, want: bool) {
        let mut st = self.state.lock().unwrap();
        if !want {
            if let Some(s) = st.spare.take() {
                drop(st);
                s.discard();
            }
            return;
        }
        if !st.armed || st.filling {
            return;
        }
        if st
            .checked
            .is_some_and(|at| at.elapsed() < SPARE_CHECK_EVERY)
        {
            return;
        }
        st.checked = Some(std::time::Instant::now());
        // A spare that died is as good as none.
        if st
            .spare
            .as_mut()
            .is_some_and(|s| !matches!(s.worker.child.try_wait(), Ok(None)))
        {
            st.spare = None;
        }
        st.filling = true;
        drop(st);
        let me = std::sync::Arc::clone(self);
        std::thread::spawn(move || me.fill());
    }

    /// Runs off the caller's thread: reads the machine's state (which
    /// runs commands) and starts or drops the spare accordingly.
    fn fill(&self) {
        let allowed = (self.allow)();
        let mut st = self.state.lock().unwrap();
        if !allowed {
            let old = st.spare.take();
            st.filling = false;
            drop(st);
            if let Some(s) = old {
                tracing::info!("dropping the spare worker: the machine can't spare it now");
                s.discard();
            }
            return;
        }
        if st.spare.is_some() {
            st.filling = false;
            return;
        }
        drop(st);
        std::thread::sleep(self.delay);
        let spare = self.spawn();
        let mut st = self.state.lock().unwrap();
        st.filling = false;
        match spare {
            Ok(s) => {
                tracing::info!("spare worker up (pid {})", s.worker.child.id());
                st.spare = Some(s);
            }
            Err(e) => tracing::warn!("couldn't start a spare worker: {e:#}"),
        }
    }

    fn spawn(&self) -> anyhow::Result<Spare> {
        let mut worker = Worker::spawn(
            Command::new(&self.program)
                .args(&self.args)
                .envs(self.env.iter().map(|(k, v)| (k, v)))
                .env("TTYL_SPARE_WORKER", "1")
                .stdin(Stdio::piped()),
        )
        .with_context(|| format!("could not start {}", self.program))?;
        let stdin = worker.child.stdin.take().context("no stdin")?;
        Ok(Spare { worker, stdin })
    }
}

impl Drop for SparePool {
    fn drop(&mut self) {
        if let Some(s) = self.state.lock().unwrap().spare.take() {
            s.discard();
        }
    }
}

/// The folder holding the `ttyl` command next to this ttyld (the app's
/// Contents/MacOS, or cargo's target dir), so the worker can put it on its
/// agent's PATH for `ttyl handoff` (docs/MATE-CLI.md).
fn cli_dir() -> Option<std::path::PathBuf> {
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    dir.join("ttyl").is_file().then_some(dir)
}

impl Engine for CommandEngine {
    fn start(&self, spec: &LaunchSpec) -> anyhow::Result<()> {
        std::fs::create_dir_all(&spec.workspace)?;
        let env = self.env_for(spec);
        // A Claude mate takes the spare when there is one: its worker has
        // booted already. Other agents run in the worker too, but they
        // have their own warm pool (#480).
        let claude = !crate::agents::other_agent(spec.model.as_deref());
        let mut from_spare = false;
        let mut worker = None;
        if let (Some(pool), true) = (&self.spare, claude) {
            pool.arm();
            if let Some(spare) = pool.take() {
                match spare.hand_over(&spec.cwd, &env) {
                    Ok(w) => {
                        worker = Some(w);
                        from_spare = true;
                    }
                    Err(e) => {
                        tracing::warn!("the spare worker wouldn't take {}: {e:#}", spec.key())
                    }
                }
            }
        }
        let worker = match worker {
            Some(w) => w,
            None => Worker::spawn(
                Command::new(&self.program)
                    .args(&self.args)
                    .envs(env.iter().map(|(k, v)| (k, v)))
                    // Never a spare: it would wait for a mate that is this one.
                    .env_remove("TTYL_SPARE_WORKER")
                    .current_dir(&spec.cwd)
                    .stdin(Stdio::null()),
            )
            .with_context(|| format!("could not start {}", self.program))?,
        };
        {
            let mut spared = self.spared.lock().unwrap();
            if from_spare {
                spared.insert(spec.key());
            } else {
                spared.remove(&spec.key());
            }
        }
        self.children.lock().unwrap().insert(spec.key(), worker);
        Ok(())
    }

    fn stop(&self, mate_id: &str) {
        let Some(Worker { mut child, .. }) = self.children.lock().unwrap().remove(mate_id) else {
            return;
        };
        // Ask first so the SDK worker can stop its own Claude Code process,
        // then make sure. Windows has no SIGTERM, so there it is only killed.
        #[cfg(unix)]
        {
            let _ = Command::new("kill")
                .args(["-TERM", &child.id().to_string()])
                .output();
            for _ in 0..20 {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
        }
        let _ = child.kill();
        let _ = child.wait();
    }

    fn alive(&self, mate_id: &str) -> Option<bool> {
        // A worker lives only as long as the ttyld that started it, so a
        // mate this ttyld never started isn't running: say so, and it gets
        // started (after a daemon restart, for example).
        let mut children = self.children.lock().unwrap();
        let Some(w) = children.get_mut(mate_id) else {
            return Some(false);
        };
        Some(matches!(w.child.try_wait(), Ok(None)))
    }

    fn exit(&self, mate_id: &str) -> Option<WorkerExit> {
        self.children.lock().unwrap().get_mut(mate_id)?.exit()
    }

    fn pid(&self, mate_id: &str) -> Option<u32> {
        self.children
            .lock()
            .unwrap()
            .get(mate_id)
            .map(|w| w.child.id())
    }

    fn used_spare(&self, mate_id: &str) -> bool {
        self.spared.lock().unwrap().contains(mate_id)
    }

    fn tend_spare(&self, want: bool) {
        if let Some(p) = &self.spare {
            p.tend(want);
        }
    }

    fn spare_pid(&self) -> Option<u32> {
        self.spare.as_ref()?.pid()
    }

    fn quick_command(&self) -> Option<Command> {
        let mut c = Command::new(&self.program);
        c.args(&self.args)
            .envs(self.env.iter().map(|(k, v)| (k, v)));
        Some(c)
    }
}

/// Picks the engine by the mate's profile mode. With the default SDK engine
/// both modes run the Agent SDK worker; with `--engine tmux`, subscription
/// mates run `claude` in tmux instead.
pub struct ModeEngine {
    pub subscription: Box<dyn Engine>,
    pub api_key: Box<dyn Engine>,
    started: Mutex<HashMap<String, ProfileMode>>,
}

impl ModeEngine {
    pub fn new(subscription: Box<dyn Engine>, api_key: Box<dyn Engine>) -> Self {
        Self {
            subscription,
            api_key,
            started: Mutex::new(HashMap::new()),
        }
    }

    fn pick(&self, mode: ProfileMode) -> &dyn Engine {
        match mode {
            ProfileMode::Subscription => self.subscription.as_ref(),
            ProfileMode::ApiKey | ProfileMode::Codex => self.api_key.as_ref(),
        }
    }

    fn of(&self, mate_id: &str) -> Option<ProfileMode> {
        self.started.lock().unwrap().get(mate_id).copied()
    }
}

impl Engine for ModeEngine {
    fn start(&self, spec: &LaunchSpec) -> anyhow::Result<()> {
        // A mate on another agent (Codex, Gemini, ...) always runs in the
        // worker, which starts that agent; tmux only runs `claude`.
        let mode = if crate::agents::other_agent(spec.model.as_deref()) {
            ProfileMode::ApiKey
        } else {
            spec.mode
        };
        // A mate restarted in another mode leaves nothing behind.
        if let Some(old) = self.of(&spec.key()) {
            if old != mode {
                self.pick(old).stop(&spec.key());
            }
        }
        self.pick(mode).start(spec)?;
        self.started.lock().unwrap().insert(spec.key(), mode);
        Ok(())
    }

    fn stop(&self, mate_id: &str) {
        match self.started.lock().unwrap().remove(mate_id) {
            Some(mode) => self.pick(mode).stop(mate_id),
            None => {
                // Started by an earlier ttyld: only tmux sessions outlive it.
                self.subscription.stop(mate_id);
            }
        }
    }

    fn alive(&self, mate_id: &str) -> Option<bool> {
        match self.of(mate_id) {
            Some(mode) => self.pick(mode).alive(mate_id),
            None => self.subscription.alive(mate_id),
        }
    }

    fn exit(&self, mate_id: &str) -> Option<WorkerExit> {
        self.pick(self.of(mate_id)?).exit(mate_id)
    }

    fn attach_command(&self, mate_id: &str) -> Option<String> {
        match self.of(mate_id) {
            Some(ProfileMode::ApiKey | ProfileMode::Codex) => None,
            _ => self.subscription.attach_command(mate_id),
        }
    }

    fn pid(&self, mate_id: &str) -> Option<u32> {
        self.pick(self.of(mate_id)?).pid(mate_id)
    }

    fn used_spare(&self, mate_id: &str) -> bool {
        self.of(mate_id)
            .is_some_and(|m| self.pick(m).used_spare(mate_id))
    }

    // The two SDK engines share one pool, so asking either is enough.
    fn tend_spare(&self, want: bool) {
        self.api_key.tend_spare(want);
        self.subscription.tend_spare(want);
    }

    fn spare_pid(&self) -> Option<u32> {
        self.api_key
            .spare_pid()
            .or_else(|| self.subscription.spare_pid())
    }

    /// The Agent SDK worker, whatever runs subscription mates: tmux only
    /// runs `claude`, and a quick call runs every agent.
    fn quick_command(&self) -> Option<Command> {
        self.api_key.quick_command()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tmux_command_runs_unmodified_claude_with_channel() {
        let e = TmuxEngine {
            claude: "claude".into(),
            extra_args: vec![],
        };
        let spec = LaunchSpec {
            mate_id: "c_abc".into(),
            lane: None,
            profile_dir: "/p/default".into(),
            workspace: "/p/default/workspaces/c_abc".into(),
            cwd: "/p/default/workspaces/c_abc".into(),
            env: vec![("API_BASE".into(), "http://localhost:3000".into())],
            model: Some("sonnet".into()),
            env_file: "/d/c_abc/env".into(),
            mcp_config: "/d/c_abc/mcp.json".into(),
            mode: ProfileMode::Subscription,
            sdk_home: "/d/c_abc/sdk".into(),
            repos: vec![],
            shared: vec![],
            owner_dir: None,
            plugins: vec![],
            plugins_file: "/d/plugins.json".into(),
            add_dirs: vec!["/r/app/.git".into(), "/d/c_abc/artifacts".into()],
            artifacts: "/d/c_abc/artifacts".into(),
            project_memory: "/m/projects/1".into(),
            mate_memory: Some("/m/mates/c_abc".into()),
            team_memory: vec![],
        };
        let cmd = e.command(&spec).join(" ");
        assert!(cmd.starts_with("tmux new-session -d -s ttyl-c_abc -c /p/default/workspaces/c_abc"));
        assert!(cmd.contains("-e API_BASE=http://localhost:3000 claude"));
        assert!(cmd.contains("claude --dangerously-load-development-channels server:ttyl"));
        assert!(cmd.contains("--mcp-config /d/c_abc/mcp.json"));
        assert!(cmd.contains("-e TTYL_ARTIFACTS=/d/c_abc/artifacts"));
        assert!(cmd.contains("-e TTYL_PROJECT_MEMORY=/m/projects/1"));
        assert!(cmd.contains("-e TTYL_MATE_MEMORY=/m/mates/c_abc"));
        assert!(cmd.contains("-e CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1"));
        assert!(cmd.contains("--add-dir /r/app/.git"));
        assert!(cmd.contains("--add-dir /d/c_abc/artifacts"));
        assert!(cmd.contains("--model sonnet"));
        assert!(!cmd.contains("skip-permissions"));
        assert!(!cmd.contains("TTYL_SESSION"));
    }

    #[test]
    fn tmux_command_gives_a_lane_its_session() {
        let e = TmuxEngine {
            claude: "claude".into(),
            extra_args: vec![],
        };
        let spec = LaunchSpec {
            mate_id: "c_abc".into(),
            lane: Some("s_lane1".into()),
            profile_dir: "/p/default".into(),
            workspace: "/p/default/workspaces/c_abc".into(),
            cwd: "/p/default/workspaces/c_abc".into(),
            env: vec![],
            model: None,
            env_file: "/d/c_abc/env".into(),
            mcp_config: "/d/c_abc/mcp.json".into(),
            mode: ProfileMode::Subscription,
            sdk_home: "/d/c_abc/sdk".into(),
            repos: vec![],
            shared: vec![],
            owner_dir: None,
            plugins: vec![],
            plugins_file: "/d/plugins.json".into(),
            add_dirs: vec![],
            artifacts: "/d/c_abc/artifacts".into(),
            project_memory: "/m/projects/1".into(),
            mate_memory: None,
            team_memory: vec![],
        };
        let cmd = e.command(&spec).join(" ");
        assert!(cmd.contains("-e TTYL_SESSION=s_lane1 "));
    }

    #[derive(Default)]
    struct Recorder {
        log: std::sync::Arc<Mutex<Vec<String>>>,
        tag: &'static str,
    }

    impl Engine for Recorder {
        fn start(&self, spec: &LaunchSpec) -> anyhow::Result<()> {
            self.log
                .lock()
                .unwrap()
                .push(format!("{} start {}", self.tag, spec.mate_id));
            Ok(())
        }
        fn stop(&self, mate_id: &str) {
            self.log
                .lock()
                .unwrap()
                .push(format!("{} stop {mate_id}", self.tag));
        }
        fn alive(&self, _mate_id: &str) -> Option<bool> {
            Some(self.tag == "sdk")
        }
        fn attach_command(&self, _mate_id: &str) -> Option<String> {
            Some(self.tag.into())
        }
    }

    #[test]
    fn mode_engine_routes_by_profile_mode() {
        let log = std::sync::Arc::new(Mutex::new(Vec::new()));
        let e = ModeEngine::new(
            Box::new(Recorder {
                log: log.clone(),
                tag: "tmux",
            }),
            Box::new(Recorder {
                log: log.clone(),
                tag: "sdk",
            }),
        );
        let mut spec = LaunchSpec {
            mate_id: "c_1".into(),
            lane: None,
            profile_dir: "/p".into(),
            workspace: "/p/w".into(),
            cwd: "/p/w".into(),
            env: vec![],
            model: None,
            env_file: "/d/env".into(),
            mcp_config: "/d/mcp.json".into(),
            mode: ProfileMode::ApiKey,
            sdk_home: "/d/sdk".into(),
            repos: vec![],
            shared: vec![],
            owner_dir: None,
            plugins: vec![],
            plugins_file: "/d/plugins.json".into(),
            add_dirs: vec![],
            artifacts: "/d/artifacts".into(),
            project_memory: "/m/projects/1".into(),
            mate_memory: None,
            team_memory: vec![],
        };
        e.start(&spec).unwrap();
        assert_eq!(e.alive("c_1"), Some(true));
        assert_eq!(e.attach_command("c_1"), None);
        // Restarted after its profile moved to subscription mode.
        spec.mode = ProfileMode::Subscription;
        e.start(&spec).unwrap();
        assert_eq!(e.attach_command("c_1").as_deref(), Some("tmux"));
        e.stop("c_1");
        // Unknown ids (from an earlier ttyld) go to tmux.
        e.stop("c_old");
        assert_eq!(
            *log.lock().unwrap(),
            [
                "sdk start c_1",
                "sdk stop c_1",
                "tmux start c_1",
                "tmux stop c_1",
                "tmux stop c_old"
            ]
        );
    }

    #[test]
    #[cfg(unix)]
    fn a_worker_is_told_its_artifacts_and_memory_folders_and_its_teammates() {
        let tmp = tempfile::tempdir().unwrap();
        let out = tmp.path().join("out");
        let e = CommandEngine::new(
            "/bin/sh".into(),
            vec![
                "-c".into(),
                format!(
                    "printf '%s %s %s %s' \"$TTYL_ARTIFACTS\" \"$TTYL_PROJECT_MEMORY\" \"$TTYL_MATE_MEMORY\" \"$TTYL_TEAM_MEMORY\" > '{}'",
                    out.display()
                ),
            ],
        );
        let d = tmp.path();
        e.start(&LaunchSpec {
            mate_id: "c_1".into(),
            lane: None,
            profile_dir: d.into(),
            workspace: d.join("w"),
            cwd: d.into(),
            env: vec![],
            model: None,
            env_file: d.join("env"),
            mcp_config: d.join("mcp.json"),
            mode: ProfileMode::ApiKey,
            sdk_home: d.join("sdk"),
            repos: vec![],
            shared: vec![],
            owner_dir: None,
            plugins: vec![],
            plugins_file: d.join("plugins.json"),
            add_dirs: vec![],
            artifacts: "/d/c_1/artifacts".into(),
            project_memory: "/m/projects/1".into(),
            mate_memory: Some("/m/mates/c_1".into()),
            team_memory: vec!["/m/mates/c_2".into(), "/m/mates/c_3".into()],
        })
        .unwrap();
        for _ in 0..100 {
            if e.alive("c_1") == Some(false) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert_eq!(
            std::fs::read_to_string(out).unwrap(),
            "/d/c_1/artifacts /m/projects/1 /m/mates/c_1 /m/mates/c_2:/m/mates/c_3"
        );
    }

    #[test]
    fn a_quick_call_runs_the_sdk_worker_whatever_runs_subscription_mates() {
        let sdk = CommandEngine::new("bun".into(), vec!["sdk-main.ts".into()])
            .with_env("TTYL_CLAUDE", "/bin/claude");
        let tmux = TmuxEngine {
            claude: "claude".into(),
            extra_args: vec![],
        };
        let c = ModeEngine::new(Box::new(tmux), Box::new(sdk))
            .quick_command()
            .unwrap();
        assert_eq!(c.get_program(), "bun");
        assert_eq!(c.get_args().collect::<Vec<_>>(), ["sdk-main.ts"]);
        assert!(c
            .get_envs()
            .any(|(k, v)| k == "TTYL_CLAUDE" && v == Some("/bin/claude".as_ref())));
        let manual = ModeEngine::new(Box::new(ManualEngine), Box::new(ManualEngine));
        assert!(manual.quick_command().is_none());
    }

    #[test]
    fn a_worker_this_ttyld_never_started_is_not_alive() {
        let e = CommandEngine::new("true".into(), vec![]);
        assert_eq!(e.alive("c_from_last_run"), Some(false));
    }

    #[cfg(unix)]
    fn spec(d: &std::path::Path, id: &str, model: Option<&str>) -> LaunchSpec {
        LaunchSpec {
            mate_id: id.into(),
            lane: None,
            profile_dir: d.into(),
            workspace: d.join("w"),
            cwd: d.into(),
            env: vec![],
            model: model.map(Into::into),
            env_file: d.join("env"),
            mcp_config: d.join("mcp.json"),
            mode: ProfileMode::ApiKey,
            sdk_home: d.join("sdk"),
            repos: vec![],
            shared: vec![],
            owner_dir: None,
            plugins: vec![],
            plugins_file: d.join("plugins.json"),
            add_dirs: vec![],
            artifacts: d.join("art"),
            project_memory: d.join("pm"),
            mate_memory: None,
            team_memory: vec![],
        }
    }

    #[cfg(unix)]
    /// A stand-in worker: writes the claim line it is handed to a file, or
    /// (not a spare) what its environment says.
    fn fake_pool(out: &std::path::Path, allow: bool) -> std::sync::Arc<SparePool> {
        let script = format!(
            "if [ \"$TTYL_SPARE_WORKER\" = 1 ]; then read line; printf '%s' \"$line\" > '{}'; else printf 'cold' > '{}'; fi; sleep 30",
            out.display(),
            out.display()
        );
        let mut p = SparePool::new("/bin/sh".into(), vec!["-c".into(), script], vec![]);
        p.allow = Box::new(move || allow);
        p.delay = std::time::Duration::ZERO;
        std::sync::Arc::new(p)
    }

    #[cfg(unix)]
    fn wait_for(what: &str, mut f: impl FnMut() -> bool) {
        for _ in 0..200 {
            if f() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        panic!("timed out waiting for {what}");
    }

    #[test]
    #[cfg(unix)]
    fn a_claude_mate_takes_the_spare_and_it_is_refilled() {
        let tmp = tempfile::tempdir().unwrap();
        let out = tmp.path().join("out");
        let pool = fake_pool(&out, true);
        let e = CommandEngine::new("/bin/sh".into(), vec!["-c".into(), "sleep 30".into()])
            .with_spare(pool.clone());
        // Nothing yet: no Claude mate has started, so none is expected.
        e.tend_spare(true);
        std::thread::sleep(std::time::Duration::from_millis(100));
        assert_eq!(e.spare_pid(), None);
        // The first one starts cold and arms the pool.
        e.start(&spec(tmp.path(), "c_1", None)).unwrap();
        assert!(!e.used_spare("c_1"));
        e.tend_spare(true);
        wait_for("the spare", || pool.ready());
        let spare_pid = e.spare_pid().unwrap();
        // The second takes it: same process, told its folder and environment.
        e.start(&spec(tmp.path(), "c_2", Some("opus"))).unwrap();
        assert!(e.used_spare("c_2"));
        assert_eq!(e.pid("c_2"), Some(spare_pid));
        wait_for("the claim", || {
            out.exists() && std::fs::metadata(&out).unwrap().len() > 0
        });
        let claim: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&out).unwrap()).unwrap();
        assert_eq!(claim["cwd"], tmp.path().to_str().unwrap());
        assert_eq!(claim["env"]["TTYL_MODEL"], "opus");
        assert_eq!(
            claim["env"]["TTYL_ENV_FILE"],
            tmp.path().join("env").to_str().unwrap()
        );
        assert!(claim["env"].get("TTYL_SPARE_WORKER").is_none());
        // Taking it refills at once, a new process.
        e.tend_spare(true);
        wait_for("the refill", || {
            e.spare_pid().is_some_and(|p| p != spare_pid)
        });
        e.stop("c_1");
        e.stop("c_2");
    }

    #[test]
    #[cfg(unix)]
    fn codex_and_acp_mates_leave_the_spare_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let out = tmp.path().join("out");
        let pool = fake_pool(&out, true);
        let e = CommandEngine::new("/bin/sh".into(), vec!["-c".into(), "sleep 30".into()])
            .with_spare(pool.clone());
        e.start(&spec(tmp.path(), "c_1", None)).unwrap();
        e.tend_spare(true);
        wait_for("the spare", || pool.ready());
        e.start(&spec(tmp.path(), "c_2", Some("codex/gpt-5.5")))
            .unwrap();
        assert!(!e.used_spare("c_2"));
        assert!(pool.ready());
        e.stop("c_1");
        e.stop("c_2");
    }

    #[test]
    #[cfg(unix)]
    fn no_spare_when_the_machine_cannot_spare_one_and_it_is_dropped_when_it_stops_being_able() {
        let tmp = tempfile::tempdir().unwrap();
        let out = tmp.path().join("out");
        // Under pressure or on battery: never started.
        let pool = fake_pool(&out, false);
        let e = CommandEngine::new("/bin/sh".into(), vec!["-c".into(), "sleep 30".into()])
            .with_spare(pool.clone());
        e.start(&spec(tmp.path(), "c_1", None)).unwrap();
        e.tend_spare(true);
        std::thread::sleep(std::time::Duration::from_millis(200));
        assert!(!pool.ready());
        e.stop("c_1");
        // A spare that is up goes when the owner keeps no mate loaded.
        let pool = fake_pool(&out, true);
        let e = CommandEngine::new("/bin/sh".into(), vec!["-c".into(), "sleep 30".into()])
            .with_spare(pool.clone());
        e.start(&spec(tmp.path(), "c_1", None)).unwrap();
        e.tend_spare(true);
        wait_for("the spare", || pool.ready());
        e.tend_spare(false);
        assert!(!pool.ready());
        e.stop("c_1");
    }

    #[test]
    #[cfg(unix)]
    fn a_dead_worker_keeps_only_its_last_stderr_lines_and_cuts_long_ones() {
        let tmp = tempfile::tempdir().unwrap();
        let script = "i=0; while [ $i -lt 50 ]; do i=$((i+1)); echo \"line $i\" >&2; done; \
                      printf '%0500d\\n' 0 >&2; exit 1";
        let e = CommandEngine::new("/bin/sh".into(), vec!["-c".into(), script.into()]);
        e.start(&spec(tmp.path(), "c_1", None)).unwrap();
        assert_eq!(e.exit("c_never_started"), None);
        wait_for("the worker to end", || e.alive("c_1") == Some(false));
        let exit = e.exit("c_1").unwrap();
        assert_eq!(exit.status.code(), Some(1));
        let mut last: Vec<String> = (42..=50).map(|i| format!("line {i}")).collect();
        last.push("0".repeat(300));
        assert_eq!(exit.stderr, last);
    }

    #[test]
    #[cfg(unix)]
    fn a_spare_that_died_is_not_handed_out() {
        let tmp = tempfile::tempdir().unwrap();
        let out = tmp.path().join("out");
        let mut p = SparePool::new("/bin/sh".into(), vec!["-c".into(), "exit 0".into()], vec![]);
        p.allow = Box::new(|| true);
        p.delay = std::time::Duration::ZERO;
        let pool = std::sync::Arc::new(p);
        let e = CommandEngine::new("/bin/sh".into(), vec!["-c".into(), "sleep 30".into()])
            .with_spare(pool.clone());
        e.start(&spec(tmp.path(), "c_1", None)).unwrap();
        e.tend_spare(true);
        wait_for("the spare to be up", || pool.ready());
        std::thread::sleep(std::time::Duration::from_millis(200));
        e.start(&spec(tmp.path(), "c_2", None)).unwrap();
        assert!(!e.used_spare("c_2"), "{out:?}");
        e.stop("c_1");
        e.stop("c_2");
    }
}
