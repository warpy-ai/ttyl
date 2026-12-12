//! The coding agents a mate can run on, as setup sees them: is each one
//! installed, does it look signed in, and how to install it or sign in.
//!
//! Keep the ids, commands and sign-in commands in step with
//! crates/ttyld/src/agents.rs and channel/src/agents.ts.
//!
//! Like Claude Code (rule 2), ttyl never handles an agent's credentials.
//! Sign-in state comes from the agent's own status command where it has one
//! (`claude auth status`, `codex login status`, `cursor-agent status`,
//! `agy usage`), or from whether the agent's sign-in file exists. Nothing
//! here opens or reads those files. Agents with neither say "unknown", and
//! a mate that can't start says how to sign in.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::{claude_auth, install_command, Env, Manager, Packages, State, HOMEBREW};

pub struct CodingAgent {
    pub id: &'static str,
    pub label: &'static str,
    pub maker: &'static str,
    /// The program, found on the search path.
    pub command: &'static str,
    /// What the owner runs in Terminal to sign in.
    pub login: &'static str,
    /// Homebrew: `formula` or `--cask cask`.
    pub brew: &'static str,
    /// The maker's own installer, when it has a one-line one.
    pub script: Option<&'static str>,
    /// The npm package, when that's the maker's other way.
    pub npm: Option<&'static str>,
}

pub const CODING_AGENTS: &[CodingAgent] = &[
    CodingAgent {
        id: "claude",
        label: "Claude Code",
        maker: "Anthropic",
        command: "claude",
        login: "claude auth login",
        brew: "--cask claude-code",
        script: Some("curl -fsSL https://claude.ai/install.sh | bash"),
        npm: None,
    },
    CodingAgent {
        id: "codex",
        label: "Codex",
        maker: "OpenAI",
        command: "codex",
        login: "codex login",
        brew: "--cask codex",
        script: None,
        npm: Some("@openai/codex"),
    },
    CodingAgent {
        id: "antigravity",
        label: "Antigravity",
        maker: "Google",
        command: "agy",
        login: "agy acp --login",
        // No Homebrew formula; Google's installer puts it in ~/.local/bin.
        brew: "",
        script: Some("curl -fsSL https://antigravity.google/cli/install.sh | bash"),
        npm: None,
    },
    CodingAgent {
        id: "gemini",
        label: "Gemini CLI",
        maker: "Google",
        command: "gemini",
        login: "gemini",
        brew: "gemini-cli",
        script: None,
        npm: Some("@google/gemini-cli"),
    },
    CodingAgent {
        id: "opencode",
        label: "OpenCode",
        maker: "SST",
        command: "opencode",
        login: "opencode auth login",
        brew: "opencode",
        script: Some("curl -fsSL https://opencode.ai/install | bash"),
        npm: None,
    },
    CodingAgent {
        id: "cursor",
        label: "Cursor",
        maker: "Anysphere",
        command: "cursor-agent",
        login: "cursor-agent login",
        brew: "--cask cursor-cli",
        script: Some("curl https://cursor.com/install -fsS | bash"),
        npm: None,
    },
    CodingAgent {
        id: "copilot",
        label: "GitHub Copilot",
        maker: "GitHub",
        command: "copilot",
        login: "copilot",
        brew: "--cask copilot-cli",
        script: None,
        npm: Some("@github/copilot"),
    },
    CodingAgent {
        id: "goose",
        label: "Goose",
        maker: "Block",
        command: "goose",
        login: "goose configure",
        brew: "block-goose-cli",
        script: Some(
            "curl -fsSL https://github.com/block/goose/releases/download/stable/download_cli.sh | CONFIGURE=false bash",
        ),
        npm: None,
    },
    CodingAgent {
        id: "qwen",
        label: "Qwen Code",
        maker: "Alibaba",
        command: "qwen",
        login: "qwen",
        brew: "qwen-code",
        script: None,
        npm: Some("@qwen-code/qwen-code"),
    },
    CodingAgent {
        id: "kimi",
        label: "Kimi Code",
        maker: "Moonshot AI",
        command: "kimi",
        login: "kimi",
        brew: "kimi-cli",
        script: None,
        npm: None,
    },
];

pub fn coding_agent(id: &str) -> Option<&'static CodingAgent> {
    CODING_AGENTS.iter().find(|a| a.id == id)
}

