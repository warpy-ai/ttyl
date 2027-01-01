//! Workspaces: the owner's projects, as many as they like, each a numbered
//! group of mates and where they work (docs/SPEC.md, "Workspaces"). A
//! workspace points its mates at one or more of the
//! owner's directories, and they work right there: the session starts in
//! the first, the others are added beside it. Each mate can instead get its
//! own git worktree of every repository (`worktrees`), which the coding
//! team turns on. A workspace also carries extra environment variables and
//! a context note the mates read first.
//!
//! Settings live in the `workspaces` table; variable values live in a
//! `0600` file per workspace in the data folder, never in SQLite and never
//! in an API response. ttyld picks new numbers (`POST /v1/workspaces`) and
//! never hands out one that was used before.

use std::collections::{BTreeMap, BTreeSet};

use super::*;
use ttyl_api::api::{
    ChatWith, DetectedSource, FoundRepo, PatchMate, PatchWorkspace, PutWorkspace, WorkspaceSource,
    WorkspaceUpdate, WorkspaceView,
};

/// The longest context note, in characters.
const MAX_CONTEXT: usize = 20_000;
const MAX_NAME: usize = 24;
pub(crate) const MAX_DIRS: usize = 8;
const MAX_SOURCES: usize = 8;
const MAX_ENV: usize = 32;
/// The highest workspace number ever used, in `meta`.
const SEQ_KEY: &str = "workspace_seq";

/// A workspace's stored settings.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Settings {
    pub name: Option<String>,
    /// The owner's directories the mates work in, in order: sessions start
    /// in the first. Git checkouts or plain folders.
    pub dirs: Vec<PathBuf>,
    /// Folders of repositories, `.code-workspace` files, checkouts with
    /// submodules (core/sources.rs).
    pub sources: Vec<WorkspaceSource>,
    pub context: String,
    /// With a coding team here, the issue tracker it works from
    /// (core/factory.rs `ISSUE_SOURCES`); `None` without a team.
    pub team_issues: Option<String>,
    /// Each mate gets its own worktree of every repository instead of
    /// working in the directories themselves.
    pub worktrees: bool,
    /// Crew flag (#603), on by default (#868): the workspace's crew map
    /// drives its mates' context and the `crew` tool, and later Crew
    /// features switch on with it. Off (an explicit choice), a coding team gets today's fixed
    /// pm / eng / review text.
    pub crew: bool,
    /// Mates and router, or Router only (brief #644, R6).
    pub chat_with: ChatWith,
    /// Tasks each mate works on at once (core/second.rs); `None` is one.
    pub mate_tasks: Option<u32>,
}

/// Where a mate's session runs and what else it may use, worked out from
/// its workspace and profile.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Layout {
    /// The session's working directory.
    pub cwd: PathBuf,
    /// Passed with `--add-dir`.
    pub add_dirs: Vec<PathBuf>,
    /// Checkouts the mate gets a worktree of; empty unless `worktrees`.
    pub repos: Vec<PathBuf>,
    /// Plain folders shared as they are beside the worktrees.
    pub shared: Vec<PathBuf>,
    /// The workspace's first directory, when it has one.
    pub owner_dir: Option<PathBuf>,
}

impl Layout {
    /// The session runs in `folder` instead, with where it would have run
    /// beside it (an imported session, core/backlog.rs). Compared by real
    /// path: `/tmp/shop` is `/private/tmp/shop`.
    pub(crate) fn run_in(&mut self, folder: PathBuf) {
        let was = std::mem::replace(&mut self.cwd, folder);
        let real = |p: &Path| super::scan::real_path(p).unwrap_or_else(|| p.to_path_buf());
        let was_real = real(&was);
        let same = |p: &Path| real(p) == was_real;
        if !same(&self.cwd) && !self.add_dirs.iter().any(|d| same(d)) {
            self.add_dirs.push(was);
        }
    }
}

impl Settings {
    /// The directories that are main git checkouts.
    fn git_dirs(&self) -> Vec<PathBuf> {
        self.dirs
            .iter()
            .filter(|d| d.join(".git").is_dir())
            .cloned()
            .collect()
    }

    /// Whether a change to these needs the session restarted to apply.
    pub(crate) fn launch_part(&self) -> (Vec<PathBuf>, Vec<WorkspaceSource>, bool) {
        (self.dirs.clone(), self.sources.clone(), self.worktrees)
    }

    /// Every repository in the workspace, as of now (its checkouts, then
    /// what its sources hold), and the plain folders its sources list.
    pub(crate) fn resolved(&self) -> (Vec<FoundRepo>, Vec<PathBuf>) {
        sources::resolve(&self.git_dirs(), &self.sources)
    }

    /// Just the repositories' paths.
    pub(crate) fn all_repos(&self) -> Vec<PathBuf> {
        self.resolved()
            .0
            .into_iter()
            .map(|r| PathBuf::from(r.path))
            .collect()
    }

