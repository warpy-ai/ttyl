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
        Some(rest) => std::env::var_os(ttyl_setup::HOME_VAR)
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
                        Some(rest) => {
                            PathBuf::from(std::env::var_os(ttyl_setup::HOME_VAR)?).join(rest)
                        }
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

/// `owner/name` of a checkout's GitHub remote, read from its git config
/// (`origin` first, else the first remote on github.com), so a mate's bare
/// `#12` can open in the side panel. A worktree's `.git` file is followed
/// to the main checkout's config.
pub(crate) fn github_slug(repo: &Path) -> Option<String> {
    remote_slug(&git_config(repo)?)
}

/// The git config of a checkout or worktree (a worktree's `.git` file is
/// followed to the main checkout's).
fn git_config(repo: &Path) -> Option<String> {
    let dir = git_dir(repo)?;
    let common = match std::fs::read_to_string(dir.join("commondir")) {
        Ok(c) => {
            let c = PathBuf::from(c.trim());
            if c.is_absolute() {
                c
            } else {
                dir.join(c)
            }
        }
        Err(_) => dir,
    };
    std::fs::read_to_string(common.join("config")).ok()
}

/// The branch a checkout or worktree has checked out, read from its
/// `HEAD`; `None` while detached or when it isn't a checkout.
pub(crate) fn head_branch(repo: &Path) -> Option<String> {
    let head = std::fs::read_to_string(git_dir(repo)?.join("HEAD")).ok()?;
    let branch = head.trim().strip_prefix("ref: refs/heads/")?;
    (!branch.is_empty()).then(|| branch.to_string())
}

/// A checkout's own git directory: `.git`, or where a worktree's `.git`
/// file points.
fn git_dir(repo: &Path) -> Option<PathBuf> {
    let dot = repo.join(".git");
    if dot.is_dir() {
        return Some(dot);
    }
    let text = std::fs::read_to_string(&dot).ok()?;
    let dir = PathBuf::from(text.trim().strip_prefix("gitdir:")?.trim());
    Some(if dir.is_absolute() {
        dir
    } else {
        repo.join(dir)
    })
}

/// The URL of a checkout's `origin` remote, as its config has it.
pub(crate) fn origin_url(repo: &Path) -> Option<String> {
    let config = git_config(repo)?;
    let mut in_origin = false;
    for line in config.lines().map(str::trim) {
        if line.starts_with('[') {
            in_origin = line == "[remote \"origin\"]";
            continue;
        }
        let Some((k, v)) = line.split_once('=').filter(|_| in_origin) else {
            continue;
        };
        if k.trim().eq_ignore_ascii_case("url") {
            let url = v.trim().trim_matches('"');
            return (!url.is_empty()).then(|| url.to_owned());
        }
    }
    None
}

/// The same repository in any of a remote URL's spellings, as
/// `host/owner/name`, lowercase (docs/HOSTS.md: a peer finds a workspace's
/// repositories by `origin`): `https://github.com/O/r.git`,
/// `git@github.com:o/r` and `ssh://git@github.com:22/o/r` are all
/// `github.com/o/r`. `None` for a remote on a disk, which no other host
/// can reach.
pub(crate) fn repo_key(url: &str) -> Option<String> {
    let url = url.trim().trim_matches('"');
    let (host, path) = match url.split_once("://") {
        Some((scheme, rest)) => {
            if scheme.eq_ignore_ascii_case("file") {
                return None;
            }
            rest.split_once('/')?
        }
        // scp-like: `[user@]host:path`, never a Windows drive or a path.
        None => {
            let (host, path) = url.split_once(':')?;
            if host.contains('/') || host.len() < 2 {
                return None;
            }
            (host, path)
        }
    };
    let host = host.rsplit('@').next()?;
    let host = match host.rsplit_once(':') {
        Some((h, port)) if port.chars().all(|c| c.is_ascii_digit()) => h,
        _ => host,
    };
    let path = path.trim_matches('/').to_lowercase();
    let path = path.strip_suffix(".git").unwrap_or(&path);
    let parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();
    if host.is_empty() || parts.len() < 2 || parts.iter().any(|p| *p == "." || *p == "..") {
        return None;
    }
    Some(format!("{}/{}", host.to_lowercase(), parts.join("/")))
}

