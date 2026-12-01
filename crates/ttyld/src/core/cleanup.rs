//! The cleanup sweep (docs/SPEC.md, "Cleanup"). Closing a mate removes its
//! clean worktrees at once (factory::remove_worktrees); this sweep, once a
//! day and on the owner's ask, catches what that missed or left:
//!
//! - worktrees of closed or forgotten mates, removed when nothing would be
//!   lost (no uncommitted changes, HEAD on a branch or in one); their
//!   submodule checkouts go with them, since git keeps those under the
//!   worktree's own admin folder;
//! - `git worktree prune` in every repository, for folders deleted by hand;
//! - branches closed mates cut with `start_branch`, deleted once every
//!   commit on them is on a remote (pushed, or never moved past the base).
//!
//! Anything that would lose work is kept and listed, never deleted. Open
//! mates, and mates with a session waiting to resume, are never touched.

use super::factory::{git_in, profile_repos};
use super::*;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use ttyl_api::api::{CleanupView, KeptWork};

/// How often the sweep runs by itself.
pub(crate) const SWEEP_EVERY_MS: i64 = 24 * 3_600_000;
const META_KEY: &str = "cleanup";

/// A worktree as `git worktree list --porcelain` describes it.
#[derive(Debug, Default, PartialEq)]
pub(super) struct Tree {
    pub path: PathBuf,
    pub branch: Option<String>,
}

/// Parses `git worktree list --porcelain`, main checkout included.
pub(super) fn parse_worktrees(out: &str) -> Vec<Tree> {
    let mut trees = Vec::new();
    let mut cur: Option<Tree> = None;
    for line in out.lines() {
        if let Some(p) = line.strip_prefix("worktree ") {
            trees.extend(cur.take());
            cur = Some(Tree {
                path: PathBuf::from(p),
                branch: None,
            });
        } else if let (Some(b), Some(t)) = (line.strip_prefix("branch refs/heads/"), cur.as_mut()) {
            t.branch = Some(b.to_owned());
        }
    }
    trees.extend(cur);
    trees
}

/// The mate a worktree belongs to, when it sits in a mate's folder:
/// `<profiles>/<profile>/workspaces/<mate>/<folder>`.
pub(super) fn mate_of(profiles: &Path, tree: &Path) -> Option<String> {
    let rest = tree.strip_prefix(profiles).ok()?;
    let parts: Vec<&str> = rest.iter().filter_map(|c| c.to_str()).collect();
    match parts.as_slice() {
        [_, "workspaces", mate, _, ..] => Some((*mate).to_owned()),
        _ => None,
    }
}

fn ok(dir: &Path, args: &[&str]) -> Option<String> {
    git_in(dir, args)
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
}

/// Why a worktree can't go without losing something, if it can't.
fn keep_reason(tree: &Path) -> Option<&'static str> {
    match ok(tree, &["status", "--porcelain"]) {
        None => return Some("git couldn't read it"),
        Some(s) if !s.is_empty() => return Some("uncommitted changes"),
        _ => {}
    }
    let on_branch = ok(tree, &["branch", "--show-current"]).is_some_and(|b| !b.is_empty());
    let reachable =
        ok(tree, &["branch", "-a", "--contains", "HEAD"]).is_some_and(|b| !b.is_empty());
    (!on_branch && !reachable).then_some("commits on no branch")
}

/// What the sweep needs from the database, read under the lock.
struct Plan {
    repos: Vec<PathBuf>,
    /// Open mates, and closed ones with a waiting session: never touched.
    open: HashSet<String>,
    /// Every mate's workspace, open or closed.
    workspace: HashMap<String, u32>,
    /// `(mate, repo, branch)` cut by closed mates.
    branches: Vec<(String, PathBuf, String)>,
}

