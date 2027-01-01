//! A mate's set (docs/SPEC.md, "Workspaces"): its own folder, holding a
//! worktree of every repository it gets, side by side. With more than one
//! repository the folder is also where the session runs, and ttyl writes
//! three files there so every agent finds its way: `AGENTS.md` (the
//! repositories, and each one's own `AGENTS.md`), `CLAUDE.md` (imports
//! those for Claude Code, which doesn't read `AGENTS.md` itself) and
//! `ttyl.code-workspace` (the whole set in Cursor or VS Code). The
//! repositories themselves are never written to.

use std::path::{Path, PathBuf};
use std::process::Command;

use ttyl_api::api::{BranchResult, BranchedRepo};
use ttyl_api::channel::DaemonFrame;

/// First line of every file ttyl writes here; a file without it is the
/// owner's and is left alone.
const MARK: &str = "<!-- written by ttyl at each launch: edits are replaced -->";
/// Larger `AGENTS.md` files are pointed to, not imported.
const MAX_IMPORT: u64 = 40 * 1024;
pub(crate) const EDITOR_FILE: &str = "ttyl.code-workspace";

/// The folder each repository's worktree goes in: its own folder name, or
/// `<parent>-<name>` when two repositories share a name (and a number if
/// that clashes too). Stable for a given list.
pub fn folder_names(repos: &[PathBuf]) -> Vec<String> {
    let base = |r: &Path| {
        r.file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "repo".into())
    };
    let bases: Vec<String> = repos.iter().map(|r| base(r)).collect();
    let mut out: Vec<String> = Vec::with_capacity(repos.len());
    for (i, r) in repos.iter().enumerate() {
        let mut name = bases[i].clone();
        if bases.iter().filter(|b| **b == name).count() > 1 {
            if let Some(parent) = r.parent().and_then(|p| p.file_name()) {
                name = format!("{}-{name}", parent.to_string_lossy());
            }
        }
        let stem = name.clone();
        let mut k = 2;
        while out.contains(&name) {
            name = format!("{stem}-{k}");
            k += 1;
        }
        out.push(name);
    }
    out
}

/// Where `repo`'s worktree lives in a mate's folder, given all its repos.
pub fn worktree_path(workspace: &Path, repos: &[PathBuf], repo: &Path) -> PathBuf {
    let names = folder_names(repos);
    let name = repos
        .iter()
        .position(|r| r == repo)
        .map(|i| names[i].clone())
        .unwrap_or_else(|| folder_names(&[repo.to_path_buf()]).remove(0));
    workspace.join(name)
}

/// What signs in to `agent`, as its maker has it (`claude auth login`).
pub(super) fn sign_in_command(agent: &crate::agents::Agent) -> &'static str {
    ttyl_setup::coding_agent(agent.id).map_or(agent.command, |a| a.login)
}

impl super::Core {
    /// A mate's folder and where it works, resolved now. Reads folders,
    /// so it takes the lock only to look the mate up.
    pub(super) fn layout_of(
        &self,
        id: &str,
    ) -> super::Result<(PathBuf, super::workspaces::Layout)> {
        let (workspace, profile_dir, ws, imported, captain) = {
            let inner = self.lock();
            let rec = inner
                .live
                .get(id)
                .filter(|l| !l.closing)
                .map(|l| l.rec.clone())
                .ok_or_else(|| super::CoreError::NotFound(format!("no open mate {id}")))?;
            let profile_dir = self.cfg.profiles_dir.join(&rec.profile);
            let n = super::sessions::runs_in(&inner.db, &rec);
            let ws = super::workspaces::load(&inner.db, n);
            let session = super::wrap_up::current_session(&inner.db, id)?;
            let imported = match session.as_deref() {
                Some(s) => super::backlog::imported(&inner.db, s)?,
                None => None,
            };
            let workspace = profile_dir.join("workspaces").join(&rec.id);
            let captain =
                super::captain_coding::layout(&inner.db, id, n, session.as_deref(), &workspace)?;
            (workspace, profile_dir, ws, imported, captain)
        };
        let mut layout = captain
            .unwrap_or_else(|| ws.layout(super::factory::profile_repos(&profile_dir), &workspace));
        // An imported session runs in its own folder (core/backlog.rs).
        if let Some(folder) = imported.and_then(|i| i.launch_folder(&layout, ws.worktrees)) {
            layout.run_in(folder);
        }
        Ok((workspace, layout))
    }

