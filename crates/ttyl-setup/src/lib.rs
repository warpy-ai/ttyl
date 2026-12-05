//! First-run checks for ttyl, shared by the desktop app's onboarding and
//! `ttyl doctor`: which tools are installed (Claude Code), the ttyld
//! launch agent, and whether Claude Code reports a sign-in.
//!
//! ttyl never handles Claude credentials (docs/SPEC.md, rule 2). Sign-in
//! status comes from `claude auth status`, which is Claude Code describing
//! itself; nothing here reads Claude Code's credential storage.
//!
//! Apps opened from Finder get a bare `PATH` (`/usr/bin:/bin:...`), so every
//! lookup here also searches where the official installers put things.

use std::ffi::OsString;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;

mod coding;
pub use coding::*;

/// The launchd label for ttyld.
pub const AGENT_LABEL: &str = "ai.warpy.ttyl.ttyld";

/// The variable that names the home folder: `USERPROFILE` on Windows.
pub const HOME_VAR: &str = if cfg!(windows) { "USERPROFILE" } else { "HOME" };

/// What the ttyld check and install say on Windows, which has no login
/// service for ttyld yet.
const NO_SERVICE: &str = "Starting ttyld at login isn't available on Windows yet.";

/// Where to look besides `PATH`: the native Claude Code installer, Bun's
/// (development runs the worker on it, and `bun add -g` puts agents and
/// MCP servers there), Homebrew on Apple silicon and Intel, then the system.
const EXTRA_DIRS: &[&str] = &[
    "~/.local/bin",
    "~/.bun/bin",
    "~/.claude/local",
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
];

/// What the checks need from the outside world, so tests can fake it.
#[derive(Debug, Clone)]
pub struct Env {
    pub home: PathBuf,
    pub path: Option<OsString>,
}

impl Env {
    pub fn current() -> Self {
        Self {
            home: std::env::var_os(HOME_VAR)
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("/tmp")),
            path: std::env::var_os("PATH"),
        }
    }

    /// `PATH` entries, then the installer locations, without repeats.
    pub fn search_dirs(&self) -> Vec<PathBuf> {
        let mut out: Vec<PathBuf> = Vec::new();
        let from_path = self
            .path
            .as_ref()
            .map(|p| std::env::split_paths(p).collect::<Vec<_>>())
            .unwrap_or_default();
        let extra = EXTRA_DIRS.iter().map(|d| match d.strip_prefix("~/") {
            Some(rest) => self.home.join(rest),
            None => PathBuf::from(d),
        });
        for dir in from_path.into_iter().chain(extra) {
            if !dir.as_os_str().is_empty() && !out.contains(&dir) {
                out.push(dir);
            }
        }
        out
    }

    /// The `PATH` ttyld and its sessions should run with.
    pub fn search_path(&self) -> String {
        self.search_dirs()
            .iter()
            .map(|d| d.display().to_string())
            .collect::<Vec<_>>()
            .join(":")
    }

    /// The first executable called `name` on the search path.
    pub fn find(&self, name: &str) -> Option<PathBuf> {
        self.search_dirs()
            .into_iter()
            .map(|d| d.join(name))
            .find(|p| is_executable(p))
    }

    /// Runs a program with the full search path and a time limit.
    pub fn run(&self, program: &Path, args: &[&str], limit: Duration) -> Option<Output> {
        self.run_with(program, args, &[], limit)
    }

    /// `run` with extra environment variables.
    pub fn run_with(
        &self,
        program: &Path,
        args: &[&str],
        vars: &[(&str, &str)],
        limit: Duration,
    ) -> Option<Output> {
        let mut cmd = Command::new(program);
        cmd.args(args)
            .env("PATH", self.search_path())
            .envs(vars.iter().copied())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // ETXTBSY: the program was just written (an installer finishing, or a
        // test's fake tool) and a process forked meanwhile still holds it open
        // for writing. That clears in moments, so try again briefly.
        const ETXTBSY: i32 = 26;
        let mut tries = 0;
        let mut child = loop {
            match cmd.spawn() {
                Ok(c) => break c,
                Err(e) if e.raw_os_error() == Some(ETXTBSY) && tries < 20 => {
                    tries += 1;
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(_) => return None,
            }
        };
        let start = Instant::now();
        let status = loop {
            match child.try_wait() {
                Ok(Some(s)) => break s,
                Ok(None) if start.elapsed() < limit => {
                    std::thread::sleep(Duration::from_millis(25))
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
            }
        };
        let mut stdout = String::new();
        let mut stderr = String::new();
        if let Some(mut s) = child.stdout.take() {
            let _ = s.read_to_string(&mut stdout);
        }
        if let Some(mut s) = child.stderr.take() {
            let _ = s.read_to_string(&mut stderr);
        }
        Some(Output {
            success: status.success(),
            stdout,
            stderr,
        })
    }
}

#[derive(Debug, Clone)]
pub struct Output {
    pub success: bool,
    pub stdout: String,
    pub stderr: String,
}

pub fn is_executable(p: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(p)
            .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        p.is_file()
    }
}

