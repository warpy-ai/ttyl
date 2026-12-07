//! Workspaces on other hosts (docs/HOSTS.md). A workspace's directories
//! are paths on the hub, and paths differ between machines, so a hub
//! sends a peer the `origin` of each repository instead
//! ([`Core::placement`]). The peer finds its own checkout with that
//! origin, or clones it into `~/ttyl/checkouts/<owner>/<name>`, and keeps
//! a workspace of its own on those checkouts, marked with the hub's key
//! ([`Core::place_workspace`]). Its mates there get their worktrees as on
//! the hub. A plain folder, or a checkout with no remote, can't be found
//! elsewhere: such a workspace runs only on its own host.

use super::*;
use ttyl_api::api::{FoundRepo, PlaceWorkspace, PlacedWorkspace, PutWorkspace, LOCAL_HOST};
use workspaces::Settings;

/// The longest `PlaceWorkspace.key`.
const MAX_KEY: usize = 128;

/// Why a workspace can't be placed on another host.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum NotPortable {
    /// A plain folder or checkout with no remote off this disk.
    NotRemote(String),
    /// More repositories than a placed workspace can hold (`workspaces::MAX_DIRS`).
    TooMany(usize),
}

/// The `origin` URL of every repository in a workspace, in order, one per
/// repository, when another host can find them all.
pub(crate) fn portable(s: &Settings) -> std::result::Result<Vec<String>, NotPortable> {
    let (found, folders) = s.resolved();
    portable_resolved(&s.dirs, &found, &folders)
}

/// [`portable`] using an already-resolved workspace scan.
pub(crate) fn portable_resolved(
    dirs: &[PathBuf],
    found: &[FoundRepo],
    folders: &[PathBuf],
) -> std::result::Result<Vec<String>, NotPortable> {
    if let Some(f) = folders.first() {
        return Err(NotPortable::NotRemote(f.display().to_string()));
    }
    if let Some(d) = dirs.iter().find(|d| !d.join(".git").is_dir()) {
        return Err(NotPortable::NotRemote(d.display().to_string()));
    }
    let mut out: Vec<(String, String)> = Vec::new();
    for r in found {
        let url = sources::origin_url(Path::new(&r.path));
        let Some((url, key)) = url.and_then(|u| sources::repo_key(&u).map(|k| (u, k))) else {
            return Err(NotPortable::NotRemote(r.path.clone()));
        };
        if !out.iter().any(|(_, k)| *k == key) {
            out.push((sources::strip_credentials(&url), key));
        }
    }
    if out.len() > workspaces::MAX_DIRS {
        return Err(NotPortable::TooMany(out.len()));
    }
    Ok(out.into_iter().map(|(u, _)| u).collect())
}

impl Core {
    /// `WorkspaceView.hosts`: here, and every peer when the workspace's
    /// repositories can be found there.
    pub(crate) fn hosts_for(
        &self,
        dirs: &[PathBuf],
        found: &[FoundRepo],
        folders: &[PathBuf],
    ) -> Vec<String> {
        let mut out = vec![LOCAL_HOST.to_owned()];
        if let Some(h) = self.hosts() {
            let peers = h.ids();
            if !peers.is_empty() && portable_resolved(dirs, found, folders).is_ok() {
                out.extend(peers);
            }
        }
        out
    }

    /// What the hub (`me`) sends a peer so a mate can start in workspace
    /// `n` there.
    pub fn placement(&self, me: &str, n: u32) -> Result<PlaceWorkspace> {
        workspaces::check_n(n)?;
        let s = workspaces::load(&self.lock().db, n);
        let repos = portable(&s).map_err(|why| match why {
            NotPortable::NotRemote(what) => CoreError::Conflict(format!(
                "{what} isn't a git checkout with a remote, so workspace {n} runs only on this \
                 machine"
            )),
            NotPortable::TooMany(count) => CoreError::Conflict(format!(
                "workspace {n} has {count} repositories (at most {} can be placed on another \
                 host), so it runs only on this machine",
                workspaces::MAX_DIRS
            )),
        })?;
        Ok(PlaceWorkspace {
            key: format!("{me}:{n}"),
            name: s.name,
            repos,
            worktrees: s.worktrees,
            context: s.context,
        })
    }

