//! Where a workspace's repositories come from (docs/SPEC.md, "Workspaces"):
//! besides single checkouts, a folder of checkouts, a VS Code
//! `.code-workspace` file, or a checkout with submodules. Sources are
//! stored as the owner picked them and resolved again each time a mate
//! launches, so a repository cloned into the folder later joins new mates.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Command;

use ttyl_api::api::{DetectedSource, FoundRepo, SourceKind, WorkspaceSource};

/// The most repositories a workspace resolves to; past it the rest are
/// left out (every mate gets a worktree of each).
pub(crate) const MAX_FOUND: usize = 32;
/// Folders skipped when looking for checkouts in a folder.
const SKIP: &[&str] = &["node_modules", "target", "vendor", "dist", "build"];

/// `~/x` and absolute paths; anything else is refused.
pub(crate) fn expand(raw: &str) -> Result<PathBuf, String> {
    let raw = raw.trim();
    let p = match raw.strip_prefix("~/") {
        Some(rest) => std::env::var_os("HOME")
            .map(|h| PathBuf::from(h).join(rest))
            .ok_or_else(|| "no home folder to expand ~ in".to_owned())?,
        None => PathBuf::from(raw),
    };
    if !p.is_absolute() {
        return Err(format!("{raw}: use a full path, like ~/code"));
    }
    Ok(p.canonicalize().unwrap_or(p))
}

/// A main checkout: `.git` is a folder (a worktree or submodule has a file).
fn is_checkout(p: &Path) -> bool {
    p.join(".git").is_dir()
}

/// What the owner picked: a checkout, a folder of checkouts, or a
/// `.code-workspace` file, with the repositories it holds.
pub(crate) fn detect(raw: &str) -> Result<DetectedSource, String> {
    let p = expand(raw)?;
    let kind = if p.is_file() {
        if p.extension().and_then(|e| e.to_str()) != Some("code-workspace") {
            return Err(format!(
                "{} isn't a folder or a .code-workspace file",
                p.display()
            ));
        }
        SourceKind::CodeWorkspace
    } else if !p.is_dir() {
        return Err(format!("nothing at {}", p.display()));
    } else if is_checkout(&p) {
        SourceKind::Repo
    } else if p.join(".git").exists() {
        return Err(format!(
            "{} is a worktree or submodule: pick the main checkout",
            p.display()
        ));
    } else {
        SourceKind::Folder
    };
    let (repos, folders) = expand_source(kind, &p)?;
    if repos.is_empty() && folders.is_empty() {
        return Err(format!("no git checkouts in {}", p.display()));
    }
    Ok(DetectedSource {
        kind,
        path: p.display().to_string(),
        repos,
        folders: folders.iter().map(|f| f.display().to_string()).collect(),
    })
}

/// The repositories (and plain folders) one source holds right now.
fn expand_source(kind: SourceKind, p: &Path) -> Result<(Vec<FoundRepo>, Vec<PathBuf>), String> {
    Ok(match kind {
        SourceKind::Repo => {
            if !is_checkout(p) {
                return Err(format!("{} is not a git checkout", p.display()));
            }
            (vec![found(p, None)], vec![])
        }
        SourceKind::Folder => (
            scan_folder(p).iter().map(|r| found(r, None)).collect(),
            vec![],
        ),
        SourceKind::CodeWorkspace => {
            let mut repos: Vec<FoundRepo> = Vec::new();
            let mut folders = Vec::new();
            for (dir, name) in code_workspace_folders(p)? {
                match repo_root(&dir) {
                    Some(root) => {
                        let key = root.display().to_string();
                        if !repos.iter().any(|r| r.path == key) {
                            // A name only fits the repo when the folder is
                            // its top, not a folder inside it.
                            let label = name.filter(|_| root == dir);
                            repos.push(found(&root, label));
                        }
                    }
                    None if dir.is_dir() => folders.push(dir),
                    None => {}
                }
            }
            (repos, folders)
        }
    })
}

fn found(repo: &Path, label: Option<String>) -> FoundRepo {
    FoundRepo {
        path: repo.display().to_string(),
        label: label.unwrap_or_else(|| {
            repo.file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "repo".into())
        }),
        submodules: submodules(repo),
    }
}

fn skipped(name: &str) -> bool {
    name.starts_with('.') || SKIP.contains(&name)
}

/// Checkouts in `dir` and one level below, by name. A checkout's own
/// folders aren't searched.
pub(crate) fn scan_folder(dir: &Path) -> Vec<PathBuf> {
    let children = |d: &Path| -> Vec<PathBuf> {
        let mut v: Vec<PathBuf> = std::fs::read_dir(d)
            .map(|rd| {
                rd.filter_map(|e| e.ok())
                    .map(|e| e.path())
                    .filter(|p| p.is_dir())
                    .filter(|p| !p.file_name().is_some_and(|n| skipped(&n.to_string_lossy())))
                    .collect()
            })
            .unwrap_or_default();
        v.sort();
        v
    };
    let mut out = Vec::new();
    for child in children(dir) {
        if is_checkout(&child) {
            out.push(child);
        } else if !child.join(".git").exists() {
            out.extend(children(&child).into_iter().filter(|g| is_checkout(g)));
        }
    }
    out
}

