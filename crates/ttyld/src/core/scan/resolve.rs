//! A session's folder to its project, as T3 Code does it (docs/IMPORT.md,
//! section 2): the exclusions, then the nearest `.git` above the folder. A
//! gitfile into `<common>/worktrees/<name>` is a linked worktree, which
//! counts toward the checkout `commondir` names unless that repository is
//! bare. A project is keyed by its checkout's inode. Git identity comes from
//! `.git`, `commondir` and `config`, never from running `git`.
//!
//! Each folder is probed on a thread of its own. One that doesn't answer in
//! time (a FIFO, a macOS privacy prompt) is skipped for five minutes, so it
//! can't hold up a scan.

use std::collections::{HashMap, HashSet};
use std::io::Read as _;
use std::path::{Component, Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// How long a folder that didn't answer is left alone.
const SLOW_FOR: Duration = Duration::from_secs(5 * 60);
/// Folders probed at once.
const BATCH: usize = 32;
/// The most read of a git file.
const GIT_FILE_MAX: u64 = 64 * 1024;

/// The folders that are never a project.
#[derive(Debug, Clone, Default)]
pub(crate) struct Rules {
    /// The home folder, as given and with symlinks resolved: excluded
    /// itself, and where the walk up to a `.git` stops.
    home: Vec<PathBuf>,
    /// Excluded with everything in them.
    under: Vec<PathBuf>,
    /// A path that starts with one of these skips the exclusions
    /// (`TTYL_SCAN_ALLOW`, for the live checks).
    allow: Vec<String>,
}

impl Rules {
    pub(crate) fn new(home: &Path, under: Vec<PathBuf>, allow: Option<&str>) -> Rules {
        let forms = |p: &Path| {
            let mut v = vec![p.to_path_buf()];
            v.extend(real_path(p).filter(|r| r != p));
            v
        };
        let mut allow_forms = Vec::new();
        if let Some(a) = allow.filter(|a| !a.is_empty()) {
            let a = Path::new(a);
            allow_forms.push(a.to_string_lossy().into_owned());
            // It needn't exist: the folders it allows start with it.
            if let (Some(dir), Some(last)) = (a.parent(), a.file_name()) {
                if let Some(dir) = real_path(dir) {
                    allow_forms.push(dir.join(last).to_string_lossy().into_owned());
                }
            }
        }
        Rules {
            home: forms(home),
            under: under.iter().flat_map(|u| forms(u)).collect(),
            allow: allow_forms,
        }
    }

    fn excluded(&self, path: &Path) -> bool {
        let s = path.to_string_lossy();
        if self.allow.iter().any(|a| s.starts_with(a.as_str())) {
            return false;
        }
        path.parent().is_none()
            || self.home.iter().any(|h| path == h)
            || self.under.iter().any(|u| path.starts_with(u))
    }

    fn is_home(&self, path: &Path) -> bool {
        self.home.iter().any(|h| path == h)
    }
}

/// Where a folder belongs.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Place {
    Excluded,
    /// It no longer exists. `above` is the project of the nearest folder
    /// above it that does, short of the home folder.
    Gone {
        above: Option<Checkout>,
    },
    /// `via` is the linked worktree it is in.
    Project {
        checkout: Checkout,
        via: Option<PathBuf>,
    },
    /// It didn't answer in time.
    Slow,
}

/// A project: a git checkout, or a folder in no repository.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Checkout {
    /// `inode:<dev>:<ino>`, or `path:<canonical path>` on Windows.
    pub key: String,
    pub root: PathBuf,
    /// `owner/name` from the `origin` remote.
    pub repo: Option<String>,
    pub git: bool,
}

/// Where each folder belongs. Folders that are excluded as given never
/// touch the disk.
pub(crate) fn places(
    folders: impl IntoIterator<Item = PathBuf>,
    rules: &Rules,
    limit: Duration,
) -> HashMap<PathBuf, Place> {
    let mut out = HashMap::new();
    let mut probe = Vec::new();
    let mut seen = HashSet::new();
    for f in folders {
        if !seen.insert(f.clone()) {
            continue;
        }
        if rules.excluded(&f) {
            out.insert(f, Place::Excluded);
        } else if is_slow(&f) {
            out.insert(f, Place::Slow);
        } else {
            probe.push(f);
        }
    }
    let rules = Arc::new(rules.clone());
    for batch in probe.chunks(BATCH) {
        let (tx, rx) = mpsc::channel();
        for f in batch {
            let (tx, f, rules) = (tx.clone(), f.clone(), Arc::clone(&rules));
            let _ = std::thread::Builder::new()
                .name("ttyl-scan".into())
                .spawn(move || {
                    let place = place_of(&f, &rules);
                    let _ = tx.send((f, place));
                });
        }
        drop(tx);
        let deadline = Instant::now() + limit;
        while let Ok((f, place)) =
            rx.recv_timeout(deadline.saturating_duration_since(Instant::now()))
        {
            out.insert(f, place);
        }
        for f in batch {
            if !out.contains_key(f) {
                slow()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(f.clone(), Instant::now());
                out.insert(f.clone(), Place::Slow);
            }
        }
    }
    out
}