    /// Where a mate with these settings works. `profile_repos` are its
    /// profile's own checkouts; `mate_dir` is its own folder (memory,
    /// worktrees), always reachable.
    pub(crate) fn layout(&self, profile_repos: Vec<PathBuf>, mate_dir: &Path) -> Layout {
        let (found, folders) = self.resolved();
        let found: Vec<PathBuf> = found.into_iter().map(|r| PathBuf::from(r.path)).collect();
        let owner_dir = self.dirs.iter().find(|d| d.is_dir()).cloned();
        let push = |v: &mut Vec<PathBuf>, p: PathBuf| {
            if !v.contains(&p) {
                v.push(p);
            }
        };
        if !self.worktrees {
            // The owner's directories as they are: the first is the
            // session's, the rest sit beside it.
            let mut all: Vec<PathBuf> = Vec::new();
            for d in self.dirs.iter().filter(|d| d.is_dir()) {
                push(&mut all, d.clone());
            }
            for p in profile_repos.into_iter().chain(found).chain(folders) {
                push(&mut all, p);
            }
            let cwd = if all.is_empty() {
                mate_dir.to_path_buf()
            } else {
                all.remove(0)
            };
            if cwd != mate_dir {
                all.push(mate_dir.to_path_buf());
            }
            return Layout {
                cwd,
                add_dirs: all,
                repos: Vec::new(),
                shared: Vec::new(),
                owner_dir,
            };
        }
        // A worktree each: the profile's repositories, then the workspace's.
        let mut repos = profile_repos;
        for r in found.into_iter().filter(|r| r.join(".git").exists()) {
            push(&mut repos, r);
        }
        let mut shared: Vec<PathBuf> = Vec::new();
        for d in self
            .dirs
            .iter()
            .filter(|d| d.is_dir() && !repos.contains(d))
        {
            // A directory inside one of the repositories is reached
            // through its worktree, not shared.
            if !repos.iter().any(|r| d.starts_with(r)) {
                push(&mut shared, d.clone());
            }
        }
        for f in folders {
            push(&mut shared, f);
        }
        let mut add_dirs: Vec<PathBuf> = repos.iter().map(|r| r.join(".git")).collect();
        add_dirs.extend(shared.iter().cloned());
        let cwd = match repos.as_slice() {
            // One repository: the session runs in its worktree.
            [one] => super::set::worktree_path(mate_dir, &repos, one),
            // Several: in the mate's folder, among its worktrees (core/set.rs).
            [_, _, ..] => mate_dir.to_path_buf(),
            // None: in the first shared folder.
            [] => shared
                .first()
                .cloned()
                .unwrap_or_else(|| mate_dir.to_path_buf()),
        };
        if cwd != mate_dir {
            add_dirs.push(mate_dir.to_path_buf());
        }
        Layout {
            cwd,
            add_dirs,
            repos,
            shared,
            owner_dir,
        }
    }
}

/// Whether the coding team is set up in workspace `n` (core/factory.rs).
pub(crate) fn team_on(db: &Connection, n: u32) -> bool {
    db.query_row("SELECT team FROM workspaces WHERE n = ?1", [n], |r| {
        r.get::<_, i64>(0)
    })
    .optional()
    .ok()
    .flatten()
    .is_some_and(|t| t != 0)
}

pub(crate) fn load(db: &Connection, n: u32) -> Settings {
    let paths = |j: Option<String>| -> Vec<PathBuf> {
        j.and_then(|j| serde_json::from_str::<Vec<String>>(&j).ok())
            .unwrap_or_default()
            .into_iter()
            .map(PathBuf::from)
            .collect()
    };
    db.query_row(
        "SELECT name, dir, repos, context, sources, team, team_issues, dirs, worktrees, crew,
                chat_with, mate_tasks
         FROM workspaces WHERE n = ?1",
        [n],
        |r| {
            let team = r.get::<_, i64>(5)? != 0;
            let dirs = match r.get::<_, Option<String>>(7)? {
                Some(j) => paths(Some(j)),
                // Saved before directories: the folder, then the repositories.
                None => {
                    let mut v: Vec<PathBuf> = r
                        .get::<_, Option<String>>(1)?
                        .map(PathBuf::from)
                        .into_iter()
                        .collect();
                    for p in paths(r.get(2)?) {
                        if !v.contains(&p) {
                            v.push(p);
                        }
                    }
                    v
                }
            };
            Ok(Settings {
                name: r.get(0)?,
                dirs,
                context: r.get::<_, Option<String>>(3)?.unwrap_or_default(),
                sources: r
                    .get::<_, Option<String>>(4)?
                    .and_then(|j| serde_json::from_str(&j).ok())
                    .unwrap_or_default(),
                team_issues: team.then(|| {
                    r.get::<_, Option<String>>(6)
                        .ok()
                        .flatten()
                        .unwrap_or_else(|| factory::DEFAULT_ISSUES.into())
                }),
                // Unset until saved with the toggle: a coding team kept
                // its worktrees, everyone else works in the directories.
                worktrees: r.get::<_, Option<i64>>(8)?.map_or(team, |w| w != 0),
                // Unset is on (#868); an explicit 0 stays off.
                crew: r.get::<_, Option<i64>>(9)?.is_none_or(|c| c != 0),
                chat_with: r
                    .get::<_, Option<String>>(10)?
                    .map_or(ChatWith::Mates, |c| ChatWith::parse(&c)),
                mate_tasks: r.get(11)?,
            })
        },
    )
    .optional()
    .ok()
    .flatten()
    .unwrap_or_default()
}

