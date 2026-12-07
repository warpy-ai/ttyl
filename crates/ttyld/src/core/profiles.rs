//! Profile folders: creating, listing and retiring them, and the nightly git
//! snapshot of all of them (docs/SPEC.md, "Profiles, memory, skills and
//! routines"). A profile is plain files; ttyld only copies and commits.

use std::process::Command;

use super::*;
use crate::cron::local_today_at_ms;
use ttyl_api::api::{CreateProfile, PatchProfile, ProfileMode, ProfileView, PutProfileKey};

/// Profile files that never go into git or into a copy: connector tokens
/// live in env files.
const GITIGNORE: &str =
    "# Written by ttyld. Connector tokens live in env files; never commit them.\n\
.env\n.env.*\n*.env\nenv\n.trash/\nworkspaces/\n";
/// A profile's own ttyl settings; holds the engine mode.
const PROFILE_CONFIG: &str = "ttyl.json";
/// Where the owner can put an API-key profile's Console key by hand. ttyld
/// never reads it; the worker does (channel/src/sdk.ts).
pub const KEY_FILE: &str = ".env";
/// How a key saved through ttyl reaches the worker, which prefers it to
/// [`KEY_FILE`].
pub const KEY_VAR: &str = "TTYL_ANTHROPIC_API_KEY";

/// The Keychain account holding a profile's Console key.
fn key_account(profile: &str) -> String {
    format!("profile:{profile}:anthropic_api_key")
}

/// Reads a profile's mode from `ttyl.json`; subscription when absent.
pub fn profile_mode(dir: &Path) -> ProfileMode {
    std::fs::read_to_string(dir.join(PROFILE_CONFIG))
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .and_then(|v| serde_json::from_value(v.get("mode")?.clone()).ok())
        .unwrap_or_default()
}

/// The snapshot runs on the first watchdog tick after this hour, local time.
const SNAPSHOT_HOUR: u32 = 3;

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        let lossy = name.to_string_lossy();
        if lossy == ".env"
            || lossy.starts_with(".env.")
            || lossy.ends_with(".env")
            || lossy == "env"
        {
            continue;
        }
        let ty = entry.file_type()?;
        if ty.is_dir() {
            copy_dir(&entry.path(), &to.join(&name))?;
        } else if ty.is_file() {
            std::fs::copy(entry.path(), to.join(&name))?;
        }
    }
    Ok(())
}

/// A copied persona keeps its rules but starts with an empty memory index.
fn fresh_persona(text: &str) -> String {
    match text.find("### Memory index") {
        Some(i) => format!("{}### Memory index\n\n- (empty)\n", &text[..i]),
        None => text.to_owned(),
    }
}