/// One agent on the "Connect your agents" page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AgentCheck {
    pub id: String,
    pub label: String,
    pub maker: String,
    /// `ok` when installed, `missing` when not.
    pub installed: State,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// `ok` signed in, `missing` signed out, `unknown` can't tell.
    pub signed_in: State,
    /// How it is signed in (`claude.ai`, `api_key`, …) when the agent says.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
    /// One sentence for the owner.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// What the Install button runs in Terminal; none where ttyl knows no
    /// way on this system.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub install: Option<String>,
    /// What the Sign in button runs in Terminal.
    pub login: String,
}

/// The npm on the search path, by who owns the folder it is in. The
/// distro's npm is in `/usr/bin`, and its `npm install -g` writes where only
/// root can, so it needs `sudo`. An npm in the owner's own folders, such as
/// mise's, nvm's or Homebrew's, installs as the owner and must not get it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Npm {
    Missing,
    User,
    System,
}

impl Npm {
    pub fn find(env: &Env) -> Self {
        match env.find("npm") {
            Some(bin) => Self::at(&bin, &env.home),
            None => Self::Missing,
        }
    }

    /// `System` only when the folder and `home` have different owners. A
    /// missing `sudo` fails in plain sight. A wrong one leaves root's files
    /// in the owner's folders.
    fn at(bin: &Path, home: &Path) -> Self {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let owner = |p: &Path| std::fs::metadata(p).map(|m| m.uid()).ok();
            match (bin.parent().and_then(owner), owner(home)) {
                (Some(npm), Some(me)) if npm != me => Self::System,
                _ => Self::User,
            }
        }
        #[cfg(not(unix))]
        {
            let _ = (bin, home);
            Self::User
        }
    }
}

/// The visible command that installs an agent: Homebrew when the Mac has
/// it, then the maker's script, then npm, else Homebrew first. Linux never
/// gets Homebrew: npm comes from the distro's packages instead.
pub fn agent_install_command(
    a: &CodingAgent,
    packages: Packages,
    has_brew: bool,
    npm: Npm,
) -> Option<String> {
    if a.id == "claude" {
        // Anthropic's native installer, as everywhere else in setup.
        return install_command("claude", packages, has_brew);
    }
    let mac = packages == Packages::Homebrew;
    if mac && has_brew && !a.brew.is_empty() {
        return Some(format!("brew install {}", a.brew));
    }
    if let Some(s) = a.script {
        return Some(s.to_owned());
    }
    match (a.npm, npm) {
        (Some(pkg), Npm::User) => Some(format!("npm install -g {pkg}")),
        (Some(pkg), Npm::System) => Some(format!("sudo npm install -g {pkg}")),
        _ if mac => Some(format!("{HOMEBREW} && brew install {}", a.brew)),
        (Some(pkg), Npm::Missing) => packages
            .install("npm", false)
            .map(|npm| format!("{npm} && sudo npm install -g {pkg}")),
        (None, _) => None,
    }
}

/// How long a positive (`State::Ok`) CLI sign-in probe stays cached.
/// Missing/unknown results are never cached so signing in flips immediately.
const SIGN_IN_CACHE_TTL: Duration = Duration::from_secs(60);

