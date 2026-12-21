//! Deterministic edge guards (#563). The `guard:` of a crew map edge is
//! checked by ttyld before a run enters the next stage, and a handoff whose
//! guard fails is refused with the reason, so the sender can fix it and try
//! again.
//!
//! A guard is a comma-separated list of these checks, all of which must hold:
//!
//! - `pr_open`: the work has an open (not draft, not merged) pull request.
//! - `ci_green`: every check of that pull request passed.
//! - `needs_done`: every other task of the run completed.
//! - `cmd: <command>`: a shell command, run in the sender's working folder,
//!   that exits 0. It takes the rest of the line, commas included.
//!
//! The pull-request checks ask `gh` in the sender's folder and in each git
//! folder just below it (a workspace is a folder of worktrees), for the pull
//! request of the branch each is on. Any other text in `guard:` stays what it
//! was in Crew 1: prose for the people reading the map, not enforced.
//!
//! Only a workspace with Crew on has stages, so this ships dark.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use rusqlite::Connection;

/// How long one external command may run.
pub(super) const CHECK_TIMEOUT: Duration = Duration::from_secs(30);

/// How long all the external checks of one handoff may take together: under
/// the channel's 120 s wait for the answer.
pub(super) const TOTAL_TIMEOUT: Duration = Duration::from_secs(90);

/// The time a command started now may take before `deadline`.
pub(super) fn budget(deadline: Instant) -> Duration {
    CHECK_TIMEOUT.min(deadline.saturating_duration_since(Instant::now()))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Guard {
    PrOpen,
    CiGreen,
    NeedsDone,
    Cmd(String),
}

impl Guard {
    /// What the map names it.
    pub(super) fn name(&self) -> String {
        match self {
            Self::PrOpen => "pr_open".into(),
            Self::CiGreen => "ci_green".into(),
            Self::NeedsDone => "needs_done".into(),
            Self::Cmd(c) => format!("cmd: {c}"),
        }
    }
}

/// The checks `text` names; prose yields none.
pub(super) fn parse(text: &str) -> Vec<Guard> {
    let text = text.trim();
    if let Some(rest) = text.strip_prefix("cmd:") {
        let c = rest.trim();
        return if c.is_empty() {
            vec![]
        } else {
            vec![Guard::Cmd(c.to_owned())]
        };
    }
    let mut out = vec![];
    for part in text.split(',') {
        let part = part.trim();
        if let Some(rest) = part.strip_prefix("cmd:") {
            // A command takes the rest of the line.
            let at = text.find(part).unwrap_or(0) + 4;
            let c = text[at..].trim();
            if !c.is_empty() && !rest.trim().is_empty() {
                out.push(Guard::Cmd(c.to_owned()));
            }
            break;
        }
        let g = match part {
            "pr_open" => Guard::PrOpen,
            "ci_green" => Guard::CiGreen,
            "needs_done" => Guard::NeedsDone,
            _ => continue,
        };
        if !out.contains(&g) {
            out.push(g);
        }
    }
    out
}

/// `needs_done`: every task of `run` but `own` (the one the sender holds)
/// completed. The error says which one is not.
pub(super) fn needs_done(db: &Connection, run: &str, own: Option<&str>) -> Result<(), String> {
    let mut stmt = db
        .prepare(
            "SELECT id, stage, state FROM crew_tasks
             WHERE run = ?1 AND state != 'completed' AND (?2 IS NULL OR id != ?2)
             ORDER BY created_at, rowid",
        )
        .map_err(|e| e.to_string())?;
    let open: Vec<(String, String, String)> = stmt
        .query_map(rusqlite::params![run, own], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();
    if open.is_empty() {
        return Ok(());
    }
    let list: Vec<String> = open
        .iter()
        .take(5)
        .map(|(id, stage, state)| format!("{id} ({stage}) is {state}"))
        .collect();
    let more = open.len().saturating_sub(5);
    Err(format!(
        "{}{}",
        list.join(", "),
        if more > 0 {
            format!(" and {more} more")
        } else {
            String::new()
        }
    ))
}

/// The folders to ask `gh` in: `cwd` and its git folders one level down.
fn repos_in(cwd: &Path) -> Vec<PathBuf> {
    let mut out = vec![];
    if cwd.join(".git").exists() {
        out.push(cwd.to_owned());
    }
    if let Ok(rd) = std::fs::read_dir(cwd) {
        let mut subs: Vec<PathBuf> = rd
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.join(".git").exists())
            .collect();
        subs.sort();
        out.extend(subs);
    }
    out
}

/// Runs `cmd` to its end or `timeout`: its exit code (`None` when it was
/// killed or never started) and what it printed.
pub(super) fn run(mut cmd: Command, timeout: Duration) -> (Option<i32>, String) {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let Ok(mut child) = cmd.spawn() else {
        return (None, "could not start".into());
    };
    // Drain both pipes while the child runs: a full pipe (64 KB) would
    // block it, and look like a timeout.
    let drain = |p: Option<Box<dyn Read + Send>>| {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            if let Some(mut p) = p {
                let _ = p.by_ref().take(1 << 20).read_to_end(&mut buf);
                let _ = std::io::copy(&mut p, &mut std::io::sink());
            }
            let _ = tx.send(buf);
        });
        rx
    };
    let out = drain(child.stdout.take().map(|p| Box::new(p) as _));
    let err = drain(child.stderr.take().map(|p| Box::new(p) as _));
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) if started.elapsed() < timeout => {
                std::thread::sleep(Duration::from_millis(25));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return (None, format!("timed out after {}s", timeout.as_secs()));
            }
        }
    };
    let mut text =
        String::from_utf8_lossy(&out.recv_timeout(Duration::from_secs(2)).unwrap_or_default())
            .into_owned();
    text.push_str(&String::from_utf8_lossy(
        &err.recv_timeout(Duration::from_secs(2)).unwrap_or_default(),
    ));
    (status.code(), text.trim().to_owned())
}