/// Drops any `userinfo@` from a URL with a scheme (`https://token@host/...`,
/// `ssh://user:pass@host/...`), so embedded credentials never leave this host
/// or appear in peer error messages.
pub(crate) fn strip_credentials(url: &str) -> String {
    let url = url.trim().trim_matches('"');
    let Some((scheme, rest)) = url.split_once("://") else {
        return url.to_owned();
    };
    let (authority, tail) = match rest.find(['/', '?', '#']) {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, ""),
    };
    let host = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    format!("{scheme}://{host}{tail}")
}

/// The GitHub `owner/name` in a git config's remotes.
fn remote_slug(config: &str) -> Option<String> {
    let mut remote: Option<String> = None;
    let mut origin = None;
    let mut other = None;
    for line in config.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            remote = line
                .strip_prefix("[remote \"")
                .and_then(|r| r.strip_suffix("\"]"))
                .map(str::to_owned);
            continue;
        }
        let Some(name) = &remote else { continue };
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        if !key.trim().eq_ignore_ascii_case("url") {
            continue;
        }
        let Some(slug) = github_url_slug(value.trim()) else {
            continue;
        };
        if name == "origin" {
            origin.get_or_insert(slug);
        } else {
            other.get_or_insert(slug);
        }
    }
    origin.or(other)
}

