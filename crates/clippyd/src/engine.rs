//! Starts and stops the session behind each clippy.
//!
//! The real engine runs the unmodified `claude` binary in a tmux session
//! (compliance rules 1 and 6): clippyd never types into it, and the owner
//! accepts the development-channel dialog by hand.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Mutex;

use anyhow::{bail, Context};
use clippy_api::api::ProfileMode;

/// Everything an engine needs to start one clippy's session.
#[derive(Debug, Clone)]
pub struct LaunchSpec {
    pub clippy_id: String,
    pub profile_dir: PathBuf,
    pub workspace: PathBuf,
    /// The clippy's `0600` env file with its id, secret and hub URL.
    pub env_file: PathBuf,
    /// MCP config that registers the clippy channel for this session.
    pub mcp_config: PathBuf,
    pub mode: ProfileMode,
    /// API-key mode: a private folder for the SDK's config and session id.
    pub sdk_home: PathBuf,
    /// Local checkouts the mate gets a worktree of, in its workspace.
    pub repos: Vec<PathBuf>,
    /// Folders outside the workspace the session may also use: the git
    /// folders behind those worktrees, where commits are written.
    pub add_dirs: Vec<PathBuf>,
}

pub trait Engine: Send + Sync {
    fn start(&self, spec: &LaunchSpec) -> anyhow::Result<()>;
    fn stop(&self, clippy_id: &str);
    /// `Some(false)` when the session is known to be gone, `None` when this
    /// engine can't tell.
    fn alive(&self, clippy_id: &str) -> Option<bool>;
    /// A shell command that attaches the owner to the session, if any.
    fn attach_command(&self, _clippy_id: &str) -> Option<String> {
        None
    }
}

/// Starts nothing. The channel is run by hand (or by a test).
pub struct ManualEngine;

impl Engine for ManualEngine {
    fn start(&self, _spec: &LaunchSpec) -> anyhow::Result<()> {
        Ok(())
    }
    fn stop(&self, _clippy_id: &str) {}
    fn alive(&self, _clippy_id: &str) -> Option<bool> {
        None
    }
}

pub fn tmux_session(clippy_id: &str) -> String {
    format!("clippy-{clippy_id}")
}

/// Runs `claude` with the clippy channel in a detached tmux session.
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
            tmux_session(&spec.clippy_id),
            "-c".into(),
            spec.workspace.display().to_string(),
            "-e".into(),
            format!("CLIPPY_ENV_FILE={}", spec.env_file.display()),
            self.claude.clone(),
            "--dangerously-load-development-channels".into(),
            "server:clippy".into(),
            "--mcp-config".into(),
            spec.mcp_config.display().to_string(),
            "--add-dir".into(),
            spec.profile_dir.display().to_string(),
        ];
        for dir in &spec.add_dirs {
            cmd.push("--add-dir".into());
            cmd.push(dir.display().to_string());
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

    fn stop(&self, clippy_id: &str) {
        let _ = Command::new("tmux")
            .args(["kill-session", "-t", &tmux_session(clippy_id)])
            .output();
    }

    fn alive(&self, clippy_id: &str) -> Option<bool> {
        Command::new("tmux")
            .args(["has-session", "-t", &tmux_session(clippy_id)])
            .output()
            .ok()
            .map(|o| o.status.success())
    }

    fn attach_command(&self, clippy_id: &str) -> Option<String> {
        Some(format!("tmux attach -t {}", tmux_session(clippy_id)))
    }
}

/// Runs an arbitrary command per clippy with `CLIPPY_ENV_FILE` set. Used in
/// development and tests to run the channel against a stand-in for Claude.
pub struct CommandEngine {
    pub program: String,
    pub args: Vec<String>,
    children: Mutex<HashMap<String, std::process::Child>>,
}

impl CommandEngine {
    pub fn new(program: String, args: Vec<String>) -> Self {
        Self {
            program,
            args,
            children: Mutex::new(HashMap::new()),
        }
    }
}

impl Engine for CommandEngine {
    fn start(&self, spec: &LaunchSpec) -> anyhow::Result<()> {
        std::fs::create_dir_all(&spec.workspace)?;
        let child = Command::new(&self.program)
            .args(&self.args)
            .current_dir(&spec.workspace)
            .env("CLIPPY_ENV_FILE", &spec.env_file)
            .env("CLIPPY_PROFILE_DIR", &spec.profile_dir)
            .env("CLIPPY_SDK_HOME", &spec.sdk_home)
            .env("CLIPPY_MCP_CONFIG", &spec.mcp_config)
            .env(
                "CLIPPY_ADD_DIRS",
                std::env::join_paths(&spec.add_dirs).unwrap_or_default(),
            )
            .stdin(std::process::Stdio::null())
            .spawn()
            .with_context(|| format!("could not start {}", self.program))?;
        self.children
            .lock()
            .unwrap()
            .insert(spec.clippy_id.clone(), child);
        Ok(())
    }