impl Core {
    fn cleanup_plan(&self) -> Plan {
        let inner = self.lock();
        let mut repos: BTreeSet<PathBuf> = BTreeSet::new();
        for n in workspaces::known(&inner.db) {
            repos.extend(workspaces::load(&inner.db, n).all_repos());
        }
        if let Ok(rd) = std::fs::read_dir(&self.cfg.profiles_dir) {
            for e in rd.flatten() {
                repos.extend(profile_repos(&e.path()));
            }
        }
        let mut open = HashSet::new();
        let mut workspace = HashMap::new();
        if let Ok(mut stmt) = inner
            .db
            .prepare("SELECT id, workspace, closed_at IS NULL FROM mates")
        {
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, u32>(1)?,
                    r.get::<_, bool>(2)?,
                ))
            });
            for (id, ws, is_open) in rows.into_iter().flatten().flatten() {
                if is_open {
                    open.insert(id.clone());
                }
                workspace.insert(id, ws);
            }
        }
        // Live mates count as open even mid-close.
        open.extend(inner.live.keys().cloned());
        // So does a mate with a session waiting: resuming it needs the
        // folder it ran in.
        if let Ok(mut stmt) = inner
            .db
            .prepare("SELECT DISTINCT mate_id FROM sessions WHERE state = 'waiting'")
        {
            let rows = stmt.query_map([], |r| r.get::<_, Option<String>>(0));
            open.extend(rows.into_iter().flatten().flatten().flatten());
        }
        let branches = inner
            .db
            .prepare("SELECT mate_id, repo, branch FROM mate_branches ORDER BY created_at")
            .and_then(|mut stmt| {
                stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        PathBuf::from(r.get::<_, String>(1)?),
                        r.get::<_, String>(2)?,
                    ))
                })
                .map(|rows| rows.filter_map(|r| r.ok()).collect::<Vec<_>>())
            })
            .unwrap_or_default()
            .into_iter()
            .filter(|(m, _, _)| !open.contains(m))
            .collect();
        Plan {
            repos: repos.into_iter().collect(),
            open,
            workspace,
            branches,
        }
    }

    /// Runs the sweep now. Blocking: it runs git in every repository.
    pub fn sweep(&self) -> CleanupView {
        let plan = self.cleanup_plan();
        let profiles = std::fs::canonicalize(&self.cfg.profiles_dir)
            .unwrap_or_else(|_| self.cfg.profiles_dir.clone());
        let mut view = CleanupView {
            last_run: Some(now_ms()),
            ..Default::default()
        };
        let mut gone_branches: Vec<(String, PathBuf, String)> = Vec::new();
        let mut checked_out: HashMap<PathBuf, HashSet<String>> = HashMap::new();
        for repo in &plan.repos {
            let _ = git_in(repo, &["worktree", "prune"]);
            let Some(list) = ok(repo, &["worktree", "list", "--porcelain"]) else {
                continue;
            };
            let mut busy = HashSet::new();
            for tree in parse_worktrees(&list).into_iter().skip(1) {
                let canon = std::fs::canonicalize(&tree.path).unwrap_or(tree.path.clone());
                let mate = mate_of(&profiles, &canon)
                    .or_else(|| mate_of(&self.cfg.profiles_dir, &tree.path));
                let Some(mate) = mate.filter(|m| !plan.open.contains(m)) else {
                    busy.extend(tree.branch.clone());
                    continue;
                };
                match keep_reason(&tree.path) {
                    None => {
                        let removed = git_in(
                            repo,
                            &["worktree", "remove", &tree.path.display().to_string()],
                        )
                        .is_ok_and(|o| o.status.success());
                        if removed {
                            view.removed.push(tree.path.display().to_string());
                        } else {
                            busy.extend(tree.branch.clone());
                        }
                    }
                    Some(why) => {
                        busy.extend(tree.branch.clone());
                        view.kept.push(KeptWork {
                            workspace: plan.workspace.get(&mate).copied(),
                            mate_id: mate,
                            path: tree.path.display().to_string(),
                            branch: tree.branch,
                            reason: why.into(),
                        });
                    }
                }
            }
            checked_out.insert(repo.clone(), busy);
        }
        for (mate, repo, branch) in plan.branches {
            if checked_out.get(&repo).is_some_and(|b| b.contains(&branch)) {
                continue;
            }
            let full = format!("refs/heads/{branch}");
            if ok(&repo, &["rev-parse", "--verify", "--quiet", &full]).is_none() {
                gone_branches.push((mate, repo, branch));
                continue;
            }
            let unpushed = ok(
                &repo,
                &["rev-list", "--max-count=1", &full, "--not", "--remotes"],
            );
            match unpushed {
                Some(s) if s.is_empty() => {
                    if ok(&repo, &["branch", "-D", &branch]).is_some() {
                        view.deleted_branches
                            .push(format!("{}: {branch}", repo.display()));
                        gone_branches.push((mate, repo, branch));
                    }
                }
                _ => view.kept.push(KeptWork {
                    workspace: plan.workspace.get(&mate).copied(),
                    mate_id: mate,
                    path: repo.display().to_string(),
                    branch: Some(branch),
                    reason: "unpushed commits".into(),
                }),
            }
        }
        let inner = self.lock();
        for (mate, repo, branch) in &gone_branches {
            let _ = inner.db.execute(
                "DELETE FROM mate_branches WHERE mate_id = ?1 AND repo = ?2 AND branch = ?3",
                params![mate, repo.display().to_string(), branch],
            );
        }
        let _ = inner.db.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)",
            params![META_KEY, serde_json::to_string(&view).unwrap_or_default()],
        );
        Self::audit(
            &inner,
            "cleanup",
            None,
            &format!(
                "{} worktrees removed, {} branches deleted, {} kept",
                view.removed.len(),
                view.deleted_branches.len(),
                view.kept.len()
            ),
        );
        view
    }

    /// What the last sweep did.
    pub fn cleanup(&self) -> CleanupView {
        let inner = self.lock();
        inner
            .db
            .query_row("SELECT value FROM meta WHERE key = ?1", [META_KEY], |r| {
                r.get::<_, String>(0)
            })
            .ok()
            .and_then(|v| serde_json::from_str(&v).ok())
            .unwrap_or_default()
    }

    /// Whether a day has passed since the last sweep.
    pub fn sweep_due(&self) -> bool {
        self.cleanup()
            .last_run
            .is_none_or(|t| now_ms() - t >= SWEEP_EVERY_MS)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_worktree_lists() {
        let out = "worktree /src/api\nHEAD abc\nbranch refs/heads/main\n\n\
                   worktree /p/eng/workspaces/c_1/api\nHEAD def\ndetached\n\n\
                   worktree /p/eng/workspaces/c_2/api\nHEAD 123\nbranch refs/heads/ttyl/x\n";
        let t = parse_worktrees(out);
        assert_eq!(t.len(), 3);
        assert_eq!(t[0].branch.as_deref(), Some("main"));
        assert_eq!(t[1].branch, None);
        assert_eq!(t[2].branch.as_deref(), Some("ttyl/x"));
        let p = Path::new("/p");
        assert_eq!(mate_of(p, &t[1].path).as_deref(), Some("c_1"));
        assert_eq!(mate_of(p, &t[0].path), None);
        assert_eq!(mate_of(p, Path::new("/p/eng/workspaces/c_1")), None);
    }
}