    /// A mate's folder, its worktrees' repositories and the shared folders.
    fn set_of(&self, id: &str) -> super::Result<(PathBuf, Vec<PathBuf>, Vec<PathBuf>)> {
        let (workspace, l) = self.layout_of(id)?;
        Ok((workspace, l.repos, l.shared))
    }

    /// Where a mate's terminals start: where its session runs (its
    /// worktree, before git has made it, is its own folder).
    pub fn mate_cwd(&self, id: &str) -> super::Result<PathBuf> {
        let (workspace, l) = self.layout_of(id)?;
        Ok(if l.cwd.is_dir() { l.cwd } else { workspace })
    }

    /// Opens a terminal in a mate's session (`POST /v1/mates/{id}/terms`).
    pub fn open_term(
        &self,
        id: &str,
        req: &ttyl_api::api::OpenTerm,
        opened_by: &str,
    ) -> super::Result<ttyl_api::api::TermView> {
        if req.kind.as_deref() == Some(crate::terms::LOGIN) {
            return self.open_login(id, req, opened_by);
        }
        // A mate created a moment ago may still be getting its worktree.
        self.wait_started(id, std::time::Duration::from_secs(30));
        let cwd = self.mate_cwd(id)?;
        let mut env = vec![("TTYL_MATE".to_owned(), id.to_owned())];
        if let Some(s) = crate::terms::socket() {
            env.push(("TTYL_SOCKET".to_owned(), s.display().to_string()));
        }
        self.terms
            .open(
                id,
                req,
                &cwd,
                &env,
                opened_by,
                crate::util::now_ms(),
                self.event_sender(),
            )
            .map_err(term_err)
    }

    /// The owner of a workspace's own terminals in [`crate::terms::Terms`]:
    /// the Captain's panel opens them, and no mate's id looks like it.
    pub fn captain_terms(n: u32) -> String {
        format!("router.{n}")
    }

    /// Opens a terminal for the Captain's panel, in the workspace's first
    /// folder (`POST /v1/workspaces/{n}/terms`).
    pub fn open_workspace_term(
        &self,
        n: u32,
        req: &ttyl_api::api::OpenTerm,
    ) -> super::Result<ttyl_api::api::TermView> {
        super::workspaces::check_n(n)?;
        if req.kind.as_deref() == Some(crate::terms::LOGIN) {
            return Err(super::CoreError::BadRequest(
                "a sign-in belongs to a mate".into(),
            ));
        }
        let cwd = super::workspaces::load(&self.lock().db, n)
            .dirs
            .into_iter()
            .next()
            .unwrap_or_default();
        let env: Vec<_> = crate::terms::socket()
            .map(|s| ("TTYL_SOCKET".to_owned(), s.display().to_string()))
            .into_iter()
            .collect();
        self.terms
            .open(
                &Self::captain_terms(n),
                req,
                &cwd,
                &env,
                "owner",
                crate::util::now_ms(),
                self.event_sender(),
            )
            .map_err(term_err)
    }

    pub fn list_workspace_terms(&self, n: u32) -> super::Result<Vec<ttyl_api::api::TermView>> {
        super::workspaces::check_n(n)?;
        Ok(self.terms.list(&Self::captain_terms(n)))
    }

