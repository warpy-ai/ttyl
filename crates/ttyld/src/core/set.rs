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

impl super::Core {
    /// A mate's folder and its worktrees, for the box's Open folder and
    /// Open in editor.
    pub fn mate_set(&self, id: &str) -> super::Result<ttyl_api::api::MateSet> {
        let (workspace, profile_dir, ws) = {
            let inner = self.lock();
            let rec = inner
                .live
                .get(id)
                .map(|l| l.rec.clone())
                .ok_or_else(|| super::CoreError::NotFound(format!("no open mate {id}")))?;
            let profile_dir = self.cfg.profiles_dir.join(&rec.profile);
            let ws = super::workspaces::load(&inner.db, rec.workspace);
            (
                profile_dir.join("workspaces").join(&rec.id),
                profile_dir,
                ws,
            )
        };
        // Resolving reads folders: not under the lock.
        let mut repos = super::factory::profile_repos(&profile_dir);
        let (found, shared) = ws.resolved();
        for r in found.into_iter().map(|r| PathBuf::from(r.path)) {
            if !repos.contains(&r) {
                repos.push(r);
            }
        }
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
        })
    }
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
         original checkouts, and use the same branch name in every repository \
         you change, so their pull requests go together.\n\n\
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