fn slow() -> &'static Mutex<HashMap<PathBuf, Instant>> {
    static SLOW: OnceLock<Mutex<HashMap<PathBuf, Instant>>> = OnceLock::new();
    SLOW.get_or_init(Default::default)
}

fn is_slow(folder: &Path) -> bool {
    let mut slow = slow().lock().unwrap_or_else(|e| e.into_inner());
    slow.retain(|_, since| since.elapsed() < SLOW_FOR);
    slow.contains_key(folder)
}

fn place_of(folder: &Path, rules: &Rules) -> Place {
    match real_path(folder) {
        Some(path) if path.is_dir() => project_of(&path, rules),
        _ => Place::Gone {
            above: above(folder, rules),
        },
    }
}

/// The project of the nearest folder above a gone one that still exists.
fn above(folder: &Path, rules: &Rules) -> Option<Checkout> {
    let mut up = folder.parent()?;
    while !up.is_dir() {
        up = up.parent()?;
    }
    if up.parent().is_none() || rules.is_home(up) || rules.excluded(up) {
        return None;
    }
    match place_of(up, rules) {
        Place::Project { checkout, .. } => Some(checkout),
        _ => None,
    }
}

/// `real` is an existing folder with its symlinks resolved.
fn project_of(real: &Path, rules: &Rules) -> Place {
    if rules.excluded(real) {
        return Place::Excluded;
    }
    let mut dir = real;
    loop {
        if let Some((root, config, via)) = git_root(dir) {
            let root = real_path(&root).unwrap_or(root);
            if rules.excluded(&root) {
                return Place::Excluded;
            }
            return match checkout(&root, Some(&config)) {
                Some(checkout) => Place::Project { checkout, via },
                None => Place::Gone { above: None },
            };
        }
        match dir.parent() {
            Some(up) if !rules.is_home(dir) => dir = up,
            _ => break,
        }
    }
    match checkout(real, None) {
        Some(checkout) => Place::Project {
            checkout,
            via: None,
        },
        None => Place::Gone { above: None },
    }
}

/// The checkout `dir/.git` makes `dir` part of: its root, its `config`,
/// and the linked worktree, when `dir` is one.
pub(crate) fn git_root(dir: &Path) -> Option<(PathBuf, PathBuf, Option<PathBuf>)> {
    let dot = dir.join(".git");
    let meta = std::fs::metadata(&dot).ok()?;
    if meta.is_dir() {
        return Some((dir.to_path_buf(), dot.join("config"), None));
    }
    let text = read_small(&dot)?;
    let gitdir = normal(&dir.join(text.trim().strip_prefix("gitdir:")?.trim()));
    let in_worktrees = gitdir.parent().and_then(Path::file_name) == Some("worktrees".as_ref());
    if !in_worktrees {
        // A submodule, or a repository kept elsewhere: it stands alone.
        return Some((dir.to_path_buf(), gitdir.join("config"), None));
    }
    let common = match read_small(&gitdir.join("commondir")) {
        Some(c) if !c.trim().is_empty() => normal(&gitdir.join(c.trim())),
        _ => gitdir.parent()?.parent()?.to_path_buf(),
    };
    let config = common.join("config");
    match common.parent() {
        Some(main) if common.file_name() == Some(".git".as_ref()) && main.is_dir() => {
            Some((main.to_path_buf(), config, Some(dir.to_path_buf())))
        }
        // A bare repository has no main checkout: each worktree stands alone.
        _ => Some((dir.to_path_buf(), config, None)),
    }
}

fn checkout(root: &Path, config: Option<&Path>) -> Option<Checkout> {
    Some(Checkout {
        key: checkout_key(root)?,
        root: root.to_path_buf(),
        repo: config.and_then(read_small).and_then(|c| origin(&c)),
        git: config.is_some(),
    })
}

/// The checkout's inode, the same for every path to it.
#[cfg(unix)]
fn checkout_key(root: &Path) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    let meta = std::fs::metadata(root).ok()?;
    Some(format!("inode:{}:{}", meta.dev(), meta.ino()))
}

/// Windows has no inode on stable Rust, so the key is the canonical path.
#[cfg(not(unix))]
fn checkout_key(root: &Path) -> Option<String> {
    Some(format!(
        "path:{}",
        std::fs::canonicalize(root).ok()?.display()
    ))
}