    /// Runs the sign-in of the mate's agent in a terminal of the mate's, for
    /// the owner to finish in the chat. The command is ttyld's own; the
    /// agent keeps the credential and ttyl never sees it (rule 2).
    fn open_login(
        &self,
        id: &str,
        req: &ttyl_api::api::OpenTerm,
        opened_by: &str,
    ) -> super::Result<ttyl_api::api::TermView> {
        let bad = |m: String| super::CoreError::BadRequest(m);
        if opened_by != "owner" {
            return Err(bad("only the owner signs in".into()));
        }
        let (profile, model) = {
            let inner = self.lock();
            let l = inner.live.get(id).filter(|l| !l.closing);
            l.map(|l| (l.rec.profile.clone(), l.rec.model.clone()))
                .ok_or_else(|| super::CoreError::NotFound(format!("no open mate {id}")))?
        };
        if self.on_own_key(&profile, model.as_deref()) {
            return Err(bad(format!("{profile} uses its own key, not a sign-in")));
        }
        let agent = crate::agents::agent_of(model.as_deref());
        let login = sign_in_command(agent);
        for t in self.terms.list(id) {
            if t.kind == crate::terms::LOGIN {
                if t.exited.is_none() && t.title == login {
                    return Ok(t);
                }
                let _ = self.close_term(&t.id);
            }
        }
        let (program, path) = self
            .agents
            .program(agent.id)
            .ok_or_else(|| bad(format!("Install {} first", agent.label)))?;
        let argv = std::iter::once(program.display().to_string())
            .chain(login.split_whitespace().skip(1).map(str::to_owned))
            .collect();
        let env: Vec<_> = path
            .map(|p| ("PATH".to_owned(), p.to_string_lossy().into_owned()))
            .into_iter()
            .collect();
        let req = ttyl_api::api::OpenTerm {
            title: Some(login.to_owned()),
            command: None,
            ..req.clone()
        };
        self.terms
            .start(
                id,
                &req,
                crate::terms::LOGIN,
                argv,
                &self.mate_cwd(id)?,
                &env,
                opened_by,
                crate::util::now_ms(),
                self.event_sender(),
            )
            .map_err(term_err)
    }

    /// Takes up the sign-ins that finished, then which mates still need one.
    pub(super) fn settle_sign_ins(&self) {
        for t in self.terms.finished_logins() {
            if let Some(a) = crate::agents::AGENTS
                .iter()
                .find(|a| sign_in_command(a) == t.title)
            {
                self.agents.signed_in(a.id);
            }
            let _ = self.close_term(&t.id);
        }
        let mut inner = self.lock();
        let changed: Vec<(String, bool)> = inner
            .live
            .values()
            .filter(|l| !l.closing)
            .filter_map(|l| {
                let model = l.rec.model.as_deref();
                let needs = self.agents.needs_sign_in(crate::agents::agent_of(model).id)
                    && !self.on_own_key(&l.rec.profile, model);
                (needs != l.signed_out).then(|| (l.rec.id.clone(), needs))
            })
            .collect();
        for (id, needs) in changed {
            inner.live.get_mut(&id).unwrap().signed_out = needs;
            self.refresh(&mut inner, &id, true);
        }
    }

    pub fn list_terms(&self, id: &str) -> super::Result<Vec<ttyl_api::api::TermView>> {
        self.set_of(id)?;
        Ok(self.terms.list(id))
    }

    pub fn close_term(&self, term: &str) -> super::Result<()> {
        self.terms
            .close(term, &self.event_sender())
            .map_err(term_err)
    }

    /// A mate's folder and its worktrees, for the box's Open folder and
    /// Open in editor.
    pub fn mate_set(&self, id: &str) -> super::Result<ttyl_api::api::MateSet> {
        let (workspace, l) = self.layout_of(id)?;
        if l.repos.is_empty() {
            // Working in the owner's directories: those are the set.
            let mut shared: Vec<String> = Vec::new();
            for d in l.add_dirs.iter().filter(|d| **d != workspace) {
                shared.push(d.display().to_string());
            }
            return Ok(ttyl_api::api::MateSet {
                root: l.cwd.display().to_string(),
                editor_file: None,
                repos: Vec::new(),
                shared,
                remote: None,
            });
        }
        let (repos, shared) = (l.repos, l.shared);
        let names = folder_names(&repos);
        let editor = workspace.join(EDITOR_FILE);
        Ok(ttyl_api::api::MateSet {
            root: workspace.display().to_string(),
            editor_file: (repos.len() > 1 && editor.exists()).then(|| editor.display().to_string()),
            repos: repos
                .iter()
                .zip(names)
                .map(|(r, n)| {
                    let path = workspace.join(&n);
                    ttyl_api::api::SetRepo {
                        branch: path
                            .exists()
                            .then(|| git(&path, &["branch", "--show-current"]))
                            .flatten()
                            .filter(|b| !b.is_empty()),
                        default_branch: default_branch(r),
                        folder: n,
                        path: path.display().to_string(),
                        source: r.display().to_string(),
                    }
                })
                .collect(),
            shared: shared.iter().map(|f| f.display().to_string()).collect(),
            remote: None,
        })
    }