    /// `POST /v1/workspaces/place`, on a peer: the workspace that stands
    /// for a hub's, made or brought up to date, on this machine's
    /// checkouts of its repositories. Clones the ones it has none of.
    pub async fn place_workspace(self: &Arc<Self>, req: PlaceWorkspace) -> Result<PlacedWorkspace> {
        let key = req.key.trim().to_owned();
        if key.is_empty() || key.len() > MAX_KEY || key.chars().any(char::is_control) {
            return Err(CoreError::BadRequest(
                "a placement needs a short key".into(),
            ));
        }
        if req.repos.len() > workspaces::MAX_DIRS {
            return Err(CoreError::BadRequest(format!(
                "a workspace holds up to {} directories",
                workspaces::MAX_DIRS
            )));
        }
        let mut wanted: Vec<(String, String)> = Vec::new();
        for url in &req.repos {
            let safe = sources::strip_credentials(url);
            let k = sources::repo_key(&safe).ok_or_else(|| {
                CoreError::BadRequest(format!(
                    "{safe} is on the hub's disk; no other host can reach it"
                ))
            })?;
            wanted.push((safe, k));
        }
        let _one = self.placing.lock().await;
        let known = {
            let me = Arc::clone(self);
            tokio::task::spawn_blocking(move || me.known_checkouts())
                .await
                .map_err(|e| CoreError::Internal(e.into()))?
        };
        let mut dirs: Vec<String> = Vec::new();
        let mut cloned: Vec<String> = Vec::new();
        for (url, k) in wanted {
            if let Some((path, _)) = known.iter().find(|(_, have)| *have == k) {
                dirs.push(path.display().to_string());
                continue;
            }
            let Some(slug) = k.strip_prefix("github.com/") else {
                return Err(CoreError::BadRequest(format!(
                    "there's no checkout of {url} on this machine, and only GitHub repositories \
                     are cloned on demand"
                )));
            };
            let got = self.github()?.checkout(slug).await?;
            if got.cloned {
                cloned.push(got.path.clone());
            }
            dirs.push(got.path);
        }
        let put = PutWorkspace {
            name: Some(req.name.unwrap_or_default()),
            dirs: Some(dirs),
            worktrees: Some(req.worktrees),
            context: Some(req.context),
            ..Default::default()
        };
        let had: Option<u32> = {
            let inner = self.lock();
            inner
                .db
                .query_row(
                    "SELECT n FROM workspaces WHERE placed_for = ?1",
                    [&key],
                    |r| r.get(0),
                )
                .optional()?
        };
        let up = match had {
            Some(n) => self.put_workspace(n, put)?,
            None => self.create_workspace(put)?,
        };
        self.lock().db.execute(
            "UPDATE workspaces SET placed_for = ?1 WHERE n = ?2",
            params![key, up.workspace.n],
        )?;
        Ok(PlacedWorkspace {
            workspace: up.workspace,
            cloned,
        })
    }

    /// Every checkout this machine knows, with its origin's
    /// [`sources::repo_key`]: its workspaces' repositories, then what ttyl
    /// cloned (`~/ttyl/repos`, `~/ttyl/checkouts`). Reads the disk; call it
    /// off the async threads.
    fn known_checkouts(&self) -> Vec<(PathBuf, String)> {
        let all: Vec<Settings> = {
            let inner = self.lock();
            workspaces::rows(&inner.db)
                .into_iter()
                .map(|n| workspaces::load(&inner.db, n))
                .collect()
        };
        let mut paths: Vec<PathBuf> = Vec::new();
        for s in &all {
            paths.extend(s.all_repos());
        }
        if let Ok(gh) = self.github() {
            for root in gh.clone_roots() {
                for owner in std::fs::read_dir(root).into_iter().flatten().flatten() {
                    for repo in std::fs::read_dir(owner.path())
                        .into_iter()
                        .flatten()
                        .flatten()
                    {
                        paths.push(repo.path());
                    }
                }
            }
        }
        let mut out: Vec<(PathBuf, String)> = Vec::new();
        for p in paths {
            if out.iter().any(|(q, _)| *q == p) || !p.join(".git").is_dir() {
                continue;
            }
            if let Some(k) = sources::origin_url(&p).and_then(|u| sources::repo_key(&u)) {
                out.push((p, k));
            }
        }
        out
    }
}
