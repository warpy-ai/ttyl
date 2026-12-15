//! Moving a mate to another agent (docs/SPEC.md, "Switching agents"). The
//! new agent starts a fresh conversation, so besides the last messages it
//! gets a brief: what the old agent ran and changed (the worker's tool
//! journal, `tools.jsonl` in the mate's SDK folder), the state of its
//! checkouts, and the pull requests it opened.

use super::*;

/// Tool lines carried over, newest last.
const TOOL_LINES: usize = 40;
/// `git status` lines per checkout.
const STATUS_LINES: usize = 25;

impl Core {
    pub(super) fn switch_agent(&self, id: &str, from: &str, to: &str) -> Result<MateView> {
        let (spec, prs) = {
            let inner = self.lock();
            let l = open_live(&inner, id)?;
            (
                self.prepare_launch(&inner, &l.rec)?,
                Self::prs_of(&inner, id),
            )
        };
        // git can take a moment: not under the lock.
        let brief = brief(from, to, None, &spec.sdk_home, &spec, &prs);
        Self::audit(
            &self.lock(),
            "mate_switch_agent",
            Some(id),
            &format!("{from} → {to}"),
        );
        self.restart_with(id, |_, _| Ok(Context::Replay { brief: Some(brief) }))
    }
}

/// The brief for a conversation that ran on agent `from` and goes on with
/// agent `to`, in `spec`'s folders. `by` is the mate the owner took the
/// session from, when it isn't this one; `sdk_home` is the SDK folder of
/// whichever mate ran it, whose tool journal it quotes, and `prs` the pull
/// requests that mate linked.
pub(super) fn brief(
    from: &str,
    to: &str,
    by: Option<&str>,
    sdk_home: &Path,
    spec: &crate::engine::LaunchSpec,
    prs: &[ttyl_api::api::PrLink],
) -> String {
    let mut out = match by {
        None => format!(
            "The owner moved you from {from} to {to}. You are the same mate, carrying on the \
             same work in the same folders, but {to} starts without {from}'s memory of this \
             conversation. Here is what {from} did, so you can pick up where it left off. \
             Don't reply to this."
        ),
        Some(by) => format!(
            "The owner gave you this session from {by}, who worked in it on {from}. You carry \
             it on with {to}, which starts without {from}'s memory of this conversation. Here \
             is what {by} did, so you can pick up where it left off. Don't reply to this."
        ),
    };
    let who = by.unwrap_or(from);
    let tools = tool_lines(&sdk_home.join("tools.jsonl"), TOOL_LINES);
    if !tools.is_empty() {
        out.push_str(&format!("\n\nWhat {who} ran and changed, oldest first:\n"));
        for t in tools {
            out.push_str(&format!("- {t}\n"));
        }
    }
    push_checkouts(&mut out, launch_dirs(spec));
    if !prs.is_empty() {
        match by {
            None => out.push_str("\n\nPull requests you linked:\n"),
            Some(by) => out.push_str(&format!("\n\nPull requests {by} linked:\n")),
        }
        for p in prs {
            out.push_str(&format!(
                "- {}#{} ({}){}\n",
                p.repo,
                p.number,
                p.state.as_str(),
                p.title
                    .as_deref()
                    .map(|t| format!(": {t}"))
                    .unwrap_or_default()
            ));
        }
    }
    out.trim_end().to_owned()
}

/// The brief for a session that ran on agent `from` outside ttyl, in
/// `folder`, and goes on in `spec`'s folders (docs/PROJECTS-PHASE-5.md,
/// 5.4): whether ttyl `kept` its messages, where that folder stands now or
/// that it is gone, then where the mate works when that is somewhere else.
/// There is no tool journal.
pub(super) fn imported_brief(
    from: &str,
    folder: &Path,
    kept: bool,
    spec: &crate::engine::LaunchSpec,
) -> String {
    let there = folder.is_dir();
    let mut out = format!(
        "This session ran in {from}, outside ttyl, in {}{}. ttyl {} its messages{}. Don't reply \
         to this.",
        folder.display(),
        if there { "" } else { ", which is gone now" },
        if kept { "kept" } else { "couldn't read" },
        if there {
            "; here is where the folder stands now"
        } else {
            ""
        },
    );
    let real = |p: &Path| super::scan::real_path(p).unwrap_or_else(|| p.to_path_buf());
    let mut dirs = vec![folder.to_path_buf()];
    for d in launch_dirs(spec) {
        if !dirs.iter().any(|x| real(x) == real(&d)) {
            dirs.push(d);
        }
    }
    push_checkouts(&mut out, dirs);
    out.trim_end().to_owned()
}

/// Where a mate launched with `spec` works: its folder, then its worktrees.
fn launch_dirs(spec: &crate::engine::LaunchSpec) -> Vec<PathBuf> {
    let mut dirs = vec![spec.cwd.clone()];
    for repo in &spec.repos {
        let w = factory::worktree_path(&spec.workspace, &spec.repos, repo);
        if !dirs.contains(&w) {
            dirs.push(w);
        }
    }
    dirs
}

/// Each checkout's state among `dirs`, under its folder's name.
fn push_checkouts(out: &mut String, dirs: Vec<PathBuf>) {
    for dir in dirs {
        if let Some(state) = git_state(&dir) {
            out.push_str(&format!("\n\nIn {}:\n{state}", dir.display()));
        }
    }
}