/// How a check came out.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    /// Present and working.
    Ok,
    /// Not there yet.
    Missing,
    /// There, but something is off (old copy, not running).
    Problem,
    /// Couldn't tell.
    Unknown,
}

/// One row of the setup checklist.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Check {
    pub id: String,
    pub state: State,
    /// Where it was found.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// One plain sentence for the person when it isn't `Ok`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// A shell command that fixes it, run visibly in Terminal by the app.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub install: Option<String>,
}

impl Check {
    pub fn new(id: &str, state: State) -> Self {
        Self {
            id: id.into(),
            state,
            path: None,
            version: None,
            detail: None,
            install: None,
        }
    }
}

// ---- tools ---------------------------------------------------------------

/// The command-line tools every mate needs. tmux is only for the opt-in
/// terminal engine (`ttyld --engine tmux`), so setup doesn't ask for it.
pub const TOOLS: &[(&str, &str)] = &[("claude", "--version")];

pub(crate) const HOMEBREW: &str = "/bin/bash -c \"$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)\" && eval \"$(/opt/homebrew/bin/brew shellenv 2>/dev/null || /usr/local/bin/brew shellenv)\"";

/// The official way to install each tool. Homebrew is used when it's there;
/// tmux has no other official macOS installer, so it brings Homebrew first.
pub fn install_command(id: &str, has_brew: bool) -> Option<String> {
    Some(match (id, has_brew) {
        // The native installer from Claude Code's setup docs. It installs the
        // published binary unmodified (rule 1).
        ("claude", _) => "curl -fsSL https://claude.ai/install.sh | bash".into(),
        ("tmux", true) => "brew install tmux".into(),
        ("tmux", false) => format!("{HOMEBREW} && brew install tmux"),
        _ => return None,
    })
}

fn first_line(s: &str) -> Option<String> {
    s.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .map(str::to_owned)
}

pub fn check_tool(env: &Env, id: &str, version_arg: &str) -> Check {
    let has_brew = env.find("brew").is_some();
    let Some(path) = env.find(id) else {
        let mut c = Check::new(id, State::Missing);
        c.install = install_command(id, has_brew);
        return c;
    };
    let mut c = Check::new(id, State::Ok);
    c.path = Some(path.display().to_string());
    match env.run(&path, &[version_arg], Duration::from_secs(10)) {
        Some(out) if out.success => {
            c.version = first_line(&out.stdout).or_else(|| first_line(&out.stderr));
        }
        _ => {
            c.state = State::Problem;
            c.detail = Some(format!(
                "{id} is installed but didn't start. Reinstalling usually fixes it."
            ));
            c.install = install_command(id, has_brew);
        }
    }
    c
}

pub fn check_tools(env: &Env) -> Vec<Check> {
    TOOLS.iter().map(|(id, v)| check_tool(env, id, v)).collect()
}

// ---- Claude Code sign-in -------------------------------------------------

/// What `claude auth status` says, without ever looking at credentials.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Auth {
    pub state: State,
    /// `claude.ai`, `api_key`, `oauth_token`, … as Claude Code reports it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// Reads `claude auth status`: JSON on stdout, exit 0 when signed in and 1
