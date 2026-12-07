//! `ttyl setup --headless`: what a machine with no desktop session needs
//! so ttyld and its mates keep running (docs/HOSTS.md, "Pairing a host").
//!
//! - Linux: the systemd user unit runs ttyld, and lingering starts it at
//!   boot and keeps it up after the last SSH session ends.
//! - macOS: the launch agent runs ttyld in the owner's login session, so a
//!   Mac mini with no screen needs automatic login and no system sleep.
//!
//! Every check here only reads. Fixes that need root are printed for the
//! owner to run; ttyl never runs `sudo` itself.

use std::ffi::OsStr;
use std::path::Path;
use std::time::Duration;

use crate::{first_line, systemd, uid, AgentCheck, Check, Env, Manager, State, TailscaleCheck};

/// What turns lingering on when ttyl couldn't.
pub const LINGER_FIX: &str = "sudo loginctl enable-linger \"$USER\"";

/// What stops a Mac sleeping, and starts it again after a power cut.
pub const MAC_SLEEP_FIX: &str = "sudo pmset -a sleep 0 autorestart 1";

/// `systemctl --user` talks to the user's own systemd through
/// `$XDG_RUNTIME_DIR/bus`, which only a real login (SSH or the console)
/// sets up. `sudo -u`, `su` and cron don't, and systemctl then fails with
/// "Failed to connect to bus". Checked before anything is written, so the
/// owner gets the reason instead of systemd's error. `None` when there
/// is a session.
pub fn no_user_bus(runtime_dir: Option<&OsStr>) -> Option<Check> {
    match runtime_dir {
        Some(d) if Path::new(d).join("bus").exists() => None,
        _ => {
            let mut c = Check::new("session", State::Problem);
            c.detail = Some(
                "No systemd user session here (XDG_RUNTIME_DIR isn't set up). \
                 Log in as yourself over SSH or at the console, not with su or sudo -u, \
                 and run this again."
                    .into(),
            );
            Some(c)
        }
    }
}

/// `loginctl show-user … --property=Linger --value`.
pub fn parse_linger(stdout: &str) -> Option<bool> {
    match first_line(stdout)?.as_str() {
        "yes" => Some(true),
        "no" => Some(false),
        _ => None,
    }
}

/// Linux: lingering is on, so ttyld starts at boot with nobody logged in.
pub fn check_linger(env: &Env) -> Check {
    let mut c = Check::new("linger", State::Ok);
    match systemd::lingers(env) {
        Some(true) => c.detail = Some("ttyld starts at boot, with nobody logged in".into()),
        Some(false) => {
            c.state = State::Problem;
            c.detail =
                Some("Lingering is off: ttyld stops when your last SSH session ends.".into());
            c.install = Some(LINGER_FIX.into());
        }
        None => {
            c.state = State::Unknown;
            c.detail = Some("loginctl didn't say whether lingering is on.".into());
            c.install = Some(LINGER_FIX.into());
        }
    }
    c
}

/// `defaults read /Library/Preferences/com.apple.loginwindow autoLoginUser`:
/// the account the Mac logs in to at boot, when it does.
pub fn parse_auto_login(success: bool, stdout: &str) -> Option<String> {
    success.then(|| first_line(stdout)).flatten()
}

/// The `sleep` row of `pmset -g`: minutes before the system sleeps, 0 for
/// never. The row can carry a note, `sleep 0 (sleep prevented by …)`.
pub fn parse_pmset_sleep(stdout: &str) -> Option<u32> {
    stdout.lines().find_map(|l| {
        let mut words = l.split_whitespace();
        (words.next()? == "sleep")
            .then(|| words.next()?.parse().ok())
            .flatten()
    })
}

/// macOS: the Mac logs in to `me` by itself after a restart. FileVault
/// turns automatic login off, because the disk needs a password first.
pub fn auto_login_check(me: &str, auto: Option<&str>, filevault: bool) -> Check {
    let mut c = Check::new("login", State::Ok);
    match auto {
        Some(u) if u == me => c.detail = Some(format!("logs in as {u} after a restart")),
        other => {
            c.state = State::Problem;
            let who = match other {
                Some(u) => format!("logs in as {u}, not you,"),
                None => "doesn't log in by itself".into(),
            };
            let why = if filevault {
                " FileVault is on, which turns automatic login off; after a restart someone has to unlock the Mac."
            } else {
                " Turn on System Settings › Users & Groups › Automatically log in as."
            };
            c.detail = Some(format!(
                "This Mac {who} so ttyld waits for a login after every restart.{why}"
            ));
        }
    }
    c
}

/// macOS: the system never sleeps, so mates keep working with the lid shut
/// or no screen attached.
pub fn sleep_check(minutes: Option<u32>) -> Check {
    let mut c = Check::new("sleep", State::Ok);
    match minutes {
        Some(0) => c.detail = Some("never sleeps".into()),
        Some(m) => {
            c.state = State::Problem;
            c.detail = Some(format!(
                "Sleeps after {m} idle minutes, which stops every mate on it."
            ));
            c.install = Some(MAC_SLEEP_FIX.into());
        }
        None => {
            c.state = State::Unknown;
            c.detail = Some("pmset didn't say when this Mac sleeps.".into());
            c.install = Some(MAC_SLEEP_FIX.into());
        }
    }
    c
}

