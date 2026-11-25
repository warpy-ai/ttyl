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
        if let Some(mut child) = self.children.lock().unwrap().remove(clippy_id) {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    fn alive(&self, clippy_id: &str) -> Option<bool> {
        let mut children = self.children.lock().unwrap();
        let child = children.get_mut(clippy_id)?;
        Some(matches!(child.try_wait(), Ok(None)))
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
        };
        let cmd = e.command(&spec).join(" ");
        assert!(
            cmd.starts_with("tmux new-session -d -s clippy-c_abc -c /p/default/workspaces/c_abc")
        );
        assert!(cmd.contains("claude --dangerously-load-development-channels server:clippy"));
        assert!(cmd.contains("--mcp-config /d/c_abc/mcp.json"));
        assert!(!cmd.contains("skip-permissions"));
    }
}