/// Where a workspace's variables live.
pub(crate) fn env_path(data_dir: &Path, n: u32) -> PathBuf {
    data_dir.join("workspaces").join(format!("{n}.env"))
}

/// A workspace's variables, in key order.
pub(crate) fn load_env(data_dir: &Path, n: u32) -> BTreeMap<String, String> {
    let Ok(text) = std::fs::read_to_string(env_path(data_dir, n)) else {
        return BTreeMap::new();
    };
    text.lines()
        .filter_map(|l| {
            let (k, v) = l.split_once('=')?;
            valid_key(k).then(|| (k.to_owned(), unescape(v)))
        })
        .collect()
}

fn save_env(data_dir: &Path, n: u32, env: &BTreeMap<String, String>) -> std::io::Result<()> {
    let path = env_path(data_dir, n);
    if env.is_empty() {
        let _ = std::fs::remove_file(&path);
        return Ok(());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let body: String = env
        .iter()
        .map(|(k, v)| format!("{k}={}\n", escape(v)))
        .collect();
    crate::util::write_private(&path, &body)
}

/// One value per line: newlines and backslashes are escaped.
fn escape(v: &str) -> String {
    v.replace('\\', "\\\\").replace('\n', "\\n")
}

fn unescape(v: &str) -> String {
    let mut out = String::with_capacity(v.len());
    let mut chars = v.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some(o) => out.push(o),
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// `UPPER_SNAKE`, and nothing ttyl or Claude Code reads itself: a workspace
/// can't redirect the channel or carry Claude credentials (SPEC rule 2).
pub(crate) fn valid_key(k: &str) -> bool {
    let shape = !k.is_empty()
        && k.len() <= 64
        && k.chars()
            .next()
            .is_some_and(|c| c.is_ascii_uppercase() || c == '_')
        && k.chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_');
    let reserved = ["TTYL_", "ANTHROPIC_", "CLAUDE_"]
        .iter()
        .any(|p| k.starts_with(p))
        || matches!(k, "HOME" | "PATH" | "USER" | "SHELL");
    shape && !reserved
}

/// How ttyl names workspace `n` to a mate or the owner: `workspace 2
/// (web)`, or `workspace 2` with no name.
fn title_of(n: u32, s: &Settings) -> String {
    match &s.name {
        Some(name) => format!("workspace {n} ({name})"),
        None => format!("workspace {n}"),
    }
}

/// [`title_of`] from the store.
pub(crate) fn title(db: &Connection, n: u32) -> String {
    title_of(n, &load(db, n))
}

/// The context message a mate gets when it joins a workspace with one.
/// A coding team's workspace with `crew` on also gets the crew map and the
/// stages `role` serves; other workspaces get no map.
pub(crate) fn context_text(
    n: u32,
    s: &Settings,
    map: &crew::CrewMap,
    map_error: Option<&str>,
    role: &str,
) -> Option<String> {
    let title = title_of(n, s);
    let note = s.context.trim();
    let team = s.team_issues.as_deref().map(|i| {
        // Crew off: today's fixed text, whatever map file is there (#603).
        if !s.crew {
            return factory::issues_line(i, &crew::CrewMap::default_map().roles());
        }
        let problem = map_error
            .map(|e| format!("\n\nThe crew map file has a problem: {e}"))
            .unwrap_or_default();
        format!(
            "{}\n\n{}{problem}",
            factory::issues_line(i, &map.roles()),
            map.render(role)
        )
    });
    match (note.is_empty(), team) {
        (true, None) => None,
        (true, Some(team)) => Some(format!("You are in {title}. {team}")),
        (false, team) => Some(format!(
            "You are in {title}.{} The owner wrote this context for every mate in it; \
             read it before you start and follow it:\n\n{note}",
            team.map(|t| format!(" {t}")).unwrap_or_default()
        )),
    }
}

impl Core {
    fn workspace_view(&self, inner: &Inner, n: u32) -> WorkspaceView {
        let s = load(&inner.db, n);
        let (resolved, folders) = s.resolved();
        // GitHub repositories, for a mate's bare #12: the folder it runs
        // in, then every checkout, each once.
        let mut github: Vec<String> = Vec::new();
        let dirs = s.dirs.iter().map(|d| sources::github_slug(d));
        let checkouts = resolved
            .iter()
            .map(|r| sources::github_slug(Path::new(&r.path)));
        for slug in dirs.chain(checkouts).flatten() {
            if !github.contains(&slug) {
                github.push(slug);
            }
        }
        let mut mates: Vec<&Live> = inner
            .live
            .values()
            .filter(|l| !l.closing && l.rec.workspace == n)
            .collect();
        mates.sort_by_key(|l| l.rec.number);
        let hosts = self.hosts_for(&s.dirs, &resolved, &folders);
        let branch = s
            .dirs
            .iter()
            .map(|d| d.as_path())
            .chain(resolved.iter().map(|r| Path::new(&r.path)))
            .find_map(sources::head_branch);
        WorkspaceView {
            n,
            name: s.name.clone(),
            dir: s.dirs.first().map(|d| d.display().to_string()),
            branch,
            repos: s
                .git_dirs()
                .iter()
                .map(|r| r.display().to_string())
                .collect(),
            dirs: s.dirs.iter().map(|d| d.display().to_string()).collect(),
            worktrees: s.worktrees,
            crew: s.crew,
            chat_with: s.chat_with,
            mate_tasks: s.mate_tasks.unwrap_or(1),
            sources: s.sources,
            resolved,
            folders: folders.iter().map(|f| f.display().to_string()).collect(),
            github,
            context: s.context,
            env_keys: load_env(&self.cfg.data_dir, n).into_keys().collect(),
            mates: mates.iter().map(|l| l.rec.id.clone()).collect(),
            team: team_on(&inner.db, n),
            lead: roster::picked(inner, n).map(|l| l.rec.id.clone()),
            retired_lead: roster::retired_lead(inner, n).map(|l| l.rec.id.clone()),
            pos: pos_of(&inner.db, n),
            hosts,
        }
    }

    /// Every workspace, in tab order (placed ones by place, then the rest
    /// by number): those the owner made (they have a settings row) and any
    /// an open mate is in.
    pub fn workspaces(&self) -> Vec<WorkspaceView> {
        let inner = self.lock();
        self.all_views(&inner)
    }

    fn all_views(&self, inner: &Inner) -> Vec<WorkspaceView> {
        let mut ns: BTreeSet<u32> = rows(&inner.db).into_iter().collect();
        ns.extend(
            inner
                .live
                .values()
                .filter(|l| !l.closing)
                .map(|l| l.rec.workspace),
        );
        let mut views: Vec<WorkspaceView> = ns
            .into_iter()
            .map(|n| self.workspace_view(inner, n))
            .collect();
        views.sort_by_key(|w| (w.pos.is_none(), w.pos, w.n));
        views
    }

    /// `PUT /v1/workspaces/order`: places the listed workspaces in that
    /// order, from 1, and drops every other one's place. A number twice
    /// keeps its first place.
    pub fn order_workspaces(&self, order: &[u32]) -> Result<Vec<WorkspaceView>> {
        for &n in order {
            check_n(n)?;
        }
        let inner = self.lock();
        let mut seen = BTreeSet::new();
        let tx = inner.db.unchecked_transaction()?;
        tx.execute("UPDATE workspaces SET pos = NULL", [])?;
        for &n in order {
            if !seen.insert(n) {
                continue;
            }
            ensure(&tx, n)?;
            tx.execute(
                "UPDATE workspaces SET pos = ?1, updated_at = ?2 WHERE n = ?3",
                params![seen.len() as u32, now_ms(), n],
            )?;
        }
        tx.commit()?;
        let views = self.all_views(&inner);
        for w in &views {
            self.emit(StreamEvent::Workspace {
                workspace: w.clone(),
            });
        }
        Ok(views)
    }

    /// Makes a workspace on a number never used before, with these
    /// settings (`POST /v1/workspaces`).
    pub fn create_workspace(self: &Arc<Self>, req: PutWorkspace) -> Result<WorkspaceUpdate> {
        let n = {
            let inner = self.lock();
            let n = next_number(&inner.db)?;
            ensure(&inner.db, n)?;
            n
        };
        let out = self.put_workspace(n, req);
        if out.is_err() {
            // Settings it can't take leave no empty workspace behind; the
            // number stays used.
            let inner = self.lock();
            let _ = inner.db.execute("DELETE FROM workspaces WHERE n = ?1", [n]);
        }
        out
    }

    /// The project an import brings the checkout at `path` into:
    /// `chosen`, which gains it as a folder when it isn't one yet, or a new
    /// project on just the checkout, named `name`, with worktrees off.
    pub(crate) fn import_into(
        self: &Arc<Self>,
        path: &str,
        name: &str,
        chosen: Option<u32>,
    ) -> Result<u32> {
        let Some(n) = chosen else {
            let made = self.create_workspace(PutWorkspace {
                name: Some(truncate(name, MAX_NAME)),
                dirs: Some(vec![path.to_owned()]),
                worktrees: Some(false),
                ..Default::default()
            })?;
            return Ok(made.workspace.n);
        };
        let mut dirs: Vec<String> = load(&self.lock().db, n)
            .dirs
            .iter()
            .map(|d| d.display().to_string())
            .collect();
        if !dirs.iter().any(|d| d == path) {
            dirs.push(path.to_owned());
            self.put_workspace(
                n,
                PutWorkspace {
                    dirs: Some(dirs),
                    ..Default::default()
                },
            )?;
        }
        Ok(n)
    }

    pub fn workspace(&self, n: u32) -> Result<WorkspaceView> {
        check_n(n)?;
        let inner = self.lock();
        Ok(self.workspace_view(&inner, n))
    }

    /// `PUT /v1/workspaces/{n}/mate-tasks`: how many tasks each mate there
    /// works on at once. Unlike `put_workspace` it never makes a workspace.
    pub fn set_mate_tasks(&self, n: u32, tasks: u32) -> Result<WorkspaceView> {
        check_n(n)?;
        // Keep the existence check, write and event ordered against deletion.
        let inner = self.lock();
        let has_row = inner
            .db
            .query_row("SELECT 1 FROM workspaces WHERE n = ?1", [n], |_| Ok(()))
            .optional()?
            .is_some();
        // Older workspaces can still be listed solely because a mate is there.
        if !has_row
            && !inner
                .live
                .values()
                .any(|l| !l.closing && l.rec.workspace == n)
        {
            return Err(CoreError::NotFound(format!("no workspace {n}")));
        }
        check_mate_tasks(tasks)?;
        let tx = inner.db.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO workspaces (n, mate_tasks, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(n) DO UPDATE SET mate_tasks = ?2, updated_at = ?3",
            params![n, tasks, now_ms()],
        )?;
        note_number(&tx, n)?;
        tx.commit()?;
        Self::audit(&inner, "workspace", None, &n.to_string());
        let view = self.workspace_view(&inner, n);
        self.emit(StreamEvent::Workspace {
            workspace: view.clone(),
        });
        Ok(view)
    }

    /// `PATCH /v1/workspaces/{n}`: picks its lead.
    pub fn patch_workspace(&self, n: u32, req: PatchWorkspace) -> Result<WorkspaceView> {
        check_n(n)?;
        let inner = self.lock();
        if let Some(lead) = &req.lead {
            Self::set_lead(&inner, n, lead.as_deref())?;
        }
        let view = self.workspace_view(&inner, n);
        self.emit(StreamEvent::Workspace {
            workspace: view.clone(),
        });
        Ok(view)
    }

    /// Changes a workspace's settings. A new context goes to its mates at
    /// once; a new directory, source, worktree choice or variable restarts the idle ones
    /// (busy ones pick it up on their next restart).
    pub fn put_workspace(self: &Arc<Self>, n: u32, req: PutWorkspace) -> Result<WorkspaceUpdate> {
        check_n(n)?;
        let mut env = load_env(&self.cfg.data_dir, n);
        let env_before = env.clone();
        if let Some(changes) = &req.env {
            for (k, v) in changes {
                if !valid_key(k) {
                    return Err(CoreError::BadRequest(format!(
                        "`{k}` can't be a workspace variable: use UPPER_SNAKE_CASE, and not \
                         TTYL_, ANTHROPIC_, CLAUDE_, HOME, PATH, USER or SHELL"
                    )));
                }
                match v {
                    Some(v) => {
                        env.insert(k.clone(), v.clone());
                    }
                    None => {
                        env.remove(k);
                    }
                }
            }
            if env.len() > MAX_ENV {
                return Err(CoreError::BadRequest(format!(
                    "a workspace holds up to {MAX_ENV} variables"
                )));
            }
        }
        let (before, after, ids) = {
            let inner = self.lock();
            let mut before = load(&inner.db, n);
            // A workspace with no row yet starts with Crew on (#868), so a first
            // save that doesn't mention the flag doesn't write an explicit off.
            let existed = inner
                .db
                .query_row("SELECT 1 FROM workspaces WHERE n = ?1", params![n], |_| {
                    Ok(())
                })
                .optional()?
                .is_some();
            if !existed {
                before.crew = true;
            }
            let mut s = before.clone();
            if let Some(name) = &req.name {
                let name = name.trim();
                if name.chars().count() > MAX_NAME {
                    return Err(CoreError::BadRequest(format!(
                        "workspace names are up to {MAX_NAME} characters"
                    )));
                }
                s.name = (!name.is_empty()).then(|| name.to_owned());
            }
            // Older clients send the first directory and the rest apart.
            let legacy = (req.dir.is_some() || req.repos.is_some()).then(|| {
                let first: Option<String> = match &req.dir {
                    Some(d) => Some(d.clone()),
                    None => s.dirs.first().map(|d| d.display().to_string()),
                };
                let rest: Vec<String> = match &req.repos {
                    Some(r) => r.clone(),
                    None => s
                        .dirs
                        .iter()
                        .skip(1)
                        .map(|d| d.display().to_string())
                        .collect(),
                };
                first.into_iter().chain(rest).collect::<Vec<String>>()
            });
            if let Some(dirs) = req.dirs.as_ref().or(legacy.as_ref()) {
                let mut out: Vec<PathBuf> = Vec::new();
                for d in dirs.iter().map(|d| d.trim()).filter(|d| !d.is_empty()) {
                    let p = check_dir(d)?;
                    if !out.contains(&p) {
                        out.push(p);
                    }
                }
                if out.len() > MAX_DIRS {
                    return Err(CoreError::BadRequest(format!(
                        "a workspace holds up to {MAX_DIRS} directories"
                    )));
                }
                s.dirs = out;
            }
            if let Some(w) = req.worktrees {
                s.worktrees = w;
            }
            if let Some(c) = req.crew {
                s.crew = c;
            }
            if let Some(c) = req.chat_with {
                s.chat_with = c;
            }
            if let Some(k) = req.mate_tasks {
                check_mate_tasks(k)?;
                s.mate_tasks = Some(k);
            }
            if let Some(list) = &req.sources {
                if list.len() > MAX_SOURCES {
                    return Err(CoreError::BadRequest(format!(
                        "a workspace holds up to {MAX_SOURCES} sources"
                    )));
                }
                let mut out: Vec<WorkspaceSource> = Vec::new();
                for src in list {
                    // Check it's still what it was picked as, and store the
                    // canonical path.
                    let found = sources::detect(&src.path).map_err(CoreError::BadRequest)?;
                    if found.kind != src.kind {
                        return Err(CoreError::BadRequest(format!(
                            "{} is no longer a {:?} source",
                            found.path, src.kind
                        )));
                    }
                    if !out.iter().any(|o| o.path == found.path) {
                        out.push(WorkspaceSource {
                            kind: src.kind,
                            path: found.path,
                            excluded: src.excluded.clone(),
                        });
                    }
                }
                s.sources = out;
            }
            if let Some(ctx) = &req.context {
                if ctx.chars().count() > MAX_CONTEXT {
                    return Err(CoreError::BadRequest(format!(
                        "the context note is up to {MAX_CONTEXT} characters"
                    )));
                }
                s.context = ctx.clone();
            }
            let dirs = serde_json::to_string(
                &s.dirs
                    .iter()
                    .map(|r| r.display().to_string())
                    .collect::<Vec<_>>(),
            )
            .unwrap();
            let srcs = serde_json::to_string(&s.sources).unwrap();
            // `dir` and `repos` are from before directories: left empty.
            inner.db.execute(
                "INSERT INTO workspaces (n, name, dir, repos, dirs, worktrees, context, sources, updated_at, crew,
                     chat_with, mate_tasks)
                 VALUES (?1, ?2, NULL, NULL, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(n) DO UPDATE SET name = ?2, dir = NULL, repos = NULL, dirs = ?3,
                     worktrees = ?4, context = ?5, sources = ?6, updated_at = ?7, crew = ?8,
                     chat_with = ?9, mate_tasks = ?10",
                params![
                    n,
                    s.name,
                    dirs,
                    s.worktrees as i64,
                    s.context,
                    srcs,
                    now_ms(),
                    s.crew as i64,
                    s.chat_with.as_str(),
                    s.mate_tasks
                ],
            )?;
            if s.crew != before.crew {
                // Remember when it flipped, for the baseline (#603).
                let sql = if s.crew {
                    "UPDATE workspaces SET crew_on_at = ?2, crew_off_at = NULL WHERE n = ?1"
                } else {
                    "UPDATE workspaces SET crew_off_at = ?2 WHERE n = ?1"
                };
                inner.db.execute(sql, params![n, now_ms()])?;
                Self::audit(
                    &inner,
                    if s.crew { "crew_on" } else { "crew_off" },
                    None,
                    &n.to_string(),
                );
            }
            note_number(&inner.db, n)?;
            Self::audit(&inner, "workspace", None, &n.to_string());
            // The mates running here: those whose current session is here.
            let ids: Vec<(String, Status)> = inner
                .live
                .values()
                .filter(|l| !l.closing && sessions::runs_in(&inner.db, &l.rec) == n)
                .map(|l| (l.rec.id.clone(), l.derived.status))
                .collect();
            (before, s, ids)
        };
        if env != env_before {
            save_env(&self.cfg.data_dir, n, &env).map_err(|e| CoreError::Internal(e.into()))?;
        }
        let relaunch = before.launch_part() != after.launch_part() || env != env_before;
        let mut restarted = Vec::new();
        let mut pending = Vec::new();
        for (id, status) in ids {
            // A coding worker keeps its pinned worktrees until its next
            // submission can archive it safely and start a fresh session.
            let coding_repos = if relaunch {
                super::captain_coding::repos_of(&self.lock().db, &id)?
            } else {
                None
            };
            if relaunch && !coding_repos.is_some_and(|repos| repos != after.all_repos()) {
                if status == Status::Waiting {
                    // A restart reads the new context on connect too.
                    if self.restart(&id).is_ok() {
                        restarted.push(id);
                    }
                    continue;
                }
                pending.push(id.clone());
            }
            if before.context != after.context {
                self.send_context(&id);
            }
        }
        let view = self.workspace(n)?;
        self.emit(StreamEvent::Workspace {
            workspace: view.clone(),
        });
        Ok(WorkspaceUpdate {
            workspace: view,
            restarted,
            pending,
        })
    }

    /// Removes a workspace: its mates move to workspace 1 (restarting if
    /// that changes their folder), the global mates invited in leave its
    /// roster, one working there going back to its own workspace, then its
    /// settings and variables go. Workspace 1 always stays. Returns the
    /// mates that moved.
    pub fn remove_workspace(self: &Arc<Self>, n: u32) -> Result<Vec<String>> {
        check_n(n)?;
        if n == 1 {
            return Err(CoreError::BadRequest(
                "workspace 1 always stays: it's where new mates start".into(),
            ));
        }
        self.terms.close_mate(&Self::captain_terms(n), &self.events);
        let ids: Vec<String> = {
            let inner = self.lock();
            let mut ls: Vec<&Live> = inner
                .live
                .values()
                .filter(|l| !l.closing && l.rec.workspace == n)
                .collect();
            ls.sort_by_key(|l| l.rec.number);
            ls.iter().map(|l| l.rec.id.clone()).collect()
        };
        let mut moved = Vec::new();
        for id in &ids {
            if super::captain_coding::is_coder(&self.lock().db, id) {
                self.archive(id)?;
                continue;
            }
            // Workspace 1 may have its own `pm`: the one moving in loses
            // the name rather than blocking the removal.
            let clash = {
                let inner = self.lock();
                inner
                    .live
                    .get(id)
                    .and_then(|l| l.rec.name.clone())
                    .filter(|name| name_taken(&inner, name, 1, Some(id)))
            };
            if clash.is_some() {
                let mut inner = self.lock();
                self.apply_rename(&mut inner, id, None);
            }
            self.patch(
                id,
                PatchMate {
                    workspace: Some(1),
                    ..Default::default()
                },
            )?;
            moved.push(id.clone());
        }
        let guests: Vec<String> = {
            let inner = self.lock();
            roster::roster(&inner, n)
                .filter(|l| l.rec.workspace != n)
                .map(|l| l.rec.id.clone())
                .collect()
        };
        for id in &guests {
            self.send_home(id, n)?;
        }
        {
            let inner = self.lock();
            inner
                .db
                .execute("DELETE FROM workspaces WHERE n = ?1", [n])?;
            // Its coding team's triage goes with it.
            inner
                .db
                .execute("DELETE FROM routines WHERE workspace = ?1", [n])?;
            Self::audit(&inner, "workspace_removed", None, &n.to_string());
        }
        let _ = std::fs::remove_file(env_path(&self.cfg.data_dir, n));
        self.emit(StreamEvent::WorkspaceRemoved { n });
        Ok(moved)
    }

    /// Takes an invited mate out of workspace `n`'s roster, its current
    /// session going back to its own workspace when it is in `n`.
    fn send_home(&self, id: &str, n: u32) -> Result<()> {
        let mut inner = self.lock();
        Self::drop_invite(&mut inner, id, n)?;
        let rec = open_live(&inner, id)?.rec.clone();
        if sessions::runs_in(&inner.db, &rec) == n {
            self.follow(&inner, id, sessions::Follow::Workspace(rec.workspace))?;
            if self.relaunches(&inner.db, n, rec.workspace) {
                drop(inner);
                self.restart(id)?;
                inner = self.lock();
            } else {
                push_context(&mut inner, id);
            }
        }
        self.publish_mate(&inner, id);
        Ok(())
    }

    /// Whether a session moving from workspace `from` to `to` restarts its
    /// worker: another folder, repository or variables. Otherwise the new
    /// context is enough.
    pub(super) fn relaunches(&self, db: &Connection, from: u32, to: u32) -> bool {
        load(db, from).launch_part() != load(db, to).launch_part()
            || load_env(&self.cfg.data_dir, from) != load_env(&self.cfg.data_dir, to)
    }

    /// Sends a mate its workspace's context, unless this session already
    /// has this version of it.
    /// What a picked folder or file is, for the workspace form
    /// (`POST /v1/workspaces/detect`).
    pub fn detect_source(&self, path: &str) -> Result<DetectedSource> {
        sources::detect(path).map_err(CoreError::BadRequest)
    }

    pub(crate) fn send_context(&self, id: &str) {
        let mut inner = self.lock();
        push_context(&mut inner, id);
    }
}

/// Sends the context on the mate's channel if this session hasn't had this
/// version of it. Call with the core locked.
pub(crate) fn push_context(inner: &mut Inner, id: &str) {
    let Some(l) = inner.live.get(id) else {
        return;
    };
    let n = sessions::runs_in(&inner.db, &l.rec);
    let loaded = factory::crew_map(&inner.db, &inner.data_dir, n);
    let role = factory::mate_role(&loaded.map, second::behind(inner, &inner.live[id].rec));
    let text = context_text(
        n,
        &load(&inner.db, n),
        &loaded.map,
        loaded.error.as_deref(),
        &role,
    );
    let l = inner.live.get_mut(id).unwrap();
    if l.sent_context == text || l.channel.is_none() {
        return;
    }
    if let Some(content) = &text {
        l.send(DaemonFrame::Event {
            attachments: Vec::new(),
            content: content.clone(),
            meta: EventMeta {
                mate_id: id.into(),
                msg_id: new_id("s"),
                kind: EventKind::System,
                sender: "ttyld".into(),
                group: None,
                recipients: None,
                from: None,
                run: None,
                epoch: None,
            },
        });
    }
    l.sent_context = text;
}

pub(crate) fn check_n(n: u32) -> Result<()> {
    if n >= 1 {
        Ok(())
    } else {
        Err(CoreError::NotFound("workspaces are numbered from 1".into()))
    }
}

fn check_mate_tasks(tasks: u32) -> Result<()> {
    if !(1..=second::MAX_MATE_TASKS).contains(&tasks) {
        return Err(CoreError::BadRequest(format!(
            "a mate works on 1 to {} tasks at once",
            second::MAX_MATE_TASKS
        )));
    }
    Ok(())
}

/// Makes workspace `n` if it has no settings row yet, so it stays listed
/// once its mates leave, and remembers its number.
pub(crate) fn ensure(db: &Connection, n: u32) -> rusqlite::Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO workspaces (n, updated_at) VALUES (?1, ?2)",
        params![n, now_ms()],
    )?;
    note_number(db, n)
}