fn gh(bin: &Path, dir: &Path, args: &[&str], deadline: Instant) -> (Option<i32>, String) {
    let mut c = Command::new(bin);
    c.args(args).current_dir(dir);
    run(c, budget(deadline))
}

/// The state of the pull request of the branch checked out in `dir`:
/// `Ok(None)` when it has none.
fn pr_of(bin: &Path, dir: &Path, deadline: Instant) -> Result<Option<(String, bool)>, String> {
    let (code, out) = gh(
        bin,
        dir,
        &[
            "pr",
            "view",
            "--json",
            "state,isDraft,url",
            "-q",
            ".state + \" \" + (.isDraft|tostring) + \" \" + .url",
        ],
        deadline,
    );
    match code {
        Some(0) => {
            let mut p = out.split_whitespace();
            let state = p.next().unwrap_or("").to_owned();
            let draft = p.next() == Some("true");
            Ok(Some((state, draft)))
        }
        // `gh pr view` exits 1 with "no pull requests found" for a branch
        // without one; any other failure is a failure to check.
        Some(1) if out.contains("no pull requests found") => Ok(None),
        _ => Err(format!("`gh pr view` failed in {}: {out}", dir.display())),
    }
}

fn pr_open(gh_bin: Option<&Path>, cwd: &Path, deadline: Instant) -> Result<(), String> {
    let bin = gh_bin.ok_or("`gh` is not installed, so the pull request can't be checked")?;
    let mut seen = vec![];
    let mut broken = vec![];
    for dir in repos_in(cwd) {
        // A folder `gh` can't read (detached HEAD, no GitHub remote) must not
        // fail a sibling that has its pull request.
        let pr = match pr_of(bin, &dir, deadline) {
            Ok(pr) => pr,
            Err(e) => {
                broken.push(e);
                continue;
            }
        };
        match pr {
            Some((state, draft)) if state == "OPEN" && !draft => return Ok(()),
            Some((state, draft)) => seen.push(format!(
                "{}: {}",
                dir.display(),
                if draft {
                    "draft".into()
                } else {
                    state.to_lowercase()
                }
            )),
            None => {}
        }
    }
    Err(if seen.is_empty() && !broken.is_empty() {
        format!("the pull request couldn't be read: {}", broken.join("; "))
    } else if seen.is_empty() {
        format!(
            "no pull request is open for the branch in {} (open one, then hand off)",
            cwd.display()
        )
    } else {
        format!("the pull request is not open: {}", seen.join(", "))
    })
}

