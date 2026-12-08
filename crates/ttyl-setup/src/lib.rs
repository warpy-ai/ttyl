//! First-run checks for ttyl, shared by the desktop app's onboarding and
//! `ttyl doctor`: which tools are installed (Claude Code), the ttyld
//! service (a launchd agent, or a systemd user unit on Linux), and whether
//! Claude Code reports a sign-in.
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
pub mod headless;
mod process;
pub use process::windowless;
mod systemd;

/// The launchd label for ttyld.
pub const AGENT_LABEL: &str = "ai.warpy.ttyl.ttyld";

/// The variable that names the home folder: `USERPROFILE` on Windows.
pub const HOME_VAR: &str = if cfg!(windows) { "USERPROFILE" } else { "HOME" };

/// The home folder named by [`HOME_VAR`]. Without it, `/tmp`, or the temp
/// folder on Windows.
pub fn home() -> PathBuf {
    std::env::var_os(HOME_VAR)
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            if cfg!(windows) {
                std::env::temp_dir()
            } else {
                PathBuf::from("/tmp")
            }
        })
}

/// What the ttyld check and install say on Windows, which has no login
/// service for ttyld yet.
const NO_SERVICE: &str = "Starting ttyld at login isn't available on Windows yet.";

/// Where to look besides `PATH`, the owner's folders first: the native
/// Claude Code installer, then Bun's (development runs the worker on it, and
/// `bun add -g` puts agents and MCP servers there).
const USER_DIRS: &[&str] = &["~/.local/bin", "~/.bun/bin", "~/.claude/local"];

/// Linux also looks in mise's shims: Omarchy installs Node, and the agents
/// npm puts beside it, through mise.
const LINUX_DIRS: &[&str] = &["~/.local/share/mise/shims"];

/// Then Homebrew on Apple silicon and Intel, then the system.
const SYSTEM_DIRS: &[&str] = &[
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
];

/// Where this OS's installers put tools, after `PATH`. Windows has no
/// Homebrew or `/usr`: its installers add their folders to `PATH`.
fn install_dirs() -> Vec<&'static str> {
    match std::env::consts::OS {
        "linux" => [USER_DIRS, LINUX_DIRS, SYSTEM_DIRS].concat(),
        "windows" => USER_DIRS.to_vec(),
        _ => [USER_DIRS, SYSTEM_DIRS].concat(),
    }
}

/// The extensions Windows starts a program file by, best first: the kinds
/// `Command` can run (a batch file through cmd.exe). The extensionless
/// shims npm puts beside them are scripts for Git Bash. Unix needs none.
const PROGRAM_EXTS: &[&str] = if cfg!(windows) {
    &["exe", "cmd", "bat"]
} else {
    &[]
};

/// What the checks need from the outside world, so tests can fake it.
#[derive(Debug, Clone)]
pub struct Env {
    pub home: PathBuf,
    pub path: Option<OsString>,
    /// What keeps ttyld running.
    pub manager: Manager,
    /// What installs tools.
    pub packages: Packages,
}