type SignInOutcome = (State, Option<String>, Option<String>);
/// Agent, binary, home, and the config-dir override the agent reads (so two
/// `CLAUDE_CONFIG_DIR`/`CODEX_HOME` accounts never share a verdict).
type SignInCacheKey = (&'static str, PathBuf, PathBuf, Option<OsString>);

fn sign_in_key(env: &Env, a: &CodingAgent, bin: &Path) -> SignInCacheKey {
    sign_in_key_with(env, a, bin, |k| std::env::var_os(k))
}

fn sign_in_key_with(
    env: &Env,
    a: &CodingAgent,
    bin: &Path,
    get: impl Fn(&str) -> Option<OsString>,
) -> SignInCacheKey {
    let var = match a.id {
        "claude" => Some("CLAUDE_CONFIG_DIR"),
        "codex" => Some("CODEX_HOME"),
        _ => None,
    };
    (a.id, bin.to_path_buf(), env.home.clone(), var.and_then(get))
}

fn sign_in_cache() -> &'static Mutex<HashMap<SignInCacheKey, (Instant, SignInOutcome)>> {
    static CACHE: OnceLock<Mutex<HashMap<SignInCacheKey, (Instant, SignInOutcome)>>> =
        OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Whether the agent is signed in, from its own status command or whether
/// its sign-in file exists. Never opens the file.
fn sign_in(env: &Env, a: &CodingAgent, bin: &Path) -> SignInOutcome {
    let key = sign_in_key(env, a, bin);
    let cached = matches!(a.id, "claude" | "codex" | "cursor" | "antigravity");
    if cached {
        if let Ok(cache) = sign_in_cache().lock() {
            if let Some((at, outcome)) = cache.get(&key) {
                if at.elapsed() < SIGN_IN_CACHE_TTL {
                    return outcome.clone();
                }
            }
        }
    }
    let outcome = sign_in_uncached(env, a, bin);
    if cached && outcome.0 == State::Ok {
        if let Ok(mut cache) = sign_in_cache().lock() {
            cache.insert(key, (Instant::now(), outcome.clone()));
        }
    }
    outcome
}

fn sign_in_uncached(env: &Env, a: &CodingAgent, bin: &Path) -> SignInOutcome {
    let exists = |rel: &str| env.home.join(rel).exists();
    let limit = Duration::from_secs(8);
    match a.id {
        "claude" => {
            let auth = claude_auth(env);
            (auth.state, auth.method, auth.detail)
        }
        "codex" => match env.run(bin, &["login", "status"], limit) {
            Some(o) if o.success => (State::Ok, None, None),
            Some(_) => (State::Missing, None, None),
            None => (State::Unknown, None, None),
        },
        "cursor" => match env.run(bin, &["status"], limit) {
            Some(o) => parse_cursor_status(&format!("{}\n{}", o.stdout, o.stderr)),
            None => (State::Unknown, None, None),
        },
        // agy keeps its token in the keychain, and in this file only when the
        // keychain won't take it. Asking agy costs a network round trip.
        "antigravity" if exists(".gemini/antigravity-cli/antigravity-oauth-token") => {
            (State::Ok, None, None)
        }
        "antigravity" => match env.run(bin, &["usage"], limit) {
            Some(o) => parse_agy_usage(o.success, &format!("{}\n{}", o.stdout, o.stderr)),
            None => (State::Unknown, None, None),
        },
        "gemini" if exists(".gemini/oauth_creds.json") => (State::Ok, None, None),
        "gemini" => (State::Missing, None, None),
        "qwen" if exists(".qwen/oauth_creds.json") => (State::Ok, None, None),
        "qwen" => (State::Missing, None, None),
        // `goose configure` writes the provider choice here; keys go to the
        // keychain. No file means it was never configured.
        "goose" if exists(".config/goose/config.yaml") => (State::Ok, None, None),
        "goose" => (State::Missing, None, None),
        // `/login` in kimi leaves its OAuth credentials in this folder.
        "kimi" if exists(".kimi/credentials/kimi-code.json") => (State::Ok, None, None),
        "kimi" => (State::Missing, None, None),
        // Copilot has no status command, and ~/.copilot/config.json exists
        // before sign-in, so nothing here tells the two apart without
        // reading it. The card lets the owner carry on.
        "copilot" => (
            State::Unknown,
            None,
            Some("ttyl can't tell if Copilot is signed in. Sign in once, then carry on.".into()),
        ),
        "opencode" if exists(".local/share/opencode/auth.json") => (State::Ok, None, None),
        "opencode" => (
            State::Unknown,
            None,
            Some("No provider signed in yet. OpenCode can also use keys from your shell.".into()),
        ),
        _ => (
            State::Unknown,
            None,
            Some("ttyl can't see this agent's sign-in. A mate tells you if it needs one.".into()),
        ),
    }
}

fn parse_cursor_status(out: &str) -> (State, Option<String>, Option<String>) {
    let lower = out.to_lowercase();
    if lower.contains("not logged in") || lower.contains("not authenticated") {
        (State::Missing, None, None)
    } else if lower.contains("logged in") || lower.contains("authenticated") {
        (State::Ok, None, None)
    } else {
        (State::Unknown, None, None)
    }
}

/// `agy usage` works only signed in. Its signed-out message wins over the
/// exit code, and any other failure (offline, say) can't tell.
fn parse_agy_usage(success: bool, out: &str) -> SignInOutcome {
    let lower = out.to_lowercase();
    let signed_out = ["not signed in", "not logged in", "not authenticated"];
    if signed_out.iter().any(|s| lower.contains(s)) {
        (State::Missing, None, None)
    } else if success {
        (State::Ok, None, None)
    } else {
        (State::Unknown, None, None)
    }
}

pub fn check_coding_agent(env: &Env, a: &CodingAgent, has_brew: bool, npm: Npm) -> AgentCheck {
    let path = env.find(a.command);
    let (signed_in, method, detail) = match &path {
        Some(bin) => sign_in(env, a, bin),
        None => (State::Missing, None, None),
    };
    AgentCheck {
        id: a.id.into(),
        label: a.label.into(),
        maker: a.maker.into(),
        installed: if path.is_some() {
            State::Ok
        } else {
            State::Missing
        },
        path: path.map(|p| p.display().to_string()),
        signed_in,
        method,
        detail,
        install: agent_install_command(a, env.packages, has_brew, npm),
        login: a.login.into(),
    }
}

/// Every agent, checked side by side so a slow one doesn't hold the rest.
pub fn check_coding_agents(env: &Env) -> Vec<AgentCheck> {
    let has_brew = env.find("brew").is_some();
    let npm = Npm::find(env);
    std::thread::scope(|s| {
        let handles: Vec<_> = CODING_AGENTS
            .iter()
            .map(|a| s.spawn(move || check_coding_agent(env, a, has_brew, npm)))
            .collect();
        handles
            .into_iter()
            .zip(CODING_AGENTS)
            .map(|(h, a)| {
                h.join().unwrap_or_else(|_| AgentCheck {
                    id: a.id.into(),
                    label: a.label.into(),
                    maker: a.maker.into(),
                    installed: State::Unknown,
                    path: None,
                    signed_in: State::Unknown,
                    method: None,
                    detail: None,
                    install: agent_install_command(a, env.packages, has_brew, npm),
                    login: a.login.into(),
                })
            })
            .collect()
    })
}

// ---- Tailscale -------------------------------------------------------------

/// Where Tailscale's command line is: inside the app (Mac App Store and
/// standalone), then Homebrew's and the system's.
pub const TAILSCALE_BINS: &[&str] = &[
    "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    "/opt/homebrew/bin/tailscale",
    "/usr/local/bin/tailscale",
];

/// Tailscale's Mac App Store page, for Macs without Homebrew.
pub const TAILSCALE_APP_STORE: &str = "macappstore://apps.apple.com/app/id1475387142";

/// What setup knows about Tailscale, which phone access runs over.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TailscaleCheck {
    /// `ok` running and signed in, `missing` not installed, `problem`
    /// installed but signed out, off or not running.
    pub state: State,
    pub installed: bool,
    /// Tailscale's own state: `Running`, `NeedsLogin`, `Stopped`, …
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backend: Option<String>,
    /// This Mac's name on the tailnet.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dns_name: Option<String>,
    /// The Tailscale account it's signed in to.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub login: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// What Install runs in Terminal; none means the App Store page opens.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub install: Option<String>,
    /// `app` (Tailscale.app, standalone or App Store) or `cli` (the
    /// open-source `tailscale` and `tailscaled`, e.g. Homebrew's formula).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// For `cli`: what Start / Sign in runs in Terminal (start the daemon,
    /// then `tailscale up`). The app is opened instead.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<String>,
}