/// when not. Older Claude Code has no `auth` command, which reads as
/// unknown rather than signed out.
pub fn parse_auth(success: bool, stdout: &str) -> Auth {
    let json: Option<serde_json::Value> = serde_json::from_str(stdout.trim()).ok();
    let method = json
        .as_ref()
        .and_then(|j| j.get("authMethod"))
        .and_then(|m| m.as_str())
        .filter(|m| *m != "none")
        .map(str::to_owned);
    match (success, json.is_some()) {
        (true, _) => Auth {
            state: State::Ok,
            method,
            detail: None,
        },
        (false, true) => Auth {
            state: State::Missing,
            method: None,
            detail: Some("Claude Code isn't signed in yet.".into()),
        },
        (false, false) => Auth {
            state: State::Unknown,
            method: None,
            detail: Some(
                "This Claude Code can't report its sign-in. Updating it (claude update) adds that."
                    .into(),
            ),
        },
    }
}

pub fn claude_auth(env: &Env) -> Auth {
    let Some(claude) = env.find("claude") else {
        return Auth {
            state: State::Missing,
            method: None,
            detail: Some("Install Claude Code first.".into()),
        };
    };
    match env.run(&claude, &["auth", "status"], Duration::from_secs(15)) {
        Some(out) => parse_auth(out.success, &out.stdout),
        None => Auth {
            state: State::Unknown,
            method: None,
            detail: Some("Claude Code didn't answer in time.".into()),
        },
    }
}

/// The command the owner runs, in their own Terminal, to sign in through
/// Anthropic's flow (rule 2). ttyl only opens the window.
pub const SIGN_IN_COMMAND: &str = "claude auth login";

// ---- ttyld launch agent -------------------------------------------------

pub fn agent_plist_path(home: &Path) -> PathBuf {
    home.join("Library/LaunchAgents")
        .join(format!("{AGENT_LABEL}.plist"))
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// A per-user agent that keeps ttyld running from login, with a `PATH`
/// that finds claude, tmux and the other coding agents.
pub fn agent_plist(program: &Path, path_env: &str, claude: Option<&Path>, log: &Path) -> String {
    let mut env = format!(
        "    <key>PATH</key>\n    <string>{}</string>\n",
        xml_escape(path_env)
    );
    if let Some(c) = claude {
        env.push_str(&format!(
            "    <key>TTYL_CLAUDE</key>\n    <string>{}</string>\n",
            xml_escape(&c.display().to_string())
        ));
    }
    let log = xml_escape(&log.display().to_string());
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{program}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
{env}  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>{log}</string>
  <key>StandardErrorPath</key>
  <string>{log}</string>
</dict>
</plist>
"#,
        program = xml_escape(&program.display().to_string()),
    )
}

/// The program an installed agent runs (the first `ProgramArguments` entry).
pub fn agent_program(plist: &str) -> Option<String> {
    let rest = &plist[plist.find("<key>ProgramArguments</key>")?..];
    let start = rest.find("<string>")? + "<string>".len();
    let end = rest[start..].find("</string>")? + start;
    Some(
        rest[start..end]
            .replace("&quot;", "\"")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&amp;", "&"),
    )
}

/// The ttyld binary: `TTYLD_BIN`, next to the app, then the search path.
pub fn find_ttyld(env: &Env, beside: Option<&Path>) -> Option<PathBuf> {
    std::env::var_os("TTYLD_BIN")
        .map(PathBuf::from)
        .filter(|p| is_executable(p))
        .or_else(|| beside.map(|d| d.join("ttyld")).filter(|p| is_executable(p)))
        .or_else(|| env.find("ttyld"))
        .or_else(|| Some(env.home.join(".cargo/bin/ttyld")).filter(|p| is_executable(p)))
}

fn uid(env: &Env) -> Option<String> {
    let out = env.run(Path::new("/usr/bin/id"), &["-u"], Duration::from_secs(5))?;
    first_line(&out.stdout)
}

fn launchctl(env: &Env, args: &[&str]) -> Option<Output> {
    env.run(Path::new("/bin/launchctl"), args, Duration::from_secs(15))
}