    /// Cuts `name` in every worktree the mate has, all or nothing
    /// (`start_branch`, `/branch`, `POST /v1/mates/:id/branch`). Never call
    /// with the core locked: it fetches.
    pub fn start_branch(&self, id: &str, name: &str) -> super::Result<BranchResult> {
        let name = name.trim();
        let (workspace, repos, _) = self.set_of(id)?;
        let names = folder_names(&repos);
        let trees: Vec<(PathBuf, String, PathBuf)> = repos
            .iter()
            .zip(names)
            .map(|(r, n)| (r.clone(), n.clone(), workspace.join(&n)))
            .filter(|(_, _, dest)| dest.join(".git").exists())
            .collect();
        if trees.is_empty() {
            return Err(super::CoreError::BadRequest(
                "this mate works in the workspace's directories, not worktrees of its own: \
                 switch branches there with git, or turn on worktrees for the workspace"
                    .into(),
            ));
        }
        let mine: Vec<bool> = {
            let inner = self.lock();
            trees
                .iter()
                .map(|(r, _, _)| {
                    inner
                        .db
                        .query_row(
                            "SELECT 1 FROM mate_branches WHERE mate_id = ?1 AND repo = ?2 AND branch = ?3",
                            rusqlite::params![id, r.display().to_string(), name],
                            |_| Ok(()),
                        )
                        .is_ok()
                })
                .collect()
        };
        let out = branch_all(&trees, &mine, name).map_err(super::CoreError::Conflict)?;
        {
            let mut inner = self.lock();
            let now = super::now_ms();
            for ((repo, _, _), b) in trees.iter().zip(&out.repos) {
                let _ = inner.db.execute(
                    "INSERT OR IGNORE INTO mate_branches (mate_id, repo, branch, base, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    rusqlite::params![id, repo.display().to_string(), name, b.base, now],
                );
            }
            Self::audit(&inner, "mate_branch", Some(id), name);
            self.refresh(&mut inner, id, true);
        }
        Ok(out)
    }
}

impl super::Core {
    /// The `start_branch` tool, from the mate's channel.
    pub fn on_start_branch(&self, id: &str, conn: u64, req: u64, name: &str) -> DaemonFrame {
        let current = self
            .lock()
            .live
            .get(id)
            .and_then(|l| l.channel.as_ref())
            .map(|c| c.0);
        if current != Some(conn) {
            return DaemonFrame::Ack {
                req,
                ok: false,
                error: Some("this session was replaced".into()),
                artifact: None,
            };
        }
        match self.start_branch(id, name) {
            Ok(r) => DaemonFrame::Answer {
                req,
                text: branch_summary(&r),
            },
            Err(e) => DaemonFrame::Ack {
                req,
                ok: false,
                error: Some(e.to_string()),
                artifact: None,
            },
        }
    }
}

/// The branch a mate cut last, for its box.
pub(crate) fn branch_of(inner: &super::Inner, id: &str) -> Option<String> {
    inner
        .db
        .query_row(
            "SELECT branch FROM mate_branches WHERE mate_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1",
            [id],
            |r| r.get(0),
        )
        .ok()
}

/// What a worktree was on before, to put it back.
struct Before {
    sha: String,
    branch: Option<String>,
}