impl Env {
    pub fn current() -> Self {
        Self {
            home: home(),
            path: std::env::var_os("PATH"),
            manager: Manager::for_os(std::env::consts::OS),
            packages: Packages::current(),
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
        let extra = install_dirs()
            .into_iter()
            .map(|d| match d.strip_prefix("~/") {
                Some(rest) => rest.split('/').fold(self.home.clone(), |p, c| p.join(c)),
                None => PathBuf::from(d),
            });
        for dir in from_path.into_iter().chain(extra) {
            if !dir.as_os_str().is_empty() && !out.contains(&dir) {
                out.push(dir);
            }
        }
        out
    }

    /// The `PATH` ttyld and its sessions should run with, joined the OS's
    /// way (`;` on Windows, whose paths hold `:`). A folder whose name holds
    /// the separator can't be on it and is left out.
    pub fn search_path(&self) -> String {
        let dirs = self
            .search_dirs()
            .into_iter()
            .filter(|d| std::env::join_paths([d]).is_ok());
        std::env::join_paths(dirs)
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default()
    }

    /// The first program called `name` on the search path.
    pub fn find(&self, name: &str) -> Option<PathBuf> {
        self.search_dirs().iter().find_map(|d| program_in(d, name))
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
        windowless(&mut cmd);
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
            && p.extension()
                .is_some_and(|e| PROGRAM_EXTS.iter().any(|x| e.eq_ignore_ascii_case(x)))
    }
}

/// The program called `name` in `dir`: the file of that name, or on
/// Windows `name.exe`, `name.cmd` or `name.bat`.
pub fn program_in(dir: &Path, name: &str) -> Option<PathBuf> {
    std::iter::once(dir.join(name))
        .chain(
            PROGRAM_EXTS
                .iter()
                .map(|ext| dir.join(format!("{name}.{ext}"))),
        )
        .find(|p| is_executable(p))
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

/// What installs system packages: Homebrew on macOS, the distro's own
/// manager on Linux. Where ttyl doesn't know it, setup says what to install
/// rather than guess.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Packages {
    Homebrew,
    /// Arch and the distros built on it (Omarchy, Manjaro, EndeavourOS).
    Pacman,
    /// Debian, Ubuntu and the distros built on them.
    Apt,
    Unknown,
}

impl Packages {
    pub fn current() -> Self {
        match std::env::consts::OS {
            "macos" => Self::Homebrew,
            "linux" => Self::from_os_release(
                &std::fs::read_to_string("/etc/os-release")
                    .or_else(|_| std::fs::read_to_string("/usr/lib/os-release"))
                    .unwrap_or_default(),
            ),
            _ => Self::Unknown,
        }
    }

    /// From os-release's `ID`, then the distros it names in `ID_LIKE`.
    pub fn from_os_release(text: &str) -> Self {
        let field = |key: &str| {
            text.lines()
                .find_map(|l| l.trim().strip_prefix(key)?.strip_prefix('='))
                .map(|v| v.trim().trim_matches(|c| c == '"' || c == '\''))
                .unwrap_or("")
        };
        let like = field("ID_LIKE");
        std::iter::once(field("ID"))
            .chain(like.split_whitespace())
            .find_map(|id| match id {
                "arch" => Some(Self::Pacman),
                "debian" | "ubuntu" => Some(Self::Apt),
                _ => None,
            })
            .unwrap_or(Self::Unknown)
    }

    /// The visible command that installs `package`. Homebrew comes first
    /// when the Mac doesn't have it yet.
    pub fn install(self, package: &str, has_brew: bool) -> Option<String> {
        Some(match self {
            Self::Homebrew if has_brew => format!("brew install {package}"),
            Self::Homebrew => format!("{HOMEBREW} && brew install {package}"),
            Self::Pacman => format!("sudo pacman -S --needed {package}"),
            Self::Apt => format!("sudo apt install -y {package}"),
            Self::Unknown => return None,
        })
    }
}

/// The official way to install each tool: tmux from the system's packages
/// (on macOS that's Homebrew, which tmux brings first when it's missing).
pub fn install_command(id: &str, packages: Packages, has_brew: bool) -> Option<String> {
    match id {
        // The native installer from Claude Code's setup docs. It installs the
        // published binary unmodified (rule 1).
        "claude" => Some("curl -fsSL https://claude.ai/install.sh | bash".into()),
        "tmux" => packages.install("tmux", has_brew),
        _ => None,
    }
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
        c.install = install_command(id, env.packages, has_brew);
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
            c.install = install_command(id, env.packages, has_brew);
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

/// The open-file limit ttyld and the workers it starts get: launchd's own
/// default is 256, which a busy turn can use up (issue #486).
pub const OPEN_FILES: u32 = 65536;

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
  <key>SoftResourceLimits</key>
  <dict>
    <key>NumberOfFiles</key>
    <integer>{OPEN_FILES}</integer>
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
        .or_else(|| beside.and_then(|d| program_in(d, "ttyld")))
        .or_else(|| env.find("ttyld"))
        .or_else(|| program_in(&env.home.join(".cargo").join("bin"), "ttyld"))
}

fn uid(env: &Env) -> Option<String> {
    let out = env.run(Path::new("/usr/bin/id"), &["-u"], Duration::from_secs(5))?;
    first_line(&out.stdout)
}

fn launchctl(env: &Env, args: &[&str]) -> Option<Output> {
    env.run(Path::new("/bin/launchctl"), args, Duration::from_secs(15))
}

/// What starts ttyld and restarts it when it fails.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Manager {
    /// A launchd agent in `~/Library/LaunchAgents`, started at login.
    Launchd,
    /// A systemd user unit in `~/.config/systemd/user`, started at boot
    /// once lingering is on.
    Systemd,
}