/// Raises the highest number ever used to `n`.
pub(crate) fn note_number(db: &Connection, n: u32) -> rusqlite::Result<()> {
    db.execute(
        "INSERT INTO meta (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE
             SET value = MAX(CAST(value AS INTEGER), CAST(excluded.value AS INTEGER))",
        params![SEQ_KEY, n.to_string()],
    )?;
    Ok(())
}

/// The next workspace number: one past every number ever used, by a
/// workspace, a mate (closed ones too, since reopening one brings its
/// workspace back), a routine or an artifact, so a removed workspace's
/// number never comes back as a different one.
pub(crate) fn next_number(db: &Connection) -> rusqlite::Result<u32> {
    let max: i64 = db.query_row(
        "SELECT MAX(
             COALESCE((SELECT CAST(value AS INTEGER) FROM meta WHERE key = ?1), 0),
             COALESCE((SELECT MAX(n) FROM workspaces), 0),
             COALESCE((SELECT MAX(workspace) FROM mates), 0),
             COALESCE((SELECT MAX(workspace) FROM routines), 0),
             COALESCE((SELECT MAX(workspace_id) FROM artifacts), 0))",
        [SEQ_KEY],
        |r| r.get(0),
    )?;
    Ok(u32::try_from(max + 1).unwrap_or(u32::MAX))
}