fn ci_green(gh_bin: Option<&Path>, cwd: &Path, deadline: Instant) -> Result<(), String> {
    let bin = gh_bin.ok_or("`gh` is not installed, so the checks can't be read")?;
    let mut checked = 0;
    let mut broken = vec![];
    for dir in repos_in(cwd) {
        match pr_of(bin, &dir, deadline) {
            Ok(Some(_)) => {}
            Ok(None) => continue,
            Err(e) => {
                broken.push(e);
                continue;
            }
        }
        checked += 1;
        // 0 = all passed, 8 = some pending, 1 = some failed.
        let (code, out) = gh(bin, &dir, &["pr", "checks"], deadline);
        match code {
            Some(0) => {}
            Some(8) => {
                return Err(format!("checks are still running on {}", dir.display()));
            }
            Some(1) => {
                let failed: Vec<&str> = out
                    .lines()
                    .filter(|l| l.contains("fail"))
                    .map(str::trim)
                    .take(3)
                    .collect();
                return Err(format!(
                    "checks failed on {}{}",
                    dir.display(),
                    if failed.is_empty() {
                        String::new()
                    } else {
                        format!(": {}", failed.join("; "))
                    }
                ));
            }
            _ => return Err(format!("`gh pr checks` failed in {}: {out}", dir.display())),
        }
    }
    if checked == 0 && !broken.is_empty() {
        return Err(format!(
            "the pull request couldn't be read: {}",
            broken.join("; ")
        ));
    }
    if checked == 0 {
        return Err(format!(
            "no pull request to read checks from in {}",
            cwd.display()
        ));
    }
    Ok(())
}

fn command(cmd: &str, cwd: &Path, deadline: Instant) -> Result<(), String> {
    let mut c = Command::new("sh");
    c.arg("-c").arg(cmd).current_dir(cwd);
    match run(c, budget(deadline)) {
        (Some(0), _) => Ok(()),
        (Some(code), out) => Err(format!(
            "`{cmd}` exited {code}{}",
            if out.is_empty() {
                String::new()
            } else {
                format!(": {}", super::truncate(&out, 300))
            }
        )),
        (None, why) => Err(format!("`{cmd}`: {why}")),
    }
}

/// Runs the checks of `guards` that need the sender's folder (all but
/// `needs_done`, which the caller read from the database). The first that
/// fails answers with its reason.
pub(super) fn run_external(
    guards: &[Guard],
    cwd: Option<&Path>,
    gh_bin: Option<&Path>,
) -> Result<(), (Guard, String)> {
    let deadline = Instant::now() + TOTAL_TIMEOUT;
    for g in guards {
        if matches!(g, Guard::NeedsDone) {
            continue;
        }
        let Some(cwd) = cwd.filter(|c| c.is_dir()) else {
            return Err((
                g.clone(),
                "your working folder is unknown to ttyld (restart your session)".into(),
            ));
        };
        let r = match g {
            Guard::PrOpen => pr_open(gh_bin, cwd, deadline),
            Guard::CiGreen => ci_green(gh_bin, cwd, deadline),
            Guard::Cmd(c) => command(c, cwd, deadline),
            Guard::NeedsDone => Ok(()),
        };
        r.map_err(|why| (g.clone(), why))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_reads_keywords_commands_and_leaves_prose() {
        assert_eq!(
            parse("pr_open, ci_green"),
            vec![Guard::PrOpen, Guard::CiGreen]
        );
        assert_eq!(parse(" needs_done "), vec![Guard::NeedsDone]);
        assert_eq!(
            parse("cmd: test -f a, b"),
            vec![Guard::Cmd("test -f a, b".into())]
        );
        assert_eq!(
            parse("pr_open, cmd: make check, now"),
            vec![Guard::PrOpen, Guard::Cmd("make check, now".into())]
        );
        assert!(parse("the spec names the files").is_empty());
        assert!(parse("cmd:").is_empty());
        assert_eq!(parse("pr_open, pr_open"), vec![Guard::PrOpen]);
    }
}