const NOT_RUNNING: &str = "Installed but not running.";

impl Manager {
    /// systemd on Linux; launchd on macOS and, as before, everywhere else.
    fn for_os(os: &str) -> Self {
        match os {
            "linux" => Self::Systemd,
            _ => Self::Launchd,
        }
    }

    /// Where the service is defined.
    pub fn file(self, home: &Path) -> PathBuf {
        match self {
            Self::Launchd => agent_plist_path(home),
            Self::Systemd => systemd::unit_path(home),
        }
    }

    /// A service that runs `program` with `path_env` as its `PATH`.
    fn definition(
        self,
        program: &Path,
        path_env: &str,
        claude: Option<&Path>,
        log: &Path,
    ) -> String {
        match self {
            Self::Launchd => agent_plist(program, path_env, claude, log),
            Self::Systemd => systemd::unit(program, path_env, claude, log),
        }
    }

    /// Whether `definition` runs `program`.
    fn runs(self, definition: &str, program: &Path) -> bool {
        match self {
            Self::Launchd => {
                agent_program(definition).as_deref() == Some(&program.display().to_string())
            }
            Self::Systemd => systemd::runs(definition, program),
        }
    }

    /// Whether ttyld is up as the manager sees it, or why not. `None` when
    /// the manager doesn't answer. With `linger`, a systemd unit that stops
    /// at logout counts as a problem.
    fn up(self, env: &Env, linger: bool) -> Option<Result<(), &'static str>> {
        match self {
            Self::Launchd => {
                let u = uid(env)?;
                let out = launchctl(env, &["print", &format!("gui/{u}/{AGENT_LABEL}")])?;
                Some(if out.success {
                    Ok(())
                } else {
                    Err(NOT_RUNNING)
                })
            }
            Self::Systemd => systemd::up(env, linger),
        }
    }

    /// (Re)loads the service just written to `file` and starts it.
    fn load(self, env: &Env, file: &Path, running: Option<u32>) -> Result<(), String> {
        match self {
            Self::Launchd => launchd_load(env, file, running),
            Self::Systemd => systemd::load(env, running),
        }
    }

    /// Starts ttyld unless it's running; with `restart`, replaces the one
    /// that is.
    fn start(self, env: &Env, restart: bool) -> bool {
        match self {
            Self::Launchd => {
                let Some(u) = uid(env) else { return false };
                let service = format!("gui/{u}/{AGENT_LABEL}");
                let args: &[&str] = if restart {
                    &["kickstart", "-k", &service]
                } else {
                    &["kickstart", &service]
                };
                launchctl(env, args).is_some_and(|o| o.success)
            }
            Self::Systemd => systemd::start(env, restart),
        }
    }
}

/// Is the agent installed, pointing at this copy of ttyld, and loaded?
pub fn check_agent(env: &Env, ttyld: Option<&Path>) -> Check {
    agent_check(env, ttyld, true)
}

/// [`check_agent`] without lingering: whether the service runs now. For
/// `ttyl setup --headless`, which reports lingering on its own row.
pub fn check_agent_running(env: &Env, ttyld: Option<&Path>) -> Check {
    agent_check(env, ttyld, false)
}

fn agent_check(env: &Env, ttyld: Option<&Path>, linger: bool) -> Check {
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
    let Ok(text) = std::fs::read_to_string(env.manager.file(&env.home)) else {
        c.state = State::Missing;
        c.detail = Some("Not set to start at login yet.".into());
        return c;
    };
    if !env.manager.runs(&text, program) {
        c.state = State::Problem;
        c.detail = Some("Set up for an older copy of ttyl. Setting it up again fixes it.".into());
        return c;
    }
    match env.manager.up(env, linger) {
        Some(Ok(())) => {}
        Some(Err(why)) => {
            c.state = State::Problem;
            c.detail = Some(why.into());
        }
        None => c.state = State::Unknown,
    }
    c
}