    fn stop(&self, clippy_id: &str) {
        let Some(mut child) = self.children.lock().unwrap().remove(clippy_id) else {
            return;
        };
        // Ask first so the SDK worker can stop its own Claude Code process,
        // then make sure.
        let _ = Command::new("kill")
            .args(["-TERM", &child.id().to_string()])
            .output();
        for _ in 0..20 {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let _ = child.kill();
        let _ = child.wait();
    }

    fn alive(&self, clippy_id: &str) -> Option<bool> {
        let mut children = self.children.lock().unwrap();
        let child = children.get_mut(clippy_id)?;
        Some(matches!(child.try_wait(), Ok(None)))
    }
}

/// Picks the engine by the clippy's profile mode: subscription clippys run
/// `claude` (tmux), API-key clippys run the Agent SDK worker.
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
            ProfileMode::ApiKey => self.api_key.as_ref(),
        }
    }

    fn of(&self, clippy_id: &str) -> Option<ProfileMode> {
        self.started.lock().unwrap().get(clippy_id).copied()
    }
}

impl Engine for ModeEngine {
    fn start(&self, spec: &LaunchSpec) -> anyhow::Result<()> {
        // A clippy restarted in another mode leaves nothing behind.
        if let Some(old) = self.of(&spec.clippy_id) {
            if old != spec.mode {
                self.pick(old).stop(&spec.clippy_id);
            }
        }
        self.pick(spec.mode).start(spec)?;
        self.started
            .lock()
            .unwrap()
            .insert(spec.clippy_id.clone(), spec.mode);
        Ok(())
    }

    fn stop(&self, clippy_id: &str) {
        match self.started.lock().unwrap().remove(clippy_id) {
            Some(mode) => self.pick(mode).stop(clippy_id),
            None => {
                // Started by an earlier clippyd: only tmux sessions outlive it.
                self.subscription.stop(clippy_id);
            }
        }
    }

    fn alive(&self, clippy_id: &str) -> Option<bool> {
        match self.of(clippy_id) {
            Some(mode) => self.pick(mode).alive(clippy_id),
            None => self.subscription.alive(clippy_id),
        }
    }

    fn attach_command(&self, clippy_id: &str) -> Option<String> {
        match self.of(clippy_id) {
            Some(ProfileMode::ApiKey) => None,
            _ => self.subscription.attach_command(clippy_id),
        }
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
            clippy_id: "c_abc".into(),
            profile_dir: "/p/default".into(),
            workspace: "/p/default/workspaces/c_abc".into(),
            env_file: "/d/c_abc/env".into(),
            mcp_config: "/d/c_abc/mcp.json".into(),
            mode: ProfileMode::Subscription,
            sdk_home: "/d/c_abc/sdk".into(),
            repos: vec![],
            add_dirs: vec!["/r/app/.git".into()],
        };
        let cmd = e.command(&spec).join(" ");
        assert!(
            cmd.starts_with("tmux new-session -d -s clippy-c_abc -c /p/default/workspaces/c_abc")
        );
        assert!(cmd.contains("claude --dangerously-load-development-channels server:clippy"));
        assert!(cmd.contains("--mcp-config /d/c_abc/mcp.json"));
        assert!(cmd.contains("--add-dir /r/app/.git"));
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
                .push(format!("{} start {}", self.tag, spec.clippy_id));
            Ok(())
        }
        fn stop(&self, clippy_id: &str) {
            self.log
                .lock()
                .unwrap()
                .push(format!("{} stop {clippy_id}", self.tag));
        }
        fn alive(&self, _clippy_id: &str) -> Option<bool> {
            Some(self.tag == "sdk")
        }
        fn attach_command(&self, _clippy_id: &str) -> Option<String> {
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
            clippy_id: "c_1".into(),
            profile_dir: "/p".into(),
            workspace: "/p/w".into(),
            env_file: "/d/env".into(),
            mcp_config: "/d/mcp.json".into(),
            mode: ProfileMode::ApiKey,
            sdk_home: "/d/sdk".into(),
            repos: vec![],
            add_dirs: vec![],
        };
        e.start(&spec).unwrap();
        assert_eq!(e.alive("c_1"), Some(true));
        assert_eq!(e.attach_command("c_1"), None);
        // Restarted after its profile moved to subscription mode.
        spec.mode = ProfileMode::Subscription;
        e.start(&spec).unwrap();
        assert_eq!(e.attach_command("c_1").as_deref(), Some("tmux"));
        e.stop("c_1");
        // Unknown ids (from an earlier clippyd) go to tmux.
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
}
