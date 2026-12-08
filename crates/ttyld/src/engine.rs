//! Starts and stops the session behind each mate.
//!
//! By default every mate runs headless through the Agent SDK worker
//! (`channel/src/sdk-main.ts`), which drives the owner's own `claude`, so
//! nothing opens a terminal. The older tmux engine runs the unmodified
//! `claude` binary with the ttyl channel (compliance rules 1 and 6): ttyld
//! never types into it, and the owner accepts the development-channel
//! dialog by hand.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Mutex;

use anyhow::{bail, Context};
use ttyl_api::api::ProfileMode;

/// Everything an engine needs to start one mate's session.
#[derive(Debug, Clone)]
pub struct LaunchSpec {
    pub mate_id: String,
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

pub trait Engine: Send + Sync {
    fn start(&self, spec: &LaunchSpec) -> anyhow::Result<()>;
    fn stop(&self, mate_id: &str);
    /// `Some(false)` when the session is known to be gone, `None` when this
    /// engine can't tell.
    fn alive(&self, mate_id: &str) -> Option<bool>;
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
            tmux_session(&spec.mate_id),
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
    children: Mutex<HashMap<String, std::process::Child>>,
}

impl CommandEngine {
    pub fn new(program: String, args: Vec<String>) -> Self {
        Self {
            program,
            args,
            env: Vec::new(),
            children: Mutex::new(HashMap::new()),
        }
    }

    pub fn with_env(mut self, key: &str, value: &str) -> Self {
        self.env.push((key.into(), value.into()));
        self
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
        let child = Command::new(&self.program)
            .args(&self.args)
            .envs(self.env.iter().map(|(k, v)| (k, v)))
            .envs(spec.env.iter().map(|(k, v)| (k, v)))
            .current_dir(&spec.cwd)
            .env("TTYL_ENV_FILE", &spec.env_file)
            .env("TTYL_PROFILE_DIR", &spec.profile_dir)
            .env("TTYL_SDK_HOME", &spec.sdk_home)
            .env("TTYL_MCP_CONFIG", &spec.mcp_config)
            .env("TTYL_PLUGINS", &spec.plugins_file)
            .env("TTYL_MODEL", spec.model.as_deref().unwrap_or(""))
            .envs(cli_dir().map(|d| ("TTYL_CLI_DIR", d)))
            .env(
                "TTYL_ADD_DIRS",
                std::env::join_paths(&spec.add_dirs).unwrap_or_default(),
            )
            // The warm agent pool's broker exits when this ttyld does.
            .env("TTYL_DAEMON_PID", std::process::id().to_string())
            .env("TTYL_ARTIFACTS", &spec.artifacts)
            .env("TTYL_PROJECT_MEMORY", &spec.project_memory)
            .envs(spec.mate_memory.iter().map(|d| ("TTYL_MATE_MEMORY", d)))
            .env(
                "TTYL_TEAM_MEMORY",
                std::env::join_paths(&spec.team_memory).unwrap_or_default(),
            )
            .stdin(std::process::Stdio::null())
            .spawn()
            .with_context(|| format!("could not start {}", self.program))?;
        self.children
            .lock()
            .unwrap()
            .insert(spec.mate_id.clone(), child);
        Ok(())
    }

    fn stop(&self, mate_id: &str) {
        let Some(mut child) = self.children.lock().unwrap().remove(mate_id) else {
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
        let Some(child) = children.get_mut(mate_id) else {
            return Some(false);
        };
        Some(matches!(child.try_wait(), Ok(None)))
    }

    fn pid(&self, mate_id: &str) -> Option<u32> {
        self.children.lock().unwrap().get(mate_id).map(|c| c.id())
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
        if let Some(old) = self.of(&spec.mate_id) {
            if old != mode {
                self.pick(old).stop(&spec.mate_id);
            }
        }
        self.pick(mode).start(spec)?;
        self.started
            .lock()
            .unwrap()
            .insert(spec.mate_id.clone(), mode);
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

    fn attach_command(&self, mate_id: &str) -> Option<String> {
        match self.of(mate_id) {
            Some(ProfileMode::ApiKey | ProfileMode::Codex) => None,
            _ => self.subscription.attach_command(mate_id),
        }
    }

    fn pid(&self, mate_id: &str) -> Option<u32> {
        self.pick(self.of(mate_id)?).pid(mate_id)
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
}