/// `owner/name` from a GitHub remote URL: https, `git@github.com:` or ssh.
pub(crate) fn github_url_slug(url: &str) -> Option<String> {
    let url = url.trim_matches('"');
    let rest = if let Some(r) = url.strip_prefix("git@github.com:") {
        r
    } else {
        let r = url
            .strip_prefix("https://")
            .or_else(|| url.strip_prefix("http://"))
            .or_else(|| url.strip_prefix("ssh://"))
            .or_else(|| url.strip_prefix("git://"))?;
        // Drop credentials (`x-access-token@`, `git@`).
        let r = r.rsplit_once('@').map_or(r, |(_, host)| host);
        let r = r.strip_prefix("github.com")?;
        let r = r.strip_prefix(":443").unwrap_or(r);
        r.strip_prefix('/')?
    };
    let rest = rest.trim_end_matches('/');
    let rest = rest.strip_suffix(".git").unwrap_or(rest);
    let mut parts = rest.split('/');
    let (owner, name) = (parts.next()?, parts.next()?);
    let ok = |s: &str| {
        !s.is_empty()
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
    };
    (parts.next().is_none() && ok(owner) && ok(name)).then(|| format!("{owner}/{name}"))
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

    #[test]
    fn github_slugs() {
        for (url, want) in [
            (
                "https://github.com/warpy-ai/ttyl.git",
                Some("warpy-ai/ttyl"),
            ),
            ("https://github.com/warpy-ai/ttyl", Some("warpy-ai/ttyl")),
            (
                "git@github.com:ClusterStack/lerio_front.git",
                Some("ClusterStack/lerio_front"),
            ),
            ("ssh://git@github.com/o/r.git", Some("o/r")),
            ("https://x-access-token:abc@github.com/o/r.git", Some("o/r")),
            ("https://gitlab.com/o/r.git", None),
            ("https://github.com/o", None),
            ("https://github.com/o/r/pull/1", None),
        ] {
            assert_eq!(github_url_slug(url).as_deref(), want, "{url}");
        }
        let config = "[core]\n\tbare = false\n[remote \"upstream\"]\n\turl = git@github.com:up/r.git\n[remote \"origin\"]\n\turl = https://github.com/me/r.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n";
        assert_eq!(remote_slug(config).as_deref(), Some("me/r"));
        assert_eq!(
            remote_slug("[remote \"fork\"]\n url = git@github.com:f/r\n").as_deref(),
            Some("f/r")
        );
        assert_eq!(
            remote_slug("[remote \"origin\"]\n url = /srv/r.git\n"),
            None
        );
    }

    #[test]
    fn repo_keys_match_every_spelling_of_a_remote() {
        let want = Some("github.com/warpy-ai/ttyl");
        for url in [
            "https://github.com/warpy-ai/ttyl.git",
            "https://github.com/Warpy-AI/ttyl.GIT",
            "https://github.com/Warpy-AI/ttyl",
            "https://github.com/warpy-ai/ttyl/",
            "git@github.com:warpy-ai/ttyl.git",
            "git@github.com:warpy-ai/ttyl.Git",
            "ssh://git@github.com/warpy-ai/ttyl.git",
            "ssh://git@github.com:22/warpy-ai/ttyl",
            "https://x-access-token:abc@github.com/warpy-ai/ttyl.git",
            "\"git@github.com:warpy-ai/ttyl\"",
        ] {
            assert_eq!(repo_key(url).as_deref(), want, "{url}");
        }
        // Other forges keep their host and any group depth.
        assert_eq!(
            repo_key("git@gitlab.com:group/sub/app.git").as_deref(),
            Some("gitlab.com/group/sub/app")
        );
        assert_ne!(
            repo_key("https://gitlab.com/warpy-ai/ttyl"),
            repo_key("https://github.com/warpy-ai/ttyl")
        );
        // Nothing another machine could reach.
        for url in [
            "/srv/git/app.git",
            "./app",
            "../app.git",
            "file:///srv/git/app.git",
            "C:\\code\\app",
            "https://github.com/o",
            "https://github.com/o/../r",
            "",
        ] {
            assert_eq!(repo_key(url), None, "{url}");
        }
    }

    #[test]
    fn strip_credentials_drops_userinfo_from_scheme_urls() {
        for (raw, want) in [
            (
                "https://x-access-token:ghs_secret@github.com/acme/app.git",
                "https://github.com/acme/app.git",
            ),
            (
                "https://ghp_secret@github.com/acme/app.git",
                "https://github.com/acme/app.git",
            ),
            (
                "https://user:p@ss@gitlab.com/group/app.git",
                "https://gitlab.com/group/app.git",
            ),
            (
                "ssh://git@github.com:22/acme/app.git",
                "ssh://github.com:22/acme/app.git",
            ),
            (
                "https://github.com/acme/app.git",
                "https://github.com/acme/app.git",
            ),
            ("git@github.com:acme/app.git", "git@github.com:acme/app.git"),
        ] {
            assert_eq!(strip_credentials(raw), want, "{raw}");
        }
    }

    #[test]
    fn origin_url_reads_origin_only() {
        let tmp = tempfile::tempdir().unwrap();
        let main = repo(&tmp.path().join("main"));
        assert_eq!(origin_url(&main), None);
        git(
            &main,
            &["remote", "add", "upstream", "git@github.com:up/r.git"],
        );
        assert_eq!(origin_url(&main), None, "only origin counts");
        git(
            &main,
            &["remote", "add", "origin", "git@github.com:me/r.git"],
        );
        assert_eq!(
            origin_url(&main).as_deref(),
            Some("git@github.com:me/r.git")
        );
    }

    #[test]
    fn github_slug_from_checkout_and_worktree() {
        let tmp = tempfile::tempdir().unwrap();
        let main = repo(&tmp.path().join("main"));
        git(
            &main,
            &["remote", "add", "origin", "git@github.com:o/main.git"],
        );
        assert_eq!(github_slug(&main).as_deref(), Some("o/main"));
        git(
            &main,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "commit",
                "-q",
                "--allow-empty",
                "-m",
                "x",
            ],
        );
        let wt = tmp.path().join("wt");
        git(&main, &["worktree", "add", "-q", wt.to_str().unwrap()]);
        assert_eq!(github_slug(&wt).as_deref(), Some("o/main"));
        assert_eq!(github_slug(tmp.path()), None);
    }

    #[test]
    fn head_branch_of_checkout_and_worktree() {
        let tmp = tempfile::tempdir().unwrap();
        let main = repo(&tmp.path().join("main"));
        git(&main, &["checkout", "-q", "-b", "trunk"]);
        assert_eq!(head_branch(&main).as_deref(), Some("trunk"));
        git(
            &main,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "commit",
                "-q",
                "--allow-empty",
                "-m",
                "x",
            ],
        );
        let wt = tmp.path().join("wt");
        git(
            &main,
            &["worktree", "add", "-q", "-b", "side", wt.to_str().unwrap()],
        );
        assert_eq!(head_branch(&wt).as_deref(), Some("side"));
        git(&main, &["checkout", "-q", "--detach"]);
        assert_eq!(head_branch(&main), None);
        assert_eq!(head_branch(tmp.path()), None);
    }
}