/// Puts `name` on every worktree, or on none: a refusal anywhere undoes
/// the ones already done. `mine[i]`: an existing `name` in that repository
/// is this mate's and may be switched to.
fn branch_all(
    trees: &[(PathBuf, String, PathBuf)],
    mine: &[bool],
    name: &str,
) -> Result<BranchResult, String> {
    let (_, _, first) = &trees[0];
    if name.is_empty() || git(first, &["check-ref-format", "--branch", name]).is_none() {
        return Err(format!("`{name}` can't be a branch name"));
    }
    // Uncommitted work anywhere stops it before anything moves.
    let dirty: Vec<&str> = trees
        .iter()
        .filter(|(_, _, d)| {
            git(d, &["status", "--porcelain", "--ignore-submodules=dirty"])
                .is_none_or(|o| !o.is_empty())
        })
        .map(|(_, n, _)| n.as_str())
        .collect();
    if !dirty.is_empty() {
        return Err(format!(
            "uncommitted changes in {}: commit or stash them first",
            dirty.join(", ")
        ));
    }
    // Fetch every repository at once; one that can't is marked stale.
    let fetched: Vec<bool> = std::thread::scope(|s| {
        let hs: Vec<_> = trees
            .iter()
            .map(|(_, _, d)| s.spawn(move || git(d, &["fetch", "--quiet", "origin"]).is_some()))
            .collect();
        hs.into_iter().map(|h| h.join().unwrap_or(false)).collect()
    });
    let mut done: Vec<(usize, Before, bool)> = Vec::new();
    let mut repos = Vec::new();
    let mut fail = None;
    for (i, (_, folder, d)) in trees.iter().enumerate() {
        let before = Before {
            sha: git(d, &["rev-parse", "HEAD"]).unwrap_or_default(),
            branch: git(d, &["branch", "--show-current"]).filter(|b| !b.is_empty()),
        };
        if before.branch.as_deref() == Some(name) {
            repos.push(BranchedRepo {
                folder: folder.clone(),
                outcome: "kept".into(),
                base: None,
                stale: !fetched[i],
            });
            continue;
        }
        let exists = git(
            d,
            &[
                "show-ref",
                "--verify",
                "--quiet",
                &format!("refs/heads/{name}"),
            ],
        )
        .is_some();
        let (ok, created, base) = if exists {
            if !mine[i] {
                fail = Some(format!(
                    "`{name}` already exists in {folder} and isn't this mate's"
                ));
                break;
            }
            (git(d, &["switch", "--quiet", name]).is_some(), false, None)
        } else {
            let base = default_branch(&trees[i].0)
                .map(|b| format!("origin/{b}"))
                .filter(|b| git(d, &["rev-parse", "--verify", "--quiet", b]).is_some())
                .unwrap_or_else(|| "HEAD".into());
            (
                git(d, &["switch", "--quiet", "--no-track", "-c", name, &base]).is_some(),
                true,
                Some(base),
            )
        };
        if !ok {
            fail = Some(format!(
                "git couldn't switch {folder} to `{name}` (is it checked out in another worktree?)"
            ));
            break;
        }
        done.push((i, before, created));
        repos.push(BranchedRepo {
            folder: folder.clone(),
            outcome: if created { "created" } else { "switched" }.into(),
            base,
            stale: !fetched[i],
        });
    }
    if let Some(why) = fail {
        for (i, before, created) in done.into_iter().rev() {
            let d = &trees[i].2;
            match &before.branch {
                Some(b) => git(d, &["switch", "--quiet", b]),
                None => git(d, &["switch", "--quiet", "--detach", &before.sha]),
            };
            if created {
                git(d, &["branch", "--quiet", "-D", name]);
            }
        }
        return Err(format!("{why}. Nothing was changed."));
    }
    Ok(BranchResult {
        branch: name.to_owned(),
        repos,
    })
}

/// One line per repository for the mate's tool result.
pub(crate) fn branch_summary(r: &BranchResult) -> String {
    let mut out = format!("on `{}` in {} repositories:\n", r.branch, r.repos.len());
    for b in &r.repos {
        out.push_str(&format!(
            "- {}/: {}{}{}\n",
            b.folder,
            b.outcome,
            b.base
                .as_deref()
                .map(|x| format!(" from {x}"))
                .unwrap_or_default(),
            if b.stale {
                " (fetch failed: base may be old)"
            } else {
                ""
            }
        ));
    }
    out
}