fn git(dir: &Path, args: &[&str]) -> std::io::Result<std::process::Output> {
    Command::new("git")
        .current_dir(dir)
        .args([
            "-c",
            "user.name=ttyl",
            "-c",
            "user.email=ttyl@localhost",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(args)
        .output()
}

impl Core {
    pub(super) fn install_profile(
        &self,
        name: &str,
        persona: &str,
        settings: Option<&str>,
    ) -> Result<()> {
        let dir = self.cfg.profiles_dir.join(name);
        std::fs::create_dir_all(dir.join("memory"))?;
        let path = dir.join("CLAUDE.md");
        if !path.exists() {
            std::fs::write(path, persona)?;
        }
        if let Some(settings) = settings {
            let path = dir.join(".claude/settings.json");
            if !path.exists() {
                std::fs::create_dir_all(dir.join(".claude"))?;
                std::fs::write(path, settings)?;
            }
        }
        Ok(())
    }

    pub fn profile_views(&self) -> Result<Vec<ProfileView>> {
        let names = self.profiles()?;
        let inner = self.lock();
        let mut out = Vec::new();
        for name in names {
            let open = inner
                .live
                .values()
                .filter(|l| !l.closing && l.rec.profile == name)
                .count() as u32;
            let routines: u32 = inner.db.query_row(
                "SELECT COUNT(*) FROM routines WHERE profile = ?1",
                [&name],
                |r| r.get(0),
            )?;
            let dir = self.cfg.profiles_dir.join(&name);
            let mode = profile_mode(&dir);
            let key = dir.join(KEY_FILE);
            let keyed = mode == ProfileMode::ApiKey;
            let stored = keyed && self.stored_key(&name).is_some();
            out.push(ProfileView {
                name,
                open,
                routines,
                path: dir.display().to_string(),
                mode,
                key_set: keyed && (stored || key.is_file()),
                key_stored: stored,
                key_file: keyed.then(|| key.display().to_string()),
            });
        }
        Ok(out)
    }

    /// Copies an existing profile's persona, skills, connectors and settings
    /// (not its memory, workspaces or tokens) into a new one.
    pub fn create_profile(&self, req: CreateProfile) -> Result<ProfileView> {
        let name = req.name.trim().to_ascii_lowercase();
        let valid = name.len() <= 32
            && name.chars().next().is_some_and(|c| c.is_ascii_lowercase())
            && name
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
        if !valid {
            return Err(CoreError::BadRequest(
                "profile names are 1 to 32 characters: a letter, then letters, digits or dashes"
                    .into(),
            ));
        }
        let dir = self.cfg.profiles_dir.join(&name);
        if dir.exists() {
            return Err(CoreError::Conflict(format!(
                "a profile named `{name}` exists"
            )));
        }
        let from = self.profile_dir(req.from.as_deref().unwrap_or("default"))?;
        for item in [".claude", ".mcp.json", PROFILE_CONFIG] {
            let src = from.join(item);
            if src.is_dir() {
                copy_dir(&src, &dir.join(item))?;
            } else if src.is_file() {
                std::fs::create_dir_all(&dir)?;
                std::fs::copy(&src, dir.join(item))?;
            }
        }
        let persona = std::fs::read_to_string(from.join("CLAUDE.md"))?;
        std::fs::create_dir_all(dir.join("memory"))?;
        std::fs::write(dir.join("CLAUDE.md"), fresh_persona(&persona))?;
        // The copy took the source profile's skills; fix which it should have.
        self.sync_skills()?;
        Self::audit(&self.lock(), "profile_create", None, &name);
        self.profile_views()?
            .into_iter()
            .find(|p| p.name == name)
            .ok_or_else(|| CoreError::Internal(anyhow::anyhow!("profile vanished")))
    }

    /// Switches a profile between subscription, API-key and Codex mode. Mates
    /// already open keep their engine until they are restarted.
    pub fn patch_profile(&self, name: &str, req: PatchProfile) -> Result<ProfileView> {
        let dir = self.profile_dir(name)?;
        if let Some(mode) = req.mode {
            let path = dir.join(PROFILE_CONFIG);
            let mut cfg = std::fs::read_to_string(&path)
                .ok()
                .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
                .filter(|v| v.is_object())
                .unwrap_or_else(|| serde_json::json!({}));
            cfg["mode"] = serde_json::to_value(mode).map_err(anyhow::Error::from)?;
            let text = serde_json::to_string_pretty(&cfg).map_err(anyhow::Error::from)?;
            std::fs::write(&path, text + "\n")?;
            let what = match mode {
                ProfileMode::Subscription => "subscription",
                ProfileMode::ApiKey => "api_key",
                ProfileMode::Codex => "codex",
            };
            Self::audit(
                &self.lock(),
                "profile_mode",
                None,
                &format!("{name} {what}"),
            );
        }
        self.profile_views()?
            .into_iter()
            .find(|p| p.name == name)
            .ok_or_else(|| CoreError::Internal(anyhow::anyhow!("profile vanished")))
    }

    /// A profile's Console key, when one was saved through ttyl.
    pub(crate) fn stored_key(&self, profile: &str) -> Option<String> {
        match self.secrets()?.get(&key_account(profile)) {
            Ok(key) => key,
            Err(e) => {
                tracing::warn!("reading {profile}'s API key: {e:#}");
                None
            }
        }
    }

    /// Saves a profile's Console key in the Keychain, replacing any before
    /// it. Mates already open keep the key they started with.
    pub fn set_profile_key(&self, name: &str, req: PutProfileKey) -> Result<ProfileView> {
        self.profile_dir(name)?;
        let key = req.key.trim();
        if key.is_empty()
            || key.len() > 512
            || key.chars().any(|c| c.is_whitespace() || c.is_control())
        {
            return Err(CoreError::BadRequest(
                "paste the key on its own, like sk-ant-…".into(),
            ));
        }
        let store = self
            .secrets()
            .ok_or_else(|| CoreError::Conflict("this ttyld has no Keychain".into()))?;
        store.set(&key_account(name), key)?;
        Self::audit(&self.lock(), "profile_key", None, name);
        self.profile_views()?
            .into_iter()
            .find(|p| p.name == name)
            .ok_or_else(|| CoreError::Internal(anyhow::anyhow!("profile vanished")))
    }

    /// Forgets a profile's saved key; a key in its `.env` stays.
    pub fn delete_profile_key(&self, name: &str) -> Result<ProfileView> {
        self.profile_dir(name)?;
        if let Some(store) = self.secrets() {
            store.delete(&key_account(name))?;
        }
        Self::audit(&self.lock(), "profile_key_delete", None, name);
        self.profile_views()?
            .into_iter()
            .find(|p| p.name == name)
            .ok_or_else(|| CoreError::Internal(anyhow::anyhow!("profile vanished")))
    }

    /// Moves a profile to `.trash/` (never deletes memory outright). Refused
    /// for `default` and for profiles with open mates or routines.
    pub fn delete_profile(&self, name: &str) -> Result<()> {
        let dir = self.profile_dir(name)?;
        if name == "default" {
            return Err(CoreError::Conflict(
                "the default profile can't be removed".into(),
            ));
        }
        let inner = self.lock();
        let open = inner
            .live
            .values()
            .filter(|l| !l.closing && l.rec.profile == name)
            .count();
        if open > 0 {
            return Err(CoreError::Conflict(format!(
                "{open} open mate(s) use `{name}`; close or move them first"
            )));
        }
        let routines: u32 = inner.db.query_row(
            "SELECT COUNT(*) FROM routines WHERE profile = ?1",
            [name],
            |r| r.get(0),
        )?;
        if routines > 0 {
            return Err(CoreError::Conflict(format!(
                "{routines} routine(s) use `{name}`; move or delete them first"
            )));
        }
        let trash = self.cfg.profiles_dir.join(".trash");
        std::fs::create_dir_all(&trash)?;
        std::fs::rename(&dir, trash.join(format!("{name}-{}", now_ms())))?;
        Self::audit(&inner, "profile_delete", None, name);
        drop(inner);
        if let Ok(integrations) = self.integrations() {
            integrations.forget_profile(name);
        }
        // A new profile of the same name starts without it.
        if let Some(store) = self.secrets() {
            if let Err(e) = store.delete(&key_account(name)) {
                tracing::warn!("forgetting {name}'s API key: {e:#}");
            }
        }
        Ok(())
    }

    /// Commits the profiles folder and the memory folder each to a local git
    /// repo once a night, so memory changes can be reviewed and rolled back.
    /// Runs git on its own thread; returns whether a snapshot was started.
    pub fn snapshot_profiles_if_due(&self, now: i64) -> bool {
        let due_at = local_today_at_ms(now, SNAPSHOT_HOUR);
        let last: i64 = {
            let inner = self.lock();
            inner
                .db
                .query_row(
                    "SELECT value FROM meta WHERE key = 'profiles_snapshot_at'",
                    [],
                    |r| r.get::<_, String>(0),
                )
                .optional()
                .ok()
                .flatten()
                .and_then(|v| v.parse().ok())
                .unwrap_or(0)
        };
        if now < due_at || last >= due_at {
            return false;
        }
        {
            let inner = self.lock();
            let _ = inner.db.execute(
                "INSERT INTO meta (key, value) VALUES ('profiles_snapshot_at', ?1)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                [now.to_string()],
            );
        }
        let profiles = self.cfg.profiles_dir.clone();
        let memory = self.cfg.memory_dir.clone();
        std::thread::spawn(move || {
            if let Err(e) = snapshot(&profiles) {
                tracing::warn!("profile snapshot failed: {e:#}");
            }
            // Made at the first mate's launch.
            if memory.is_dir() {
                if let Err(e) = snapshot(&memory) {
                    tracing::warn!("memory snapshot failed: {e:#}");
                }
            }
        });
        true
    }
}

/// `git add -A && git commit` in `dir`, creating the repo and its
/// `.gitignore` the first time. Returns whether anything was committed.
pub fn snapshot(dir: &Path) -> anyhow::Result<bool> {
    let date = chrono::Local::now().format("%Y-%m-%d").to_string();
    commit_all(dir, &format!("Nightly snapshot {date}"))
}

/// [`snapshot`] with its own commit message. One commit at a time: the
/// nightly snapshot runs on its own thread, and a memory pass the owner
/// accepts commits the same folder (core/consolidate.rs), and two at once
/// would fight over git's index lock.
pub(super) fn commit_all(dir: &Path, message: &str) -> anyhow::Result<bool> {
    static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _held = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    if !dir.join(".git").exists() {
        let out = git(dir, &["init", "-q"])?;
        anyhow::ensure!(
            out.status.success(),
            "git init: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }
    let ignore = dir.join(".gitignore");
    if !ignore.exists() {
        std::fs::write(&ignore, GITIGNORE)?;
    }
    let out = git(dir, &["add", "-A"])?;
    anyhow::ensure!(
        out.status.success(),
        "git add: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let staged = git(dir, &["diff", "--cached", "--quiet"])?;
    if staged.status.success() {
        return Ok(false);
    }
    let out = git(dir, &["commit", "-q", "-m", message])?;
    anyhow::ensure!(
        out.status.success(),
        "git commit: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    Ok(true)
}