/// The last `n` lines of the worker's tool journal.
fn tool_lines(file: &Path, n: usize) -> Vec<String> {
    let Ok(raw) = std::fs::read_to_string(file) else {
        return Vec::new();
    };
    let lines: Vec<String> = raw
        .lines()
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
        .filter_map(|v| v["line"].as_str().map(|s| truncate(s, 200)))
        .collect();
    let skip = lines.len().saturating_sub(n);
    lines.into_iter().skip(skip).collect()
}

/// Branch, uncommitted changes and recent commits of a checkout; `None`
/// when it isn't one.
fn git_state(dir: &Path) -> Option<String> {
    let run = |args: &[&str]| -> Option<String> {
        let o = factory::git_in(dir, args).ok()?;
        o.status
            .success()
            .then(|| String::from_utf8_lossy(&o.stdout).trim_end().to_owned())
    };
    let branch = run(&["rev-parse", "--abbrev-ref", "HEAD"])?;
    let mut out = format!("Branch: {branch}\n");
    let status = run(&["status", "--short"]).unwrap_or_default();
    if status.is_empty() {
        out.push_str("No uncommitted changes.\n");
    } else {
        let lines: Vec<&str> = status.lines().collect();
        out.push_str("Uncommitted changes (git status --short):\n");
        for l in lines.iter().take(STATUS_LINES) {
            out.push_str(&format!("  {l}\n"));
        }
        if lines.len() > STATUS_LINES {
            out.push_str(&format!("  … and {} more\n", lines.len() - STATUS_LINES));
        }
    }
    if let Some(log) = run(&["log", "--oneline", "-5"]).filter(|l| !l.is_empty()) {
        out.push_str("Recent commits:\n");
        for l in log.lines() {
            out.push_str(&format!("  {l}\n"));
        }
    }
    Some(out.trim_end().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(dir: &Path, args: &[&str]) {
        let ok = std::process::Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@t")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@t")
            .status()
            .unwrap()
            .success();
        assert!(ok, "git {args:?}");
    }

    #[test]
    fn the_brief_has_tools_checkout_state_and_prs() {
        let tmp = tempfile::tempdir().unwrap();
        let cwd = tmp.path().join("repo");
        std::fs::create_dir_all(&cwd).unwrap();
        git(&cwd, &["init", "-q", "-b", "main"]);
        std::fs::write(cwd.join("a.rs"), "fn a() {}").unwrap();
        git(&cwd, &["add", "."]);
        git(&cwd, &["commit", "-q", "-m", "add a"]);
        std::fs::write(cwd.join("a.rs"), "fn a() { b() }").unwrap();
        let sdk = tmp.path().join("sdk");
        std::fs::create_dir_all(&sdk).unwrap();
        let journal: String = (0..50)
            .map(|i| format!("{{\"at\":{i},\"line\":\"ran `step {i}`\"}}\n"))
            .collect();
        std::fs::write(sdk.join("tools.jsonl"), journal + "not json\n").unwrap();
        let spec = crate::engine::LaunchSpec {
            mate_id: "c_1".into(),
            lane: None,
            profile_dir: tmp.path().into(),
            workspace: tmp.path().join("ws"),
            cwd: cwd.clone(),
            env: vec![],
            model: Some("codex".into()),
            env_file: tmp.path().join("env"),
            mcp_config: tmp.path().join("mcp.json"),
            mode: Default::default(),
            sdk_home: sdk,
            repos: vec![],
            shared: vec![],
            owner_dir: None,
            add_dirs: vec![],
            artifacts: tmp.path().join("artifacts"),
            project_memory: tmp.path().join("projects/1"),
            mate_memory: None,
            team_memory: vec![],
            plugins: vec![],
            plugins_file: tmp.path().join("plugins.json"),
        };
        let prs = vec![ttyl_api::api::PrLink {
            repo: "o/r".into(),
            number: 7,
            url: "https://github.com/o/r/pull/7".into(),
            state: ttyl_api::api::PrState::Open,
            title: Some("Fix a".into()),
        }];
        let b = brief("Claude Code", "Codex", None, &spec.sdk_home, &spec, &prs);
        assert!(b.starts_with("The owner moved you from Claude Code to Codex."));
        assert!(!b.contains("step 9`"), "only the last 40 tool lines");
        assert!(b.contains("- ran `step 10`\n") && b.contains("- ran `step 49`\n"));
        assert!(b.contains("Branch: main"));
        assert!(b.contains(" M a.rs"));
        assert!(b.contains("add a"));
        assert!(b.contains("- o/r#7 (open): Fix a"));

        // A session the owner gave this mate: the other mate's tools and
        // pull requests, in this mate's folders.
        let theirs = tmp.path().join("their-sdk");
        std::fs::create_dir_all(&theirs).unwrap();
        std::fs::write(
            theirs.join("tools.jsonl"),
            "{\"at\":1,\"line\":\"ran `their step`\"}\n",
        )
        .unwrap();
        let b = brief("Claude Code", "Codex", Some("#1 pm"), &theirs, &spec, &prs);
        assert!(b.starts_with(
            "The owner gave you this session from #1 pm, who worked in it on Claude Code."
        ));
        assert!(b.contains("What #1 pm ran and changed, oldest first:\n- ran `their step`"));
        assert!(!b.contains("step 49"), "this mate's own tools");
        assert!(b.contains(" M a.rs"));
        assert!(b.contains("Pull requests #1 pm linked:\n- o/r#7"));
    }
}