fn run(env: &Env, program: &str, args: &[&str]) -> Option<crate::Output> {
    env.run(Path::new(program), args, Duration::from_secs(10))
}

/// macOS: whether the owner has a login session (`gui/<uid>`) for the
/// launch agent to run in. Over SSH to a Mac nobody has logged in to,
/// there is none, and the agent loads at the next login instead.
pub fn mac_gui_session(env: &Env) -> Option<bool> {
    let u = uid(env)?;
    let out = run(env, "/bin/launchctl", &["print", &format!("gui/{u}")])?;
    Some(out.success)
}

/// macOS: automatic login and sleep.
pub fn mac_checks(env: &Env, me: &str) -> Vec<Check> {
    let auto = run(
        env,
        "/usr/bin/defaults",
        &[
            "read",
            "/Library/Preferences/com.apple.loginwindow",
            "autoLoginUser",
        ],
    )
    .and_then(|o| parse_auto_login(o.success, &o.stdout));
    let filevault = run(env, "/usr/bin/fdesetup", &["status"])
        .is_some_and(|o| o.stdout.contains("FileVault is On"));
    let sleep = run(env, "/usr/bin/pmset", &["-g"]).and_then(|o| parse_pmset_sleep(&o.stdout));
    vec![
        auto_login_check(me, auto.as_deref(), filevault),
        sleep_check(sleep),
    ]
}

/// What the host itself needs beyond the service: lingering on Linux,
/// automatic login and no sleep on macOS.
pub fn host_checks(env: &Env, me: &str) -> Vec<Check> {
    match env.manager {
        Manager::Systemd => vec![check_linger(env)],
        Manager::Launchd => mac_checks(env, me),
    }
}

/// One row for every coding agent: which are ready to run mates, and how
/// to sign in to the ones that aren't. A host with none signed in can't
/// run a mate.
pub fn agents_check(agents: &[AgentCheck]) -> Check {
    let ready: Vec<&str> = agents
        .iter()
        .filter(|a| a.installed == State::Ok && a.signed_in == State::Ok)
        .map(|a| a.label.as_str())
        .collect();
    let signed_out: Vec<&AgentCheck> = agents
        .iter()
        .filter(|a| a.installed == State::Ok && a.signed_in == State::Missing)
        .collect();
    let mut c = Check::new("agents", State::Ok);
    // Sign-in opens a browser link; over SSH the agent prints it.
    c.install = signed_out.first().map(|a| a.login.clone());
    let (state, detail) = if !ready.is_empty() {
        let mut d = format!("ready: {}", ready.join(", "));
        if !signed_out.is_empty() {
            let names: Vec<&str> = signed_out.iter().map(|a| a.label.as_str()).collect();
            d.push_str(&format!("; signed out: {}", names.join(", ")));
        }
        (State::Ok, d)
    } else if !signed_out.is_empty() {
        (
            State::Problem,
            "No coding agent is signed in, so no mate can start here.".into(),
        )
    } else if let Some(a) = agents.iter().find(|a| a.installed == State::Ok) {
        // Installed, but its sign-in can't be checked from here.
        (
            State::Unknown,
            format!(
                "{} is installed; check it's signed in by running it once.",
                a.label
            ),
        )
    } else {
        (
            State::Missing,
            "No coding agent is installed. `ttyl doctor` shows how to install Claude Code.".into(),
        )
    };
    c.state = state;
    c.detail = Some(detail);
    c
}