/// Is the agent installed, pointing at this copy of ttyld, and loaded?
pub fn check_agent(env: &Env, ttyld: Option<&Path>) -> Check {
    let mut c = Check::new("ttyld", State::Ok);
    if cfg!(windows) {
        c.state = State::Unknown;
        c.detail = Some(NO_SERVICE.into());
        return c;
    }
    let Some(program) = ttyld else {
        c.state = State::Missing;
        c.detail =
            Some("ttyl's background service isn't in this copy of the app. Reinstall ttyl.".into());
        return c;
    };
    c.path = Some(program.display().to_string());
    let plist = agent_plist_path(&env.home);
    let Ok(text) = std::fs::read_to_string(&plist) else {
        c.state = State::Missing;
        c.detail = Some("Not set to start at login yet.".into());
        return c;
    };
    if agent_program(&text).as_deref() != Some(&program.display().to_string()) {
        c.state = State::Problem;
        c.detail = Some("Set up for an older copy of ttyl. Setting it up again fixes it.".into());
        return c;
    }
    let loaded = uid(env)
        .and_then(|u| launchctl(env, &["print", &format!("gui/{u}/{AGENT_LABEL}")]))
        .map(|o| o.success);
    match loaded {
        Some(true) => {}
        Some(false) => {
            c.state = State::Problem;
            c.detail = Some("Installed but not running.".into());
        }
        None => c.state = State::Unknown,
    }
    c
}