/// Workspace `n`'s place among the tabs, once the owner has ordered them.
pub(crate) fn pos_of(db: &Connection, n: u32) -> Option<u32> {
    db.query_row("SELECT pos FROM workspaces WHERE n = ?1", [n], |r| {
        r.get::<_, Option<u32>>(0)
    })
    .ok()
    .flatten()
}

/// Workspaces with a settings row, in number order.
pub(crate) fn rows(db: &Connection) -> Vec<u32> {
    let Ok(mut stmt) = db.prepare("SELECT n FROM workspaces ORDER BY n") else {
        return Vec::new();
    };
    stmt.query_map([], |r| r.get::<_, u32>(0))
        .map(|rows| rows.flatten().collect())
        .unwrap_or_default()
}

/// Every workspace number something refers to: settings rows and every
/// mate's, open or closed, in number order.
pub(crate) fn known(db: &Connection) -> Vec<u32> {
    let mut ns: BTreeSet<u32> = rows(db).into_iter().collect();
    if let Ok(mut stmt) = db.prepare("SELECT DISTINCT workspace FROM mates") {
        if let Ok(found) = stmt.query_map([], |r| r.get::<_, u32>(0)) {
            ns.extend(found.flatten());
        }
    }
    ns.into_iter().collect()
}

/// An existing folder, by absolute path (`~/` is the home folder).
fn check_dir(raw: &str) -> Result<PathBuf> {
    let p = match raw.strip_prefix("~/") {
        Some(rest) => std::env::var_os(ttyl_setup::HOME_VAR)
            .map(|h| PathBuf::from(h).join(rest))
            .ok_or_else(|| CoreError::BadRequest("no home folder to expand ~ in".into()))?,
        None => PathBuf::from(raw),
    };
    if !p.is_absolute() {
        return Err(CoreError::BadRequest(format!(
            "{raw}: use a full path, like ~/code/app"
        )));
    }
    if !p.is_dir() {
        return Err(CoreError::BadRequest(format!("{raw} is not a folder")));
    }
    Ok(p.canonicalize().unwrap_or(p))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_upper_snake_and_never_reserved() {
        assert!(valid_key("DATABASE_URL"));
        assert!(valid_key("_X1"));
        assert!(!valid_key("lower"));
        assert!(!valid_key("1ABC"));
        assert!(!valid_key("TTYL_SECRET"));
        assert!(!valid_key("ANTHROPIC_API_KEY"));
        assert!(!valid_key("CLAUDE_CONFIG_DIR"));
        assert!(!valid_key("PATH"));
    }

    #[test]
    fn values_round_trip_through_the_file() {
        for v in ["plain", "two\nlines", "back\\slash", "a=b", ""] {
            assert_eq!(unescape(&escape(v)), v);
        }
    }

    #[test]
    fn no_context_sends_nothing() {
        assert_eq!(
            context_text(
                1,
                &Settings::default(),
                &crew::CrewMap::default_map(),
                None,
                "eng"
            ),
            None
        );
        let s = Settings {
            name: Some("api".into()),
            context: "Use pnpm.".into(),
            ..Default::default()
        };
        let t = context_text(2, &s, &crew::CrewMap::default_map(), None, "eng").unwrap();
        assert!(t.contains("workspace 2 (api)"));
        assert!(t.ends_with("Use pnpm."));
        // A coding team says where its issues live, context or not.
        let team = Settings {
            team_issues: Some("jira".into()),
            ..Default::default()
        };
        let t = context_text(3, &team, &crew::CrewMap::default_map(), None, "eng").unwrap();
        assert!(t.contains("Jira"), "{t}");
        assert!(!t.contains("problem"), "{t}");
        // With Crew off the map file's problem stays out of it (#603).
        let off = context_text(
            3,
            &team,
            &crew::CrewMap::default_map(),
            Some("unknown role `qa`"),
            "eng",
        )
        .unwrap();
        assert!(!off.contains("problem"), "{off}");
        let team = Settings { crew: true, ..team };
        let t = context_text(
            3,
            &team,
            &crew::CrewMap::default_map(),
            Some("unknown role `qa`; using the default map"),
            "eng",
        )
        .unwrap();
        assert!(
            t.contains("The crew map file has a problem: unknown role `qa`"),
            "{t}"
        );
    }
}