/// Submodule paths from `.gitmodules`, in file order.
pub(crate) fn submodules(repo: &Path) -> Vec<String> {
    let Ok(text) = std::fs::read_to_string(repo.join(".gitmodules")) else {
        return vec![];
    };
    text.lines()
        .filter_map(|l| {
            let (k, v) = l.trim().split_once('=')?;
            (k.trim() == "path").then(|| v.trim().to_owned())
        })
        .filter(|p| !p.is_empty())
        .collect()
}

/// The checkout a folder belongs to: itself, or the top of the one it is
/// inside. `None` when it isn't in git (or only in a worktree/submodule).
fn repo_root(dir: &Path) -> Option<PathBuf> {
    if is_checkout(dir) {
        return Some(dir.to_path_buf());
    }
    if !dir.is_dir() {
        return None;
    }
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["rev-parse", "--show-toplevel"])
        .output()
        .ok()
        .filter(|o| o.status.success())?;
    let top = PathBuf::from(String::from_utf8_lossy(&out.stdout).trim());
    let top = top.canonicalize().unwrap_or(top);
    is_checkout(&top).then_some(top)
}

/// The folders a `.code-workspace` file lists, resolved against its own
/// folder, with the names it gives them.
pub(crate) fn code_workspace_folders(
    file: &Path,
) -> Result<Vec<(PathBuf, Option<String>)>, String> {
    let text = std::fs::read_to_string(file).map_err(|e| format!("{}: {e}", file.display()))?;
    let v: serde_json::Value = serde_json::from_str(&strip_jsonc(&text))
        .map_err(|e| format!("{} isn't valid JSON: {e}", file.display()))?;
    let base = file.parent().unwrap_or(Path::new("/"));
    Ok(v.get("folders")
        .and_then(|f| f.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|f| {
                    let raw = f.get("path")?.as_str()?;
                    let p = match raw.strip_prefix("~/") {
                        Some(rest) => PathBuf::from(std::env::var_os("HOME")?).join(rest),
                        None => base.join(raw),
                    };
                    let p = p.canonicalize().unwrap_or(p);
                    let name = f
                        .get("name")
                        .and_then(|n| n.as_str())
                        .map(str::trim)
                        .filter(|n| !n.is_empty())
                        .map(str::to_owned);
                    Some((p, name))
                })
                .collect()
        })
        .unwrap_or_default())
}

