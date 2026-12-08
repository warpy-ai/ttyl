//! The Linux twin of the launchd agent: a systemd user unit that starts
//! ttyld and restarts it when it fails. With lingering on, the user's
//! services start at boot and outlive the last login, which is what a
//! headless machine needs.

use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::{first_line, stop_process, uid, Env, Output, NOT_RUNNING};

const UNIT: &str = "ttyld.service";

const NO_LINGER: &str =
    "Stops when you log out. `sudo loginctl enable-linger $USER` keeps it running.";

pub fn unit_path(home: &Path) -> PathBuf {
    home.join(".config/systemd/user").join(UNIT)
}

/// A quoted unit-file value: `%` starts a specifier, and quotes and
/// backslashes are C escapes.
fn quote(s: &str) -> String {
    let s = s
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('%', "%%");
    format!("\"{s}\"")
}

fn exec_start(program: &Path) -> String {
    // Only ExecStart expands `$VAR`.
    let program = quote(&program.display().to_string()).replace('$', "$$");
    format!("ExecStart={program}")
}

/// A user unit that keeps ttyld running, with a `PATH` that finds claude,
/// tmux and the other coding agents. `RestartSec` keeps a failing ttyld
/// under systemd's default start limit (5 in 10 s), so systemd keeps
/// retrying it the way launchd does. `KillMode=process` stops only ttyld,
/// so tmux sessions outlive a restart as they do under launchd; the agent
/// workers and the keep-awake lock end by themselves when ttyld goes.
pub fn unit(program: &Path, path_env: &str, claude: Option<&Path>, log: &Path) -> String {
    let mut env = format!("Environment={}\n", quote(&format!("PATH={path_env}")));
    if let Some(c) = claude {
        let var = format!("TTYL_CLAUDE={}", c.display());
        env.push_str(&format!("Environment={}\n", quote(&var)));
    }
    let log = log.display().to_string().replace('%', "%%");
    format!(
        "[Unit]
Description=ttyld, ttyl's background service

[Service]
{exec}
{env}Restart=on-failure
RestartSec=5
LimitNOFILE={nofile}:{hard}
KillMode=process
StandardOutput=append:{log}
StandardError=append:{log}

[Install]
WantedBy=default.target
",
        exec = exec_start(program),
        nofile = crate::OPEN_FILES,
        // A hard limit above it, so a worker that wants more can ask.
        hard = crate::OPEN_FILES * 8,
    )
}

/// Whether `unit` runs `program`.
pub fn runs(unit: &str, program: &Path) -> bool {
    let want = exec_start(program);
    unit.lines().any(|l| l == want)
}

fn systemctl(env: &Env, args: &[&str]) -> Option<Output> {
    let bin = env.find("systemctl")?;
    let args: Vec<&str> = ["--user"].iter().chain(args).copied().collect();
    env.run(&bin, &args, Duration::from_secs(15))
}

fn loginctl(env: &Env, args: &[&str]) -> Option<Output> {
    env.run(&env.find("loginctl")?, args, Duration::from_secs(15))
}

/// Whether the user's services run without a login session.
pub(crate) fn lingers(env: &Env) -> Option<bool> {
    let u = uid(env)?;
    let out = loginctl(env, &["show-user", &u, "--property=Linger", "--value"])?;
    crate::headless::parse_linger(&out.stdout)
}

/// Whether the unit is active and, with `linger`, keeps running after
/// logout.
pub(crate) fn up(env: &Env, linger: bool) -> Option<Result<(), &'static str>> {
    let out = systemctl(env, &["is-active", UNIT])?;
    if first_line(&out.stdout)? != "active" {
        return Some(Err(NOT_RUNNING));
    }
    if !linger {
        return Some(Ok(()));
    }
    Some(match lingers(env) {
        Some(false) => Err(NO_LINGER),
        _ => Ok(()),
    })
}

fn refused(what: &str, out: Option<Output>) -> String {
    match out {
        None => "systemctl isn't here or didn't answer; ttyl's service needs systemd".into(),
        Some(o) => format!(
            "systemctl couldn't {what}: {}",
            first_line(&o.stderr).unwrap_or_default()
        ),
    }
}

/// Picks up the unit just written and (re)starts it. `running` is a ttyld
/// started by hand: it holds the socket, so it is stopped first.
pub(crate) fn load(env: &Env, running: Option<u32>) -> Result<(), String> {
    match systemctl(env, &["daemon-reload"]) {
        Some(o) if o.success => {}
        out => return Err(refused("reload its units", out)),
    }
    // Stops the copy the unit ran before; harmless when there was none.
    let _ = systemctl(env, &["stop", UNIT]);
    if let Some(pid) = running {
        stop_process(env, pid);
    }
    match systemctl(env, &["enable", "--now", UNIT]) {
        Some(o) if o.success => {}
        out => return Err(refused("start the service", out)),
    }
    // Without lingering, systemd stops ttyld when the last session ends
    // (on a headless machine, when SSH disconnects). `check_agent` reports
    // it when this isn't allowed.
    if let Some(u) = uid(env) {
        let _ = loginctl(env, &["enable-linger", &u]);
    }
    Ok(())
}

pub(crate) fn start(env: &Env, restart: bool) -> bool {
    let verb = if restart { "restart" } else { "start" };
    systemctl(env, &[verb, UNIT]).is_some_and(|o| o.success)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_unit_raises_the_open_file_limit() {
        let u = unit(
            Path::new("/usr/bin/ttyld"),
            "/usr/bin",
            None,
            Path::new("/tmp/l"),
        );
        assert!(u.contains("\nLimitNOFILE=65536:524288\n"), "{u}");
        // In the [Service] section, before [Install].
        assert!(u.find("LimitNOFILE").unwrap() < u.find("[Install]").unwrap());
    }
}