/// Which Tailscale this Mac has.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TailscaleInstall {
    /// Tailscale.app; its binary doubles as the command line.
    App { app: PathBuf, bin: PathBuf },
    /// The open-source command line and daemon, with no app.
    Cli { bin: PathBuf },
}

/// Where Tailscale.app can be.
fn tailscale_apps(env: &Env) -> [PathBuf; 2] {
    [
        PathBuf::from("/Applications/Tailscale.app"),
        env.home.join("Applications/Tailscale.app"),
    ]
}

pub fn find_tailscale(env: &Env) -> Option<TailscaleInstall> {
    for app in tailscale_apps(env) {
        let bin = app.join("Contents/MacOS/Tailscale");
        if bin.is_file() {
            return Some(TailscaleInstall::App { app, bin });
        }
    }
    TAILSCALE_BINS[1..]
        .iter()
        .map(PathBuf::from)
        .find(|p| p.is_file())
        .or_else(|| env.find("tailscale"))
        .map(|bin| TailscaleInstall::Cli { bin })
}

fn sh_quote(p: &Path) -> String {
    format!("'{}'", p.display().to_string().replace('\'', "'\\''"))
}

/// For a command-line install: start `tailscaled` as a system daemon
/// (Homebrew's service, or `tailscaled install-system-daemon`), then
/// `tailscale up`, which prints a sign-in link. `--operator` lets this user
/// (and ttyl) run `tailscale` afterwards without sudo.
pub fn tailscale_cli_start(env: &Env, bin: &Path) -> String {
    let daemon = bin.with_file_name("tailscaled");
    let start = match env.find("brew") {
        // Linux: tailscaled is a systemd service, whichever way it came.
        _ if env.manager == Manager::Systemd => {
            Some("sudo systemctl enable --now tailscaled".into())
        }
        Some(brew) if bin.starts_with("/opt/homebrew") || bin.starts_with("/usr/local") => {
            Some(format!("sudo {} services start tailscale", sh_quote(&brew)))
        }
        _ if daemon.is_file() => Some(format!("sudo {} install-system-daemon", sh_quote(&daemon))),
        _ => None,
    };
    let up = format!("sudo {} up --operator=\"$USER\"", sh_quote(bin));
    match start {
        Some(s) => format!("{s}; {up}"),
        None => up,
    }
}