fn git(dir: &Path, args: &[&str]) -> Option<String> {
    Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
}

/// `main` for a checkout whose `origin/HEAD` points at `origin/main`.
pub(crate) fn default_branch(repo: &Path) -> Option<String> {
    git(
        repo,
        &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
    )
    .map(|r| r.strip_prefix("origin/").unwrap_or(&r).to_owned())
    .filter(|b| !b.is_empty())
}

/// Fills a fresh worktree's submodules at the commits the repository pins.
/// A failure (offline, no access) leaves them empty and is logged.
pub(crate) fn init_submodules(dest: &Path) {
    if !dest.join(".gitmodules").exists() {
        return;
    }
    let out = Command::new("git")
        .arg("-C")
        .arg(dest)
        .args(["submodule", "update", "--init", "--recursive"])
        .output();
    match out {
        Ok(o) if o.status.success() => {}
        Ok(o) => tracing::warn!(
            "submodules in {} not filled: {}",
            dest.display(),
            String::from_utf8_lossy(&o.stderr).trim()
        ),
        Err(e) => tracing::warn!("could not run git in {}: {e}", dest.display()),
    }
}

/// Writes `path` unless the owner put their own file there.
fn write_ours(path: &Path, body: &str) {
    if let Ok(old) = std::fs::read_to_string(path) {
        if !old.starts_with(MARK) {
            return;
        }
        if old == body {
            return;
        }
    }
    if let Err(e) = std::fs::write(path, body) {
        tracing::warn!("could not write {}: {e}", path.display());
    }
}

/// The three set files for a mate whose folder holds several worktrees.
/// `shared` are plain folders (not in git) every mate edits in place;
/// `owner_dir` is the workspace's own folder, if it has one.
pub(crate) fn write_files(
    workspace: &Path,
    repos: &[PathBuf],
    shared: &[PathBuf],
    owner_dir: Option<&Path>,
) {
    let names = folder_names(repos);
    let mut agents = format!(
        "{MARK}\n\n# Your repositories\n\n\
         This folder is yours. Each folder in it is your own git worktree of one \
         repository; commit in the folder you changed. Work only here, never in the \
         original checkouts. To start work, cut one branch across all of them \
         with the `start_branch` tool rather than switching each by hand. \
         Open a pull request from that branch in each repository you changed, \
         list the others in each one's description, and call `request_merge` \
         once: the owner's merge card shows them all and merges them together, \
         in the order you opened them.\n\n\
         | Folder | Worktree of | Default branch |\n| --- | --- | --- |\n"
    );
    for (r, n) in repos.iter().zip(&names) {
        let branch = default_branch(r).unwrap_or_else(|| "?".into());
        agents.push_str(&format!("| `{n}/` | `{}` | `{branch}` |\n", r.display()));
    }
    if !shared.is_empty() {
        agents.push_str(
            "\nShared folders, not in git: every mate edits these in place, so change \
             them with care:\n\n",
        );
        for f in shared {
            agents.push_str(&format!("- `{}`\n", f.display()));
        }
    }
    if let Some(d) = owner_dir {
        agents.push_str(&format!(
            "\nThe owner's own folder for this workspace is `{}`: read it if you need \
             to, don't change it.\n",
            d.display()
        ));
    }
    let mut claude = format!("{MARK}\n\n@AGENTS.md\n");
    let mut pointers = Vec::new();
    for n in &names {
        let own = workspace.join(n).join("AGENTS.md");
        let Ok(meta) = std::fs::metadata(&own) else {
            continue;
        };
        pointers.push(format!(
            "- `{n}/`: read `{n}/AGENTS.md` before working there.\n"
        ));
        // Claude Code reads a repository's own CLAUDE.md when it works in
        // that folder; its AGENTS.md only through an import.
        if workspace.join(n).join("CLAUDE.md").exists() {
            continue;
        }
        if meta.len() <= MAX_IMPORT {
            claude.push_str(&format!("\n## {n}/\n\n@{n}/AGENTS.md\n"));
        } else {
            claude.push_str(&format!(
                "\n## {n}/\n\nRead `{n}/AGENTS.md` before working in `{n}/`.\n"
            ));
        }
    }
    if !pointers.is_empty() {
        agents.push_str("\nEach repository's own instructions:\n\n");
        agents.push_str(&pointers.concat());
    }
    write_ours(&workspace.join("AGENTS.md"), &agents);
    write_ours(&workspace.join("CLAUDE.md"), &claude);

    // JSON can't carry the mark; it is always ttyl's.
    let mut folders: Vec<serde_json::Value> = names
        .iter()
        .map(|n| serde_json::json!({ "path": n }))
        .collect();
    folders.extend(
        shared
            .iter()
            .map(|f| serde_json::json!({ "path": f.display().to_string() })),
    );
    let editor = serde_json::json!({ "folders": folders, "settings": {} });
    let text = serde_json::to_string_pretty(&editor).unwrap() + "\n";
    if std::fs::read_to_string(workspace.join(EDITOR_FILE))
        .ok()
        .as_deref()
        != Some(&text)
    {
        let _ = std::fs::write(workspace.join(EDITOR_FILE), text);
    }
}