/// Whether Tailscale is up, signed in, and so ready for the tailnet
/// listener; with the fix when it isn't.
pub fn tailnet_check(t: &TailscaleCheck) -> Check {
    let mut c = Check::new("tailnet", t.state);
    c.detail = match (&t.dns_name, &t.login) {
        (Some(n), Some(l)) if t.state == State::Ok => Some(format!("{n} ({l})")),
        _ => t.detail.clone(),
    };
    c.install = match t.state {
        State::Ok => None,
        State::Missing => t.install.clone(),
        _ => t.start.clone(),
    };
    c
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linger_reads_loginctl() {
        assert_eq!(parse_linger("yes\n"), Some(true));
        assert_eq!(parse_linger("no\n"), Some(false));
        assert_eq!(parse_linger(""), None);
        assert_eq!(parse_linger("Failed to get user: …"), None);
    }

    #[test]
    #[cfg(unix)]
    fn a_session_without_a_user_bus_is_turned_back_before_anything_is_written() {
        let t = tempfile::tempdir().unwrap();
        let c = no_user_bus(None).unwrap();
        assert_eq!(c.state, State::Problem);
        assert!(c.detail.unwrap().contains("not with su or sudo -u"));
        // XDG_RUNTIME_DIR set, but no bus in it: `su` keeps the old one.
        assert!(no_user_bus(Some(t.path().as_os_str())).is_some());
        std::fs::write(t.path().join("bus"), "").unwrap();
        assert!(no_user_bus(Some(t.path().as_os_str())).is_none());
    }

    #[test]
    fn pmset_sleep_is_read_with_or_without_a_note() {
        let laptop = "System-wide power settings:\nCurrently in use:\n standby              1\n disksleep            10\n sleep                0 (sleep prevented by caffeinate)\n displaysleep         10\n";
        assert_eq!(parse_pmset_sleep(laptop), Some(0));
        assert_eq!(parse_pmset_sleep(" sleep 1\n"), Some(1));
        // `displaysleep` and `disksleep` aren't the system's sleep.
        assert_eq!(parse_pmset_sleep(" displaysleep 10\n disksleep 10\n"), None);
    }

    #[test]
    fn sleep_needs_to_be_never() {
        assert_eq!(sleep_check(Some(0)).state, State::Ok);
        let c = sleep_check(Some(1));
        assert_eq!(c.state, State::Problem);
        assert_eq!(c.install.as_deref(), Some(MAC_SLEEP_FIX));
        assert_eq!(sleep_check(None).state, State::Unknown);
    }

    #[test]
    fn auto_login_must_be_the_owner_and_filevault_is_explained() {
        assert_eq!(parse_auto_login(true, "lucas\n").as_deref(), Some("lucas"));
        assert_eq!(parse_auto_login(false, "does not exist"), None);
        assert_eq!(
            auto_login_check("lucas", Some("lucas"), false).state,
            State::Ok
        );
        let other = auto_login_check("lucas", Some("guest"), false);
        assert_eq!(other.state, State::Problem);
        assert!(other.detail.unwrap().contains("logs in as guest, not you"));
        let off = auto_login_check("lucas", None, false).detail.unwrap();
        assert!(off.contains("Automatically log in as"));
        let fv = auto_login_check("lucas", None, true).detail.unwrap();
        assert!(fv.contains("FileVault is on"));
    }

    fn agent(id: &str, installed: State, signed_in: State) -> AgentCheck {
        AgentCheck {
            id: id.into(),
            label: id.into(),
            maker: String::new(),
            installed,
            path: None,
            signed_in,
            method: None,
            detail: None,
            install: None,
            login: format!("{id} login"),
        }
    }

    #[test]
    fn agents_need_one_signed_in_and_say_how_to_sign_in_the_rest() {
        use State::*;
        let none = agents_check(&[agent("claude", Missing, Missing)]);
        assert_eq!(none.state, Missing);
        assert!(none.install.is_none());

        let out = agents_check(&[
            agent("claude", Ok, Missing),
            agent("codex", Missing, Missing),
        ]);
        assert_eq!(out.state, Problem);
        assert_eq!(out.install.as_deref(), Some("claude login"));

        let some = agents_check(&[agent("claude", Ok, Ok), agent("codex", Ok, Missing)]);
        assert_eq!(some.state, Ok);
        assert_eq!(
            some.detail.as_deref(),
            Some("ready: claude; signed out: codex")
        );
        assert_eq!(some.install.as_deref(), Some("codex login"));

        // Can't tell (an agent with no status command) isn't signed out.
        let unknown = agents_check(&[agent("claude", Ok, Ok), agent("goose", Ok, Unknown)]);
        assert_eq!(unknown.detail.as_deref(), Some("ready: claude"));
        assert!(unknown.install.is_none());
        // Installed with nothing to ask: not reported as missing.
        let only = agents_check(&[agent("goose", Ok, Unknown)]);
        assert_eq!(only.state, Unknown);
        assert!(only.detail.unwrap().starts_with("goose is installed"));
    }

    fn tailscale(state: State) -> TailscaleCheck {
        TailscaleCheck {
            state,
            installed: state != State::Missing,
            backend: None,
            dns_name: Some("box.tail1.ts.net".into()),
            login: Some("me@example.com".into()),
            detail: Some("Sign in to Tailscale.".into()),
            install: Some("curl -fsSL https://tailscale.com/install.sh | sh".into()),
            kind: Some("cli".into()),
            start: Some("sudo systemctl enable --now tailscaled; sudo tailscale up".into()),
        }
    }

    #[test]
    fn tailnet_shows_the_name_or_the_next_command() {
        let ok = tailnet_check(&tailscale(State::Ok));
        assert_eq!(
            ok.detail.as_deref(),
            Some("box.tail1.ts.net (me@example.com)")
        );
        assert!(ok.install.is_none());
        let missing = tailnet_check(&tailscale(State::Missing));
        assert!(missing.install.unwrap().contains("install.sh"));
        let out = tailnet_check(&tailscale(State::Problem));
        assert_eq!(out.detail.as_deref(), Some("Sign in to Tailscale."));
        assert!(out.install.unwrap().contains("tailscale up"));
    }
}