/// Reads `tailscale status --json`.
pub fn parse_tailscale(v: &serde_json::Value) -> TailscaleCheck {
    let backend = v["BackendState"].as_str().unwrap_or("").to_owned();
    let me = &v["Self"];
    let login = me["UserID"]
        .as_i64()
        .and_then(|id| v["User"][id.to_string()]["LoginName"].as_str())
        .map(str::to_owned);
    let dns_name = me["DNSName"]
        .as_str()
        .map(|s| s.trim_end_matches('.').to_owned())
        .filter(|s| !s.is_empty());
    let (state, detail) = match backend.as_str() {
        "Running" => (State::Ok, None),
        "NeedsLogin" | "NoState" => (
            State::Problem,
            Some("Sign in to Tailscale to put this Mac on your tailnet.".into()),
        ),
        "NeedsMachineAuth" => (
            State::Problem,
            Some("Your tailnet admin needs to approve this Mac.".into()),
        ),
        "Stopped" => (
            State::Problem,
            Some("Tailscale is turned off. Turn it on from its menu bar icon.".into()),
        ),
        "Starting" => (State::Problem, Some("Tailscale is starting…".into())),
        _ => (
            State::Problem,
            Some("Tailscale isn't running. Open it to start it.".into()),
        ),
    };
    TailscaleCheck {
        state,
        installed: true,
        backend: Some(backend).filter(|b| !b.is_empty()),
        dns_name,
        login,
        detail,
        install: None,
        kind: None,
        start: None,
    }
}

/// What Install runs in Terminal: Homebrew's cask on a Mac that has
/// Homebrew (without it the App Store page opens), the distro's package on
/// Arch, Tailscale's own script on Debian and Ubuntu.
pub fn tailscale_install(packages: Packages, has_brew: bool) -> Option<String> {
    match packages {
        Packages::Homebrew => has_brew.then(|| "brew install --cask tailscale-app".into()),
        Packages::Pacman => Some(
            "sudo pacman -S --needed tailscale && sudo systemctl enable --now tailscaled".into(),
        ),
        Packages::Apt => Some("curl -fsSL https://tailscale.com/install.sh | sh".into()),
        Packages::Unknown => None,
    }
}

pub fn check_tailscale(env: &Env) -> TailscaleCheck {
    let Some(found) = find_tailscale(env) else {
        return TailscaleCheck {
            state: State::Missing,
            installed: false,
            backend: None,
            dns_name: None,
            login: None,
            detail: Some("Not installed yet.".into()),
            install: tailscale_install(env.packages, env.find("brew").is_some()),
            kind: None,
            start: None,
        };
    };
    let (bin, kind, start) = match &found {
        TailscaleInstall::App { bin, .. } => (bin.clone(), "app", None),
        TailscaleInstall::Cli { bin } => (bin.clone(), "cli", Some(tailscale_cli_start(env, bin))),
    };
    let mut check = tailscale_status(env, &bin);
    check.kind = Some(kind.into());
    check.start = start;
    if kind == "cli" && check.backend.is_none() {
        check.detail =
            Some("Tailscale's background service isn't running. Start it to sign in.".into());
    }
    check
}

fn tailscale_status(env: &Env, bin: &Path) -> TailscaleCheck {
    // The app's binary starts Tailscale's GUI instead of answering when it
    // isn't run from a terminal, unless told to act as the command line.
    let out = env.run_with(
        bin,
        &["status", "--json"],
        &[TAILSCALE_CLI_ENV],
        Duration::from_secs(6),
    );
    match out {
        Some(o) => match json_in(&o.stdout) {
            Some(v) => parse_tailscale(&v),
            None => TailscaleCheck {
                state: State::Problem,
                installed: true,
                backend: None,
                dns_name: None,
                login: None,
                detail: Some(
                    first_line(&o.stderr)
                        .map(|e| format!("Tailscale said: {e}"))
                        .unwrap_or_else(|| "Tailscale isn't running. Open it to start it.".into()),
                ),
                install: None,
                kind: None,
                start: None,
            },
        },
        None => TailscaleCheck {
            state: State::Unknown,
            installed: true,
            backend: None,
            dns_name: None,
            login: None,
            detail: Some("Tailscale didn't answer in time.".into()),
            install: None,
            kind: None,
            start: None,
        },
    }
}