/// Stops process `pid` and waits up to 5 s for it to exit, so the socket
/// it held is free.
fn stop_process(env: &Env, pid: u32) {
    process::kill(env, pid);
    for _ in 0..50 {
        if !process::alive(env, pid) {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Writes the service and (re)loads it with launchctl or systemctl.
/// `running` is the pid of the ttyld answering now, if any: once the
/// service is unloaded it can only be one the app started itself, and it
/// is stopped so the service's ttyld can take the socket.
pub fn install_agent(
    env: &Env,
    program: &Path,
    log: &Path,
    running: Option<u32>,
) -> Result<(), String> {
    let file = write_agent(env, program, log)?;
    env.manager.load(env, &file, running)
}

/// Writes the service without loading it, for a Mac with nobody logged
/// in: launchd loads it at the next login. Returns where it went.
pub fn write_agent(env: &Env, program: &Path, log: &Path) -> Result<PathBuf, String> {
    if cfg!(windows) {
        return Err(NO_SERVICE.into());
    }
    let file = env.manager.file(&env.home);
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    if let Some(dir) = log.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let claude = env.find("claude");
    let text = env
        .manager
        .definition(program, &env.search_path(), claude.as_deref(), log);
    std::fs::write(&file, text).map_err(|e| e.to_string())?;
    Ok(file)
}

fn launchd_load(env: &Env, plist: &Path, running: Option<u32>) -> Result<(), String> {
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

/// Whether the service is installed (launchd or systemd starts ttyld).
pub fn agent_installed(env: &Env) -> bool {
    env.manager.file(&env.home).is_file()
}

/// The data directory ttyld uses by default (crates/ttyld/src/paths.rs).
fn default_data_dir(env: &Env) -> PathBuf {
    if cfg!(target_os = "macos") {
        env.home.join("Library/Application Support/ttyl")
    } else if cfg!(windows) {
        std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| env.home.join("AppData").join("Local"))
            .join("ttyl")
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| env.home.join(".local/share"))
            .join("ttyl")
    }
}

/// Whether some process holds the lock at `lock` (ttyld takes it for as
/// long as it runs). Without a lock to ask (Windows, where the named pipe
/// already keeps a second ttyld out), nothing counts as held.
#[cfg(unix)]
fn lock_held(lock: &Path) -> bool {
    use std::os::fd::AsRawFd;
    let Ok(f) = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(lock)
    else {
        return false;
    };
    // SAFETY: flock on a descriptor we own; closing it drops the lock.
    unsafe { libc::flock(f.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) != 0 }
}

#[cfg(not(unix))]
fn lock_held(_lock: &Path) -> bool {
    false
}

/// Stops the ttyld its pid file names, unless that is `except` (the one on
/// the socket, which the caller replaces itself). A ttyld the socket
/// doesn't show (it was displaced by a reset, say) still holds workers, so
/// an install or update looks for it here too (issue #487). Returns whether
/// one was stopped.
pub fn stop_recorded_ttyld(env: &Env, except: Option<u32>) -> bool {
    let file = default_data_dir(env).join("ttyld.pid");
    let Some(pid) = std::fs::read_to_string(&file)
        .ok()
        .and_then(|t| t.trim().parse::<u32>().ok())
    else {
        return false;
    };
    if Some(pid) == except || !process::alive(env, pid) {
        return false;
    }
    // A stale pid file can name a pid some other program has since been
    // given. Only a live ttyld holds the lock beside it.
    if !lock_held(&file.with_file_name("ttyld.lock")) {
        return false;
    }
    stop_process(env, pid);
    true
}

/// Replaces a running ttyld that is older than the app with `program`.
/// With the service installed, it is pointed at `program` (if it ran
/// another copy) and restarted by its manager; otherwise the old process
/// is stopped and the caller starts the new one. Returns whether the
/// manager owns the restart.
pub fn replace_ttyld(env: &Env, program: Option<&Path>, log: &Path, pid: Option<u32>) -> bool {
    // A second ttyld for this data directory that the socket doesn't show.
    stop_recorded_ttyld(env, pid);
    let file = env.manager.file(&env.home);
    if file.is_file() {
        // The old ttyld may not be the service's: one the app started before
        // the service was installed, or left over from an earlier load of
        // it. It keeps the socket, so the service's restarts fail ("already
        // running") until it is stopped too.
        if let Some(pid) = pid {
            stop_process(env, pid);
        }
        let current = std::fs::read_to_string(&file).ok();
        if let Some(p) =
            program.filter(|p| !current.as_ref().is_some_and(|t| env.manager.runs(t, p)))
        {
            if install_agent(env, p, log, None).is_ok() {
                return true;
            }
        }
        // When the old ttyld was launchd's, KeepAlive has already respawned
        // it from the new binary. `-k` would kill that fresh one, and
        // launchd throttles a job that ran under 10 s, so the app sat on
        // "Can't reach ttyld" for 10 s after every update. A plain start
        // only starts it if nothing is running.
        if env.manager.start(env, pid.is_none()) {
            return true;
        }
    }
    if let Some(pid) = pid {
        process::kill(env, pid);
    } else {
        // Builds from before `/v1/version` don't say their pid. Every
        // Windows build says it, so only Unix gets here.
        #[cfg(unix)]
        let _ = env.run(
            Path::new("/usr/bin/pkill"),
            &["-x", "ttyld"],
            Duration::from_secs(5),
        );
    }
    false
}

/// Asks the service manager to start ttyld now, if the service is installed.
pub fn kickstart_agent(env: &Env) -> bool {
    agent_installed(env) && env.manager.start(env, false)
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
    fn a_ttyld_the_app_started_is_stopped_and_waited_for() {
        // Something that runs for 30 s by itself.
        let mut child = if cfg!(windows) {
            Command::new("ping")
                .args(["-n", "31", "127.0.0.1"])
                .stdout(Stdio::null())
                .spawn()
        } else {
            Command::new("/bin/sleep").arg("30").spawn()
        }
        .unwrap();
        let env = Env::current();
        let started = std::time::Instant::now();
        stop_process(&env, child.id());
        // Exited (a zombie until reaped), well before its 30 s.
        assert!(child.wait().is_ok());
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[cfg(unix)]
    pub(crate) fn exe(dir: &Path, name: &str, script: &str) -> PathBuf {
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
            manager: Manager::Launchd,
            packages: Packages::Homebrew,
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
        for packages in [Packages::Homebrew, Packages::Pacman, Packages::Unknown] {
            assert_eq!(
                install_command("claude", packages, false).as_deref(),
                Some("curl -fsSL https://claude.ai/install.sh | bash")
            );
        }
        assert_eq!(
            install_command("tmux", Packages::Homebrew, true).as_deref(),
            Some("brew install tmux")
        );
        assert!(install_command("tmux", Packages::Homebrew, false)
            .unwrap()
            .ends_with("&& brew install tmux"));
    }

    #[test]
    fn linux_installs_tools_with_its_own_packages_never_homebrew() {
        let tmux = |p| install_command("tmux", p, true);
        assert_eq!(
            tmux(Packages::Pacman).as_deref(),
            Some("sudo pacman -S --needed tmux")
        );
        assert_eq!(
            tmux(Packages::Apt).as_deref(),
            Some("sudo apt install -y tmux")
        );
        // A distro ttyl doesn't know: no command rather than a guess.
        assert_eq!(tmux(Packages::Unknown), None);
    }

    #[test]
    fn the_package_manager_comes_from_os_release() {
        let arch = "NAME=\"Arch Linux\"\nID=arch\nBUILD_ID=rolling\n";
        let omarchy = "NAME=\"Omarchy\"\nID=omarchy\nID_LIKE=arch\n";
        let manjaro = "ID=manjaro\nID_LIKE=\"arch\"\n";
        let ubuntu = "NAME=\"Ubuntu\"\nVERSION_ID=\"24.04\"\nID=ubuntu\nID_LIKE=debian\n";
        let mint = "ID=linuxmint\nID_LIKE=\"ubuntu debian\"\n";
        let debian = "PRETTY_NAME=\"Debian GNU/Linux 12 (bookworm)\"\nID=debian\n";
        let fedora = "NAME=\"Fedora Linux\"\nID=fedora\n";
        for text in [arch, omarchy, manjaro] {
            assert_eq!(Packages::from_os_release(text), Packages::Pacman, "{text}");
        }
        for text in [ubuntu, mint, debian] {
            assert_eq!(Packages::from_os_release(text), Packages::Apt, "{text}");
        }
        assert_eq!(Packages::from_os_release(fedora), Packages::Unknown);
        assert_eq!(Packages::from_os_release(""), Packages::Unknown);
    }

    #[test]
    #[cfg(unix)]
    fn the_owners_folders_come_before_the_systems_and_only_linux_has_mise() {
        let env = env_at(Path::new("/home/me"));
        let mise = if cfg!(target_os = "linux") {
            ":/home/me/.local/share/mise/shims"
        } else {
            ""
        };
        assert_eq!(
            env.search_path(),
            format!(
                "/nonexistent:/home/me/.local/bin:/home/me/.bun/bin:/home/me/.claude/local{mise}\
                 :/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
            )
        );
    }

    #[test]
    #[cfg(windows)]
    fn windows_joins_the_search_path_with_semicolons_and_no_unix_folders() {
        let env = Env {
            path: Some(OsString::from(
                r"C:\Windows\system32;C:\Program Files\nodejs",
            )),
            ..env_at(Path::new(r"C:\Users\me"))
        };
        assert_eq!(
            env.search_path(),
            r"C:\Windows\system32;C:\Program Files\nodejs;C:\Users\me\.local\bin;C:\Users\me\.bun\bin;C:\Users\me\.claude\local"
        );
    }

    #[test]
    #[cfg(windows)]
    fn windows_finds_programs_by_their_extension() {
        let t = tempfile::tempdir().unwrap();
        let file = |dir: &Path, name: &str| {
            std::fs::create_dir_all(dir).unwrap();
            let p = dir.join(name);
            std::fs::write(&p, "").unwrap();
            p
        };
        // npm's shims for one tool: a Git Bash script, the batch file
        // Windows runs, and PowerShell's.
        let npm = t.path().join("npm");
        file(&npm, "codex");
        let codex = file(&npm, "codex.cmd");
        file(&npm, "codex.ps1");
        let claude = file(&t.path().join(".local").join("bin"), "claude.exe");
        // The installed app: ttyld.exe beside ttyl-app.exe.
        let app = t.path().join("app");
        let ttyld = file(&app, "ttyld.exe");
        let env = Env {
            path: Some(npm.into_os_string()),
            ..env_at(t.path())
        };
        assert_eq!(env.find("codex"), Some(codex));
        assert_eq!(env.find("claude"), Some(claude));
        assert_eq!(find_ttyld(&env, Some(&app)), Some(ttyld));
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
        // launchd starts it with 256 open files otherwise.
        assert!(p.contains(
            "<key>SoftResourceLimits</key>\n  <dict>\n    <key>NumberOfFiles</key>\n    <integer>65536</integer>"
        ));
        assert_eq!(
            agent_program(&p).as_deref(),
            Some("/Applications/ttyl.app/Contents/MacOS/ttyld")
        );
    }

    #[test]
    #[cfg(unix)]
    fn a_ttyld_the_pid_file_names_is_stopped_but_not_the_one_on_the_socket() {
        let t = tempfile::tempdir().unwrap();
        let env = env_at(t.path());
        let dir = default_data_dir(&env);
        std::fs::create_dir_all(&dir).unwrap();
        let mut child = std::process::Command::new("sleep")
            .arg("60")
            .spawn()
            .unwrap();
        std::fs::write(dir.join("ttyld.pid"), child.id().to_string()).unwrap();
        // A pid file with no ttyld behind it (no lock held) names a pid
        // that may belong to anyone: leave it alone.
        assert!(!stop_recorded_ttyld(&env, Some(1)));
        assert!(
            child.try_wait().unwrap().is_none(),
            "unrelated process lives"
        );
        let lock = std::fs::File::create(dir.join("ttyld.lock")).unwrap();
        // SAFETY: flock on a descriptor we own; held until `lock` drops.
        unsafe { libc::flock(std::os::fd::AsRawFd::as_raw_fd(&lock), libc::LOCK_EX) };
        // The pid the socket shows is left for the caller to replace.
        assert!(!stop_recorded_ttyld(&env, Some(child.id())));
        assert!(child.try_wait().unwrap().is_none(), "still running");
        // Any other one is a ttyld nobody was talking to: stop it.
        assert!(stop_recorded_ttyld(&env, Some(1)));
        assert!(child.wait().is_ok());
        // Nothing to stop once it is gone (a stale pid file).
        assert!(!stop_recorded_ttyld(&env, None));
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
    fn linux_uses_a_systemd_user_unit_and_macos_a_launch_agent() {
        assert_eq!(Manager::for_os("linux"), Manager::Systemd);
        assert_eq!(Manager::for_os("macos"), Manager::Launchd);
        let home = Path::new("/home/me");
        assert_eq!(
            Manager::Systemd.file(home),
            Path::new("/home/me/.config/systemd/user/ttyld.service")
        );
        assert_eq!(
            Manager::Launchd.file(home),
            Path::new("/home/me/Library/LaunchAgents/ai.warpy.ttyl.ttyld.plist")
        );
    }

    /// A home with fake `systemctl` and `loginctl` that log each call to
    /// the returned file. `systemctl` succeeds, `loginctl show-user` says
    /// `linger`.
    #[cfg(unix)]
    fn fake_systemd(home: &Path, linger: &str) -> (Env, PathBuf) {
        let calls = home.join("calls");
        let bin = home.join(".local/bin");
        let log = |name: &str| format!("echo \"{name} $*\" >> '{}'", calls.display());
        exe(
            &bin,
            "systemctl",
            &format!(
                "{}\n[ \"$2\" = is-active ] && echo active\nexit 0",
                log("systemctl")
            ),
        );
        exe(
            &bin,
            "loginctl",
            &format!("{}\necho {linger}", log("loginctl")),
        );
        let env = Env {
            manager: Manager::Systemd,
            ..env_at(home)
        };
        (env, calls)
    }

    #[cfg(unix)]
    fn calls(file: &Path) -> Vec<String> {
        let text = std::fs::read_to_string(file).unwrap_or_default();
        text.lines().map(str::to_owned).collect()
    }

    #[test]
    #[cfg(unix)]
    fn systemd_unit_is_written_enabled_checked_and_restarted() {
        let t = tempfile::tempdir().unwrap();
        let (env, log_file) = fake_systemd(t.path(), "yes");
        let u = uid(&env).unwrap();
        // A space, a specifier and a variable, which the unit must escape.
        let bin = Path::new("/opt/my ttyl/100%/$HOME/ttyld");
        let log = t.path().join("data/ttyld.log");
        assert_eq!(check_agent(&env, Some(bin)).state, State::Missing);
        install_agent(&env, bin, &log, None).unwrap();
        let unit =
            std::fs::read_to_string(t.path().join(".config/systemd/user/ttyld.service")).unwrap();
        assert!(unit.contains("ExecStart=\"/opt/my ttyl/100%%/$$HOME/ttyld\"\n"));
        assert!(unit.contains(&format!("Environment=\"PATH={}\"\n", env.search_path())));
        assert!(unit.contains("Restart=on-failure\n"));
        assert!(unit.contains("KillMode=process\n"));
        assert!(unit.contains(&format!("StandardOutput=append:{}\n", log.display())));
        assert!(unit.contains("WantedBy=default.target\n"));
        assert_eq!(
            calls(&log_file),
            [
                "systemctl --user daemon-reload".to_owned(),
                "systemctl --user stop ttyld.service".to_owned(),
                "systemctl --user enable --now ttyld.service".to_owned(),
                format!("loginctl enable-linger {u}"),
            ]
        );
        std::fs::remove_file(&log_file).unwrap();

        assert_eq!(check_agent(&env, Some(bin)).state, State::Ok);
        assert!(kickstart_agent(&env));
        // ttyld's pid unknown: systemd restarts it. Known (and stopped):
        // systemd only starts it.
        assert!(replace_ttyld(&env, Some(bin), &log, None));
        assert_eq!(
            calls(&log_file),
            [
                "systemctl --user is-active ttyld.service".to_owned(),
                format!("loginctl show-user {u} --property=Linger --value"),
                "systemctl --user start ttyld.service".to_owned(),
                "systemctl --user restart ttyld.service".to_owned(),
            ]
        );
    }

    #[test]
    #[cfg(unix)]
    fn systemd_check_spots_an_older_copy_and_no_lingering() {
        let t = tempfile::tempdir().unwrap();
        let (env, log_file) = fake_systemd(t.path(), "no");
        let log = t.path().join("ttyld.log");
        let (old, new) = (Path::new("/old/ttyld"), Path::new("/new/ttyld"));
        install_agent(&env, old, &log, None).unwrap();
        assert_eq!(check_agent(&env, Some(new)).state, State::Problem);
        let c = check_agent(&env, Some(old));
        assert_eq!(c.state, State::Problem);
        assert!(c.detail.unwrap().contains("loginctl enable-linger"));
        // Headless setup reports lingering on its own row: the active
        // unit itself is fine.
        assert_eq!(check_agent_running(&env, Some(old)).state, State::Ok);
        assert_eq!(check_agent_running(&env, Some(new)).state, State::Problem);
        // Replacing it with another copy rewrites the unit.
        std::fs::remove_file(&log_file).unwrap();
        assert!(replace_ttyld(&env, Some(new), &log, None));
        assert_eq!(calls(&log_file)[0], "systemctl --user daemon-reload");
        assert!(std::fs::read_to_string(Manager::Systemd.file(t.path()))
            .unwrap()
            .contains("ExecStart=\"/new/ttyld\"\n"));
    }

    #[test]
    #[cfg(unix)]
    fn headless_linux_reports_lingering_and_its_fix() {
        use headless::{check_linger, host_checks, LINGER_FIX};
        let t = tempfile::tempdir().unwrap();
        let (env, log_file) = fake_systemd(t.path(), "no");
        let u = uid(&env).unwrap();
        // `ttyl setup --headless` installs, which asks for lingering; the
        // fake loginctl still says no (polkit refused), so the fix shows.
        install_agent(&env, Path::new("/x/ttyld"), &t.path().join("l"), None).unwrap();
        assert!(calls(&log_file).contains(&format!("loginctl enable-linger {u}")));
        let c = check_linger(&env);
        assert_eq!(c.state, State::Problem);
        assert_eq!(c.install.as_deref(), Some(LINGER_FIX));
        // Linux checks lingering only; automatic login is a Mac thing.
        let ids: Vec<String> = host_checks(&env, "me").into_iter().map(|c| c.id).collect();
        assert_eq!(ids, ["linger"]);

        let t = tempfile::tempdir().unwrap();
        let (env, _) = fake_systemd(t.path(), "yes");
        assert_eq!(check_linger(&env).state, State::Ok);
    }

    #[test]
    #[cfg(unix)]
    fn write_agent_only_writes() {
        let t = tempfile::tempdir().unwrap();
        let env = env_at(t.path());
        let file = write_agent(&env, Path::new("/x/ttyld"), &t.path().join("l")).unwrap();
        assert_eq!(file, agent_plist_path(t.path()));
        let text = std::fs::read_to_string(file).unwrap();
        assert_eq!(agent_program(&text).as_deref(), Some("/x/ttyld"));
    }

    #[test]
    #[cfg(unix)]
    fn systemd_refusals_reach_the_person() {
        let t = tempfile::tempdir().unwrap();
        exe(
            &t.path().join(".local/bin"),
            "systemctl",
            "echo 'Failed to connect to bus: No medium found' >&2; exit 1",
        );
        let env = Env {
            manager: Manager::Systemd,
            ..env_at(t.path())
        };
        let err = install_agent(&env, Path::new("/x/ttyld"), &t.path().join("l"), None);
        assert!(err.unwrap_err().contains("Failed to connect to bus"));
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