/// Stops process `pid` and waits up to 5 s for it to exit, so the socket
/// it held is free.
fn stop_process(env: &Env, pid: u32) {
    let id = pid.to_string();
    let _ = env.run(Path::new("/bin/kill"), &[&id], Duration::from_secs(5));
    for _ in 0..50 {
        // A zombie (the app's own child, not reaped yet) has let go too.
        let alive = env
            .run(
                Path::new("/bin/ps"),
                &["-o", "stat=", "-p", &id],
                Duration::from_secs(2),
            )
            .is_some_and(|o| {
                o.success && !o.stdout.trim().is_empty() && !o.stdout.trim().starts_with('Z')
            });
        if !alive {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Writes the agent and (re)loads it with launchctl. `running` is the pid
/// of the ttyld answering now, if any: once the service is unloaded it can
/// only be one the app started itself, and it is stopped so launchd's
/// ttyld can take the socket.
pub fn install_agent(
    env: &Env,
    program: &Path,
    log: &Path,
    running: Option<u32>,
) -> Result<(), String> {
    if cfg!(windows) {
        return Err(NO_SERVICE.into());
    }
    let plist = agent_plist_path(&env.home);
    if let Some(dir) = plist.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    if let Some(dir) = log.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let claude = env.find("claude");
    let text = agent_plist(program, &env.search_path(), claude.as_deref(), log);
    std::fs::write(&plist, text).map_err(|e| e.to_string())?;
    let u = uid(env).ok_or("couldn't read your user id")?;
    let domain = format!("gui/{u}");
    let service = format!("{domain}/{AGENT_LABEL}");
    // Unload any older copy first; this fails harmlessly when none is loaded.
    let _ = launchctl(env, &["bootout", &service]);
    // With the service unloaded, a ttyld still running is one the app
    // started by hand (the first run). It would hold the socket forever and
    // every launchd start would fail "already running", so it goes first.
    if let Some(pid) = running {
        stop_process(env, pid);
    }
    let plist_s = plist.display().to_string();
    let out = launchctl(env, &["bootstrap", &domain, &plist_s]).ok_or("launchctl didn't answer")?;
    if !out.success {
        // A ttyld that is still letting go of the socket makes launchd
        // retry, so only a real refusal is an error.
        let msg = first_line(&out.stderr).unwrap_or_default();
        if !msg.contains("already") {
            return Err(format!("launchctl couldn't load the service: {msg}"));
        }
    }
    let _ = launchctl(env, &["kickstart", &service]);
    Ok(())
}

/// Whether the launch agent is installed (launchd starts ttyld).
pub fn agent_installed(env: &Env) -> bool {
    agent_plist_path(&env.home).is_file()
}

/// Replaces a running ttyld that is older than the app with `program`.
/// With the launch agent installed, it is pointed at `program` (if it ran
/// another copy) and restarted by launchd; otherwise the old process is
/// stopped and the caller starts the new one. Returns whether launchd
/// owns the restart.
pub fn replace_ttyld(env: &Env, program: Option<&Path>, log: &Path, pid: Option<u32>) -> bool {
    if agent_plist_path(&env.home).is_file() {
        // The old ttyld may not be launchd's: one the app started before the
        // agent was installed, or left over from an earlier load of it. It
        // keeps the socket, so launchd's restarts fail ("already running")
        // until it is stopped too.
        if let Some(pid) = pid {
            stop_process(env, pid);
        }
        let current = std::fs::read_to_string(agent_plist_path(&env.home))
            .ok()
            .and_then(|t| agent_program(&t));
        if let Some(p) = program.filter(|p| current.as_deref() != Some(&p.display().to_string())) {
            if install_agent(env, p, log, None).is_ok() {
                return true;
            }
        }
        if let Some(u) = uid(env) {
            let service = format!("gui/{u}/{AGENT_LABEL}");
            // When the old ttyld was launchd's, KeepAlive has already
            // respawned it from the new binary. `-k` would kill that fresh
            // one, and launchd throttles a job that ran under 10 s, so the
            // app sat on "Can't reach ttyld" for 10 s after every update.
            // Plain kickstart only starts it if nothing is running.
            let args: &[&str] = match pid {
                Some(_) => &["kickstart", &service],
                None => &["kickstart", "-k", &service],
            };
            if launchctl(env, args).is_some_and(|o| o.success) {
                return true;
            }
        }
    }
    match pid {
        Some(pid) => {
            let _ = env.run(
                Path::new("/bin/kill"),
                &[&pid.to_string()],
                Duration::from_secs(5),
            );
        }
        // Builds from before `/v1/version` don't say their pid.
        None => {
            let _ = env.run(
                Path::new("/usr/bin/pkill"),
                &["-x", "ttyld"],
                Duration::from_secs(5),
            );
        }
    }
    false
}

/// Asks launchd to start ttyld now, if the agent is installed.
pub fn kickstart_agent(env: &Env) -> bool {
    if !agent_plist_path(&env.home).is_file() {
        return false;
    }
    let Some(u) = uid(env) else { return false };
    launchctl(env, &["kickstart", &format!("gui/{u}/{AGENT_LABEL}")]).is_some_and(|o| o.success)
}

// ---- onboarding state -----------------------------------------------------

/// Bumped when onboarding gains a step everyone should see once.
pub const ONBOARDING_VERSION: u32 = 1;

pub fn onboarding_file(data_dir: &Path) -> PathBuf {
    data_dir.join("onboarding.json")
}

pub fn onboarded(data_dir: &Path) -> bool {
    std::fs::read_to_string(onboarding_file(data_dir))
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get("version").and_then(|v| v.as_u64()))
        .is_some_and(|v| v >= ONBOARDING_VERSION as u64)
}

pub fn mark_onboarded(data_dir: &Path, finished_at_ms: i64) -> std::io::Result<()> {
    std::fs::create_dir_all(data_dir)?;
    std::fs::write(
        onboarding_file(data_dir),
        serde_json::json!({ "version": ONBOARDING_VERSION, "finished_at": finished_at_ms })
            .to_string(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(unix)]
    fn a_ttyld_the_app_started_is_stopped_and_waited_for() {
        let mut child = Command::new("/bin/sleep").arg("30").spawn().unwrap();
        let env = Env::current();
        let started = std::time::Instant::now();
        stop_process(&env, child.id());
        // Exited (a zombie until reaped), well before its 30 s.
        assert!(child.wait().is_ok());
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[cfg(unix)]
    fn exe(dir: &Path, name: &str, script: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        std::fs::create_dir_all(dir).unwrap();
        let p = dir.join(name);
        std::fs::write(&p, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        p
    }

    fn env_at(home: &Path) -> Env {
        Env {
            home: home.to_path_buf(),
            path: Some(OsString::from("/nonexistent")),
        }
    }

    #[test]
    #[cfg(unix)]
    fn finds_tools_where_installers_put_them_even_with_a_bare_path() {
        let t = tempfile::tempdir().unwrap();
        let claude = exe(
            &t.path().join(".local/bin"),
            "claude",
            "echo '2.1.300 (Claude Code)'",
        );
        let codex = exe(&t.path().join(".bun/bin"), "codex", "echo codex-cli 0.99.0");
        let env = env_at(t.path());
        assert_eq!(env.find("claude"), Some(claude));
        let c = check_tool(&env, "claude", "--version");
        assert_eq!(c.state, State::Ok);
        assert_eq!(c.version.as_deref(), Some("2.1.300 (Claude Code)"));
        assert_eq!(env.find("codex"), Some(codex));
        let path = env.search_path();
        assert!(path.starts_with("/nonexistent:"));
        assert!(path.contains(&format!("{}/.local/bin", t.path().display())));
        assert!(path.contains("/opt/homebrew/bin"));
    }

    #[test]
    fn missing_tools_come_with_the_official_installer() {
        let t = tempfile::tempdir().unwrap();
        let env = env_at(t.path());
        // Use a name nothing on this machine has.
        assert_eq!(
            check_tool(&env, "ttyl-no-such-tool", "-v").state,
            State::Missing
        );
        assert_eq!(
            install_command("claude", false).as_deref(),
            Some("curl -fsSL https://claude.ai/install.sh | bash")
        );
        assert_eq!(
            install_command("tmux", true).as_deref(),
            Some("brew install tmux")
        );
        assert!(install_command("tmux", false)
            .unwrap()
            .ends_with("&& brew install tmux"));
    }

    #[test]
    #[cfg(unix)]
    fn a_tool_that_fails_to_start_is_a_problem() {
        let t = tempfile::tempdir().unwrap();
        exe(&t.path().join(".local/bin"), "tmux", "exit 3");
        let c = check_tool(&env_at(t.path()), "tmux", "-V");
        assert_eq!(c.state, State::Problem);
        assert!(c.install.is_some());
    }

    #[test]
    fn reads_sign_in_from_claude_auth_status() {
        let signed_in = parse_auth(true, r#"{"loggedIn":true,"authMethod":"claude.ai"}"#);
        assert_eq!(signed_in.state, State::Ok);
        assert_eq!(signed_in.method.as_deref(), Some("claude.ai"));
        let out = parse_auth(false, r#"{"loggedIn":false,"authMethod":"none"}"#);
        assert_eq!(out.state, State::Missing);
        assert_eq!(out.method, None);
        // Older Claude Code: "unknown command".
        assert_eq!(parse_auth(false, "").state, State::Unknown);
    }

    #[test]
    #[cfg(unix)]
    fn auth_runs_the_real_command() {
        let t = tempfile::tempdir().unwrap();
        exe(
            &t.path().join(".local/bin"),
            "claude",
            r#"[ "$1 $2" = "auth status" ] && echo '{"authMethod":"api_key"}' && exit 0; exit 9"#,
        );
        let a = claude_auth(&env_at(t.path()));
        assert_eq!(a.state, State::Ok);
        assert_eq!(a.method.as_deref(), Some("api_key"));
    }

    #[test]
    fn launch_agent_plist_round_trips_its_program() {
        let p = agent_plist(
            Path::new("/Applications/ttyl.app/Contents/MacOS/ttyld"),
            "/a:/b",
            Some(Path::new("/Users/me/.local/bin/claude")),
            Path::new("/tmp/ttyld.log"),
        );
        assert!(p.contains("<string>ai.warpy.ttyl.ttyld</string>"));
        assert!(p.contains("ttyl.app"));
        assert!(p.contains("<key>TTYL_CLAUDE</key>"));
        assert!(p.contains("<string>/a:/b</string>"));
        assert_eq!(
            agent_program(&p).as_deref(),
            Some("/Applications/ttyl.app/Contents/MacOS/ttyld")
        );
    }

    #[test]
    #[cfg(unix)]
    fn agent_check_spots_missing_and_stale_installs() {
        let t = tempfile::tempdir().unwrap();
        let env = env_at(t.path());
        let bin = exe(&t.path().join("app"), "ttyld", "exit 0");
        assert_eq!(check_agent(&env, None).state, State::Missing);
        assert_eq!(check_agent(&env, Some(&bin)).state, State::Missing);
        let plist = agent_plist_path(t.path());
        std::fs::create_dir_all(plist.parent().unwrap()).unwrap();
        std::fs::write(
            &plist,
            agent_plist(Path::new("/old/ttyld"), "", None, Path::new("/l")),
        )
        .unwrap();
        assert_eq!(check_agent(&env, Some(&bin)).state, State::Problem);
        assert_eq!(find_ttyld(&env, Some(&t.path().join("app"))), Some(bin));
    }

    #[test]
    fn onboarding_is_remembered() {
        let t = tempfile::tempdir().unwrap();
        assert!(!onboarded(t.path()));
        mark_onboarded(t.path(), 1).unwrap();
        assert!(onboarded(t.path()));
        std::fs::write(onboarding_file(t.path()), r#"{"version":0}"#).unwrap();
        assert!(!onboarded(t.path()));
    }
}