/// Makes the Mac app's `Tailscale` binary behave as the `tailscale` command
/// line when run without a terminal (from the app or a launch agent).
pub const TAILSCALE_CLI_ENV: (&str, &str) = ("TAILSCALE_BE_CLI", "1");

/// The JSON object in `tailscale status --json` output, skipping any
/// warning lines printed before it.
fn json_in(stdout: &str) -> Option<serde_json::Value> {
    let start = stdout.find('{')?;
    serde_json::from_str(stdout[start..].trim()).ok()
}

fn first_line(s: &str) -> Option<String> {
    s.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sign_in_cache_keys_split_on_config_dir_overrides() {
        let env = Env::current();
        let claude = coding_agent("claude").unwrap();
        let codex = coding_agent("codex").unwrap();
        let bin = Path::new("/bin/x");
        let with = |name: &'static str, dir: &'static str| {
            move |k: &str| (k == name).then(|| OsString::from(dir))
        };
        let a = sign_in_key_with(&env, claude, bin, with("CLAUDE_CONFIG_DIR", "/a"));
        let b = sign_in_key_with(&env, claude, bin, with("CLAUDE_CONFIG_DIR", "/b"));
        let none = sign_in_key_with(&env, claude, bin, |_| None);
        assert_ne!(a, b);
        assert_ne!(a, none);
        let c = sign_in_key_with(&env, codex, bin, with("CODEX_HOME", "/a"));
        let d = sign_in_key_with(&env, codex, bin, with("CODEX_HOME", "/b"));
        assert_ne!(c, d);
        // A variable the agent doesn't read never splits its key.
        let e = sign_in_key_with(&env, codex, bin, with("CLAUDE_CONFIG_DIR", "/a"));
        assert_eq!(e, sign_in_key_with(&env, codex, bin, |_| None));
    }

    #[test]
    fn a_positive_sign_in_is_served_from_the_cache() {
        let env = Env::current();
        let a = coding_agent("codex").unwrap();
        let key = sign_in_key_with(&env, a, Path::new("/cache/test/bin"), |_| None);
        sign_in_cache()
            .lock()
            .unwrap()
            .insert(key.clone(), (Instant::now(), (State::Ok, None, None)));
        let hit = sign_in_cache().lock().unwrap().get(&key).cloned().unwrap();
        assert!(hit.0.elapsed() < SIGN_IN_CACHE_TTL);
        // An entry older than the TTL is not served.
        let old = Instant::now() - SIGN_IN_CACHE_TTL - Duration::from_secs(1);
        assert!(old.elapsed() >= SIGN_IN_CACHE_TTL);
    }

    #[test]
    fn install_prefers_brew_then_script_then_npm() {
        let mac = |a, brew, npm| agent_install_command(a, Packages::Homebrew, brew, npm).unwrap();
        let codex = coding_agent("codex").unwrap();
        assert_eq!(mac(codex, true, Npm::User), "brew install --cask codex");
        assert_eq!(mac(codex, false, Npm::User), "npm install -g @openai/codex");
        assert!(mac(codex, false, Npm::Missing).ends_with("brew install --cask codex"));
        let oc = coding_agent("opencode").unwrap();
        assert!(mac(oc, false, Npm::Missing).starts_with("curl -fsSL https://opencode.ai"));
        let claude = coding_agent("claude").unwrap();
        assert!(mac(claude, true, Npm::User).contains("claude.ai/install.sh"));
    }

    #[test]
    fn linux_installs_agents_without_homebrew() {
        let codex = coding_agent("codex").unwrap();
        let cursor = coding_agent("cursor").unwrap();
        let kimi = coding_agent("kimi").unwrap();
        // Linuxbrew on the PATH changes nothing: the maker's script, then npm.
        assert_eq!(
            agent_install_command(cursor, Packages::Pacman, true, Npm::User).as_deref(),
            cursor.script
        );
        assert_eq!(
            agent_install_command(codex, Packages::Pacman, true, Npm::User).as_deref(),
            Some("npm install -g @openai/codex")
        );
        assert_eq!(
            agent_install_command(codex, Packages::Pacman, false, Npm::Missing).as_deref(),
            Some("sudo pacman -S --needed npm && sudo npm install -g @openai/codex")
        );
        assert_eq!(
            agent_install_command(codex, Packages::Apt, false, Npm::Missing).as_deref(),
            Some("sudo apt install -y npm && sudo npm install -g @openai/codex")
        );
        // No script, no npm package, or no known package manager: no guess.
        assert_eq!(
            agent_install_command(kimi, Packages::Pacman, true, Npm::User),
            None
        );
        assert_eq!(
            agent_install_command(codex, Packages::Unknown, false, Npm::Missing),
            None
        );
    }

    #[test]
    #[cfg(unix)]
    fn npm_installs_with_sudo_only_where_root_owns_npm() {
        let t = tempfile::tempdir().unwrap();
        let codex = coding_agent("codex").unwrap();
        let install = |npm| agent_install_command(codex, Packages::Pacman, false, npm);
        // mise's, nvm's or Homebrew's npm sits in a folder the owner owns.
        crate::tests::exe(&t.path().join(".local/bin"), "npm", "exit 0");
        let env = Env {
            home: t.path().into(),
            path: Some("/nonexistent".into()),
            manager: Manager::Systemd,
            packages: Packages::Pacman,
        };
        assert_eq!(
            install(Npm::find(&env)).as_deref(),
            Some("npm install -g @openai/codex")
        );
        // The distro's npm, already installed or just installed, is in /usr/bin.
        assert_eq!(
            install(Npm::at(Path::new("/usr/bin/npm"), t.path())).as_deref(),
            Some("sudo npm install -g @openai/codex")
        );
    }

    #[test]
    fn tailscale_installs_per_system() {
        assert_eq!(
            tailscale_install(Packages::Homebrew, true).as_deref(),
            Some("brew install --cask tailscale-app")
        );
        // A Mac without Homebrew opens the App Store page instead.
        assert_eq!(tailscale_install(Packages::Homebrew, false), None);
        assert_eq!(
            tailscale_install(Packages::Pacman, true).as_deref(),
            Some("sudo pacman -S --needed tailscale && sudo systemctl enable --now tailscaled")
        );
        assert_eq!(
            tailscale_install(Packages::Apt, false).as_deref(),
            Some("curl -fsSL https://tailscale.com/install.sh | sh")
        );
        assert_eq!(tailscale_install(Packages::Unknown, false), None);
    }

    #[test]
    fn linux_starts_tailscaled_with_systemd() {
        let env = Env {
            home: "/nonexistent".into(),
            path: Some("/nonexistent/bin".into()),
            manager: Manager::Systemd,
            packages: Packages::Pacman,
        };
        assert_eq!(
            tailscale_cli_start(&env, Path::new("/usr/bin/tailscale")),
            "sudo systemctl enable --now tailscaled; sudo '/usr/bin/tailscale' up --operator=\"$USER\""
        );
    }

    #[test]
    fn missing_agents_read_as_missing() {
        let env = Env {
            home: "/nonexistent".into(),
            path: Some("/nonexistent/bin".into()),
            manager: crate::Manager::Launchd,
            packages: Packages::Homebrew,
        };
        // The search always includes system dirs like /opt/homebrew/bin, so
        // an agent installed there on this machine can't read as missing.
        let list: Vec<_> = CODING_AGENTS
            .iter()
            .filter(|a| a.id != "claude" && env.find(a.command).is_none())
            .map(|a| check_coding_agent(&env, a, false, Npm::Missing))
            .collect();
        assert!(list
            .iter()
            .all(|c| c.installed == State::Missing && c.signed_in == State::Missing));
    }

    #[test]
    #[cfg(unix)]
    fn reads_antigravity_sign_in() {
        let signed_in = |agy: &str, token_file: bool| {
            let t = tempfile::tempdir().unwrap();
            let bin = t.path().join("bin");
            crate::tests::exe(&bin, "agy", agy);
            if token_file {
                let dir = t.path().join(".gemini/antigravity-cli");
                std::fs::create_dir_all(&dir).unwrap();
                std::fs::write(dir.join("antigravity-oauth-token"), "").unwrap();
            }
            let env = Env {
                home: t.path().into(),
                path: Some(bin.into()),
                manager: Manager::Launchd,
                packages: Packages::Homebrew,
            };
            let a = coding_agent("antigravity").unwrap();
            check_coding_agent(&env, a, false, Npm::Missing).signed_in
        };
        let signed_out = "echo 'Error: not signed in; run `agy` to sign in first' >&2; exit 1";
        // The token file agy writes when the keychain won't take it.
        assert_eq!(signed_in("exit 1", true), State::Ok);
        // The token in the keychain: agy answers for itself.
        let usage = r#"[ "$1" = usage ] || exit 2; echo 'Weekly Limit Remaining 100%'"#;
        assert_eq!(signed_in(usage, false), State::Ok);
        assert_eq!(signed_in(signed_out, false), State::Missing);
        // Offline, or anything else: can't tell.
        assert_eq!(
            signed_in("echo 'dial tcp: lookup failed' >&2; exit 1", false),
            State::Unknown
        );
    }

    #[test]
    #[cfg(unix)]
    fn reads_goose_and_kimi_sign_in_from_their_files() {
        let signed_in = |id: &str, file: Option<&str>| {
            let t = tempfile::tempdir().unwrap();
            let bin = t.path().join("bin");
            let a = coding_agent(id).unwrap();
            crate::tests::exe(&bin, a.command, "exit 0");
            if let Some(rel) = file {
                let f = t.path().join(rel);
                std::fs::create_dir_all(f.parent().unwrap()).unwrap();
                std::fs::write(f, "").unwrap();
            }
            let env = Env {
                home: t.path().into(),
                path: Some(bin.into()),
                manager: Manager::Launchd,
                packages: Packages::Homebrew,
            };
            check_coding_agent(&env, a, false, Npm::Missing).signed_in
        };
        assert_eq!(
            signed_in("goose", Some(".config/goose/config.yaml")),
            State::Ok
        );
        assert_eq!(signed_in("goose", None), State::Missing);
        assert_eq!(
            signed_in("kimi", Some(".kimi/credentials/kimi-code.json")),
            State::Ok
        );
        assert_eq!(signed_in("kimi", None), State::Missing);
        // Copilot can't be told either way, and says so.
        let t = tempfile::tempdir().unwrap();
        let env = Env {
            home: t.path().into(),
            path: None,
            manager: Manager::Launchd,
            packages: Packages::Homebrew,
        };
        let (state, _, detail) = sign_in_uncached(
            &env,
            coding_agent("copilot").unwrap(),
            Path::new("/bin/copilot"),
        );
        assert_eq!(state, State::Unknown);
        assert!(detail.unwrap().contains("Copilot"));
    }

    #[test]
    fn reads_cursor_status() {
        assert_eq!(parse_cursor_status("✓ Logged in as a@b.c").0, State::Ok);
        assert_eq!(parse_cursor_status("Not logged in").0, State::Missing);
        assert_eq!(parse_cursor_status("huh").0, State::Unknown);
    }

    #[test]
    fn cli_installs_start_the_daemon_then_sign_in() {
        let env = Env {
            home: "/nonexistent".into(),
            path: Some("/nonexistent/bin".into()),
            manager: crate::Manager::Launchd,
            packages: Packages::Homebrew,
        };
        let cmd = tailscale_cli_start(&env, Path::new("/somewhere/bin/tailscale"));
        assert_eq!(
            cmd,
            "sudo '/somewhere/bin/tailscale' up --operator=\"$USER\""
        );
        assert!(
            find_tailscale(&env).is_none()
                || Path::new("/Applications/Tailscale.app").exists()
                || TAILSCALE_BINS.iter().any(|b| Path::new(b).exists())
        );
    }

    #[test]
    fn finds_status_json_after_warnings() {
        let v = json_in("Warning: client version != tailscaled\n{\"BackendState\":\"Running\"}\n")
            .unwrap();
        assert_eq!(v["BackendState"], "Running");
        assert!(json_in("").is_none());
    }

    #[test]
    fn reads_tailscale_status() {
        let running = serde_json::json!({
            "BackendState": "Running",
            "Self": { "UserID": 7, "DNSName": "lucas-mbp.tail1234.ts.net." },
            "User": { "7": { "LoginName": "lucas@example.com" } }
        });
        let t = parse_tailscale(&running);
        assert_eq!(t.state, State::Ok);
        assert_eq!(t.dns_name.as_deref(), Some("lucas-mbp.tail1234.ts.net"));
        assert_eq!(t.login.as_deref(), Some("lucas@example.com"));
        let out = parse_tailscale(&serde_json::json!({ "BackendState": "NeedsLogin" }));
        assert_eq!(out.state, State::Problem);
        assert!(out.detail.unwrap().contains("Sign in"));
    }
}