fn term_err(e: crate::terms::TermError) -> super::CoreError {
    use crate::terms::TermError;
    match e {
        TermError::NotFound(_) => super::CoreError::NotFound(e.to_string()),
        TermError::BadRequest(_) => super::CoreError::BadRequest(e.to_string()),
        TermError::Spawn(_) => super::CoreError::Internal(anyhow::anyhow!(e.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clashing_names_get_their_parent() {
        let repos: Vec<PathBuf> = ["/a/app", "/b/app", "/c/api", "/x/b/app"]
            .iter()
            .map(PathBuf::from)
            .collect();
        assert_eq!(
            folder_names(&repos),
            vec!["a-app", "b-app", "api", "b-app-2"]
        );
        assert_eq!(
            worktree_path(Path::new("/w"), &repos, Path::new("/c/api")),
            PathBuf::from("/w/api")
        );
        // A lone repository keeps its plain name, as before.
        assert_eq!(folder_names(&repos[..1]), vec!["app"]);
    }

    #[test]
    fn set_files_import_agents_md_and_respect_the_owners_files() {
        let t = tempfile::tempdir().unwrap();
        let ws = t.path().join("ws");
        for (n, agents, claude) in [
            ("api", true, false),
            ("web", true, true),
            ("infra", false, false),
        ] {
            std::fs::create_dir_all(ws.join(n)).unwrap();
            if agents {
                std::fs::write(ws.join(n).join("AGENTS.md"), "rules").unwrap();
            }
            if claude {
                std::fs::write(ws.join(n).join("CLAUDE.md"), "own").unwrap();
            }
        }
        let repos: Vec<PathBuf> = ["/r/api", "/r/web", "/r/infra"]
            .iter()
            .map(PathBuf::from)
            .collect();
        let shared = vec![PathBuf::from("/r/docs")];
        write_files(&ws, &repos, &shared, Some(Path::new("/r")));
        let claude = std::fs::read_to_string(ws.join("CLAUDE.md")).unwrap();
        assert!(claude.contains("@AGENTS.md"));
        assert!(claude.contains("@api/AGENTS.md"));
        assert!(
            !claude.contains("@web/AGENTS.md"),
            "web has its own CLAUDE.md"
        );
        let agents = std::fs::read_to_string(ws.join("AGENTS.md")).unwrap();
        assert!(agents.contains("| `api/` | `/r/api` |"));
        assert!(agents.contains("`web/AGENTS.md`"));
        assert!(agents.contains("/r/docs"));
        let editor: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(ws.join(EDITOR_FILE)).unwrap()).unwrap();
        assert_eq!(editor["folders"][0]["path"], "api");
        assert_eq!(editor["folders"][3]["path"], "/r/docs");

        // A file the owner wrote is kept.
        std::fs::write(ws.join("CLAUDE.md"), "mine").unwrap();
        write_files(&ws, &repos, &shared, None);
        assert_eq!(
            std::fs::read_to_string(ws.join("CLAUDE.md")).unwrap(),
            "mine"
        );
    }
}