/// JSON with comments and trailing commas (what VS Code writes) as JSON.
fn strip_jsonc(text: &str) -> String {
    let b = text.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(b.len());
    let mut i = 0;
    let mut in_str = false;
    while i < b.len() {
        let c = b[i] as char;
        if in_str {
            out.push(b[i]);
            if c == '\\' && i + 1 < b.len() {
                out.push(b[i + 1]);
                i += 2;
                continue;
            }
            if c == '"' {
                in_str = false;
            }
            i += 1;
        } else if c == '"' {
            in_str = true;
            out.push(b[i]);
            i += 1;
        } else if c == '/' && b.get(i + 1) == Some(&b'/') {
            while i < b.len() && b[i] != b'\n' {
                i += 1;
            }
        } else if c == '/' && b.get(i + 1) == Some(&b'*') {
            i += 2;
            while i + 1 < b.len() && !(b[i] == b'*' && b[i + 1] == b'/') {
                i += 1;
            }
            i += 2;
        } else if c == ',' {
            // Drop it when only whitespace or comments stand before } or ].
            let mut j = i + 1;
            while j < b.len() && (b[j] as char).is_ascii_whitespace() {
                j += 1;
            }
            if !matches!(b.get(j), Some(b'}') | Some(b']')) {
                out.push(b[i]);
            }
            i += 1;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    // Only ASCII bytes were dropped, so the rest is still UTF-8.
    String::from_utf8(out).unwrap_or_default()
}

/// Every repository a workspace's mates get: its own `repos` first, then
/// what each source holds now, minus the unticked ones, each once. Plain
/// folders come back on their own. Sources that are gone are skipped.
pub(crate) fn resolve(
    repos: &[PathBuf],
    sources: &[WorkspaceSource],
) -> (Vec<FoundRepo>, Vec<PathBuf>) {
    let mut seen: HashSet<String> = HashSet::new();
    let mut out = Vec::new();
    let mut folders: Vec<PathBuf> = Vec::new();
    for r in repos.iter().filter(|r| is_checkout(r)) {
        if seen.insert(r.display().to_string()) {
            out.push(found(r, None));
        }
    }
    for s in sources {
        let Ok(p) = expand(&s.path) else { continue };
        let Ok((found_repos, plain)) = expand_source(s.kind, &p) else {
            continue;
        };
        for r in found_repos {
            if !s.excluded.contains(&r.path) && seen.insert(r.path.clone()) {
                out.push(r);
            }
        }
        for f in plain {
            if !s.excluded.contains(&f.display().to_string()) && !folders.contains(&f) {
                folders.push(f);
            }
        }
    }
    out.truncate(MAX_FOUND);
    (out, folders)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(dir: &Path, args: &[&str]) {
        let ok = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .unwrap()
            .status
            .success();
        assert!(ok, "git {args:?}");
    }

    fn repo(dir: &Path) -> PathBuf {
        std::fs::create_dir_all(dir).unwrap();
        git(dir, &["init", "-q", "-b", "main"]);
        dir.canonicalize().unwrap()
    }

    #[test]
    fn a_folder_of_repos_finds_two_levels_and_skips_the_rest() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path();
        let api = repo(&root.join("api"));
        let web = repo(&root.join("apps/web"));
        repo(&root.join("node_modules/dep"));
        repo(&root.join(".hidden/x"));
        repo(&root.join("a/b/too-deep"));
        std::fs::create_dir_all(root.join("notes")).unwrap();
        let d = detect(&root.display().to_string()).unwrap();
        assert_eq!(d.kind, SourceKind::Folder);
        let paths: Vec<_> = d.repos.iter().map(|r| PathBuf::from(&r.path)).collect();
        assert_eq!(paths, vec![api, web]);
        assert_eq!(d.repos[1].label, "web");
    }

    #[test]
    fn a_checkout_is_a_repo_with_its_submodules_listed() {
        let t = tempfile::tempdir().unwrap();
        let app = repo(&t.path().join("app"));
        std::fs::write(
            app.join(".gitmodules"),
            "[submodule \"lib\"]\n\tpath = vendor/lib\n\turl = ../lib\n",
        )
        .unwrap();
        let d = detect(&app.display().to_string()).unwrap();
        assert_eq!(d.kind, SourceKind::Repo);
        assert_eq!(d.repos[0].submodules, vec!["vendor/lib"]);
    }

    #[test]
    fn a_code_workspace_maps_folders_to_repos_and_keeps_plain_ones() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path();
        let api = repo(&root.join("api"));
        std::fs::create_dir_all(api.join("src")).unwrap();
        let docs = root.join("docs");
        std::fs::create_dir_all(&docs).unwrap();
        let file = root.join("acme.code-workspace");
        std::fs::write(
            &file,
            r#"{
  // VS Code writes comments
  "folders": [
    { "path": "api", "name": "Backend" },
    { "path": "api/src" }, /* same repo */
    { "path": "docs", },
    { "path": "missing" },
  ],
  "settings": { "x": "a // not a comment" },
}"#,
        )
        .unwrap();
        let d = detect(&file.display().to_string()).unwrap();
        assert_eq!(d.kind, SourceKind::CodeWorkspace);
        assert_eq!(d.repos.len(), 1);
        assert_eq!(d.repos[0].label, "Backend");
        assert_eq!(PathBuf::from(&d.repos[0].path), api);
        assert_eq!(
            d.folders,
            vec![docs.canonicalize().unwrap().display().to_string()]
        );
    }

    #[test]
    fn resolve_dedupes_and_drops_unticked() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path();
        let api = repo(&root.join("api"));
        let web = repo(&root.join("web"));
        let sources = vec![WorkspaceSource {
            kind: SourceKind::Folder,
            path: root.display().to_string(),
            excluded: vec![web.display().to_string()],
        }];
        let (repos, folders) = resolve(std::slice::from_ref(&api), &sources);
        assert_eq!(repos.len(), 1);
        assert_eq!(PathBuf::from(&repos[0].path), api);
        assert!(folders.is_empty());
        // A checkout cloned into the folder later joins.
        let more = repo(&root.join("more"));
        let (repos, _) = resolve(&[], &sources);
        let paths: Vec<_> = repos.iter().map(|r| PathBuf::from(&r.path)).collect();
        assert_eq!(paths, vec![api, more]);
    }

    #[test]
    fn refuses_what_it_cant_use() {
        let t = tempfile::tempdir().unwrap();
        assert!(detect("relative/path").is_err());
        assert!(detect(&t.path().display().to_string()).is_err()); // no repos
        let f = t.path().join("notes.txt");
        std::fs::write(&f, "x").unwrap();
        assert!(detect(&f.display().to_string()).is_err());
    }

    #[test]
    fn jsonc_keeps_strings_and_unicode() {
        let s = strip_jsonc("{\"a\": \"// é, ]\", /* c */ \"b\": [1,2,],}");
        let v: serde_json::Value = serde_json::from_str(&s).unwrap();
        assert_eq!(v["a"], "// é, ]");
        assert_eq!(v["b"], serde_json::json!([1, 2]));
    }
}