/// `owner/name` of the `origin` remote in a git `config`.
fn origin(config: &str) -> Option<String> {
    let mut in_origin = false;
    for line in config.lines().map(str::trim) {
        if let Some(section) = line.strip_prefix('[') {
            let words: Vec<&str> = section.trim_end_matches(']').split_whitespace().collect();
            in_origin = words == ["remote", "\"origin\""];
        } else if let Some((k, v)) = line.split_once('=').filter(|_| in_origin) {
            if k.trim() == "url" {
                return repo_of(v.trim());
            }
        }
    }
    None
}

/// `git@github.com:owner/name.git` and `https://host/owner/name` to
/// `owner/name`. A remote on this disk has none.
fn repo_of(url: &str) -> Option<String> {
    if url.starts_with('/') || url.starts_with('.') || url.starts_with("file:") {
        return None;
    }
    let url = url.trim_end_matches('/');
    let url = url.strip_suffix(".git").unwrap_or(url);
    let mut parts = url.rsplit(['/', ':']).filter(|p| !p.is_empty());
    let name = parts.next()?;
    let owner = parts.next()?;
    Some(format!("{owner}/{name}"))
}

fn read_small(path: &Path) -> Option<String> {
    let mut text = String::new();
    std::fs::File::open(path)
        .ok()?
        .take(GIT_FILE_MAX)
        .read_to_string(&mut text)
        .ok()?;
    Some(text)
}

/// `path` with its symlinks resolved, one `lstat` per component, as
/// Python's `os.path.realpath` does it. `std::fs::canonicalize` asks the
/// volume for its free space on macOS, which costs milliseconds a folder on
/// an external drive. `None` when part of it doesn't exist.
#[cfg(unix)]
pub(crate) fn real_path(path: &Path) -> Option<PathBuf> {
    let mut out = PathBuf::from("/");
    let mut todo: Vec<std::ffi::OsString> = path
        .components()
        .rev()
        .map(|c| c.as_os_str().to_owned())
        .collect();
    let mut links = 0;
    while let Some(part) = todo.pop() {
        match Path::new(&part).components().next()? {
            Component::RootDir => out = PathBuf::from("/"),
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            _ => {
                let next = out.join(&part);
                if std::fs::symlink_metadata(&next)
                    .ok()?
                    .file_type()
                    .is_symlink()
                {
                    links += 1;
                    if links > 40 {
                        return None;
                    }
                    let target = std::fs::read_link(&next).ok()?;
                    todo.extend(target.components().rev().map(|c| c.as_os_str().to_owned()));
                } else {
                    out = next;
                }
            }
        }
    }
    Some(out)
}

/// On Windows, `canonicalize` itself. The walk above loses the drive at the
/// root, and only `canonicalize` expands short names (`RUNNER~1`) the way
/// ttyld's other canonical paths do.
#[cfg(not(unix))]
pub(crate) fn real_path(path: &Path) -> Option<PathBuf> {
    std::fs::canonicalize(path).ok()
}

/// `path` with `.` and `..` worked out, without touching the disk.
fn normal(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in path.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origin_reads_owner_and_name_from_each_url_form() {
        let cfg =
            |url: &str| format!("[core]\n\tbare = false\n[remote \"origin\"]\n\turl = {url}\n");
        assert_eq!(
            origin(&cfg("git@github.com:acme/shop.git")).as_deref(),
            Some("acme/shop")
        );
        assert_eq!(
            origin(&cfg("https://github.com/acme/shop")).as_deref(),
            Some("acme/shop")
        );
        assert_eq!(
            origin(&cfg("ssh://git@host:22/acme/shop.git/")).as_deref(),
            Some("acme/shop")
        );
        assert_eq!(origin(&cfg("/srv/git/shop.git")), None);
        assert_eq!(
            origin("[remote \"upstream\"]\n\turl = git@github.com:a/b.git\n"),
            None
        );
    }

    #[test]
    #[cfg(unix)]
    fn real_path_follows_relative_and_absolute_links_as_canonicalize_does() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("code/shop/src")).unwrap();
        std::os::unix::fs::symlink("code/shop", root.join("rel")).unwrap();
        std::os::unix::fs::symlink(root.join("rel"), root.join("abs")).unwrap();
        std::os::unix::fs::symlink("../code", root.join("code/shop/up")).unwrap();
        for path in [
            root.join("rel/src"),
            root.join("abs/src"),
            root.join("abs/up/shop/./src"),
            root.join("code/shop/src/.."),
            PathBuf::from("/tmp"),
        ] {
            assert_eq!(
                real_path(&path),
                std::fs::canonicalize(&path).ok(),
                "{path:?}"
            );
        }
        assert_eq!(real_path(&root.join("abs/missing")), None);
    }
}
