//! Read-only project browsing. Root names come from ttyld's workspace layout,
//! and every file or directory is opened relative to its checked root.
use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};

use base64::Engine as _;
use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt, OpenOptionsSyncExt};
use cap_std::ambient_authority;
use cap_std::fs::{Dir, Metadata, OpenOptions};
use ttyl_api::api::{FileRead, TreeEntry, TreeView};

use super::{set, turn_changes::root_name, workspaces, Core, CoreError, Result};

pub(super) const MAX_ENTRIES: usize = 2_000;
pub(super) const MAX_FILE_BYTES: usize = 2_000_000;
/// A game's sprite sheets run to several megabytes.
pub(super) const MAX_IMAGE_BYTES: usize = 16_000_000;

struct Root {
    name: String,
    path: PathBuf,
    worktree: bool,
}

pub(crate) struct TreeRoots(Vec<Root>);

/// Whether `read` sends this file's own bytes: a raster image.
fn raster(mime: Option<&str>) -> bool {
    mime.is_some_and(|kind| kind.starts_with("image/") && kind != "image/svg+xml")
}

impl TreeRoots {
    fn add_shared(&mut self, dirs: Vec<PathBuf>) {
        for (path, stem) in dirs.iter().zip(set::folder_names(&dirs)) {
            if self.0.iter().any(|root| root.path == *path) {
                continue;
            }
            let mut name = stem.clone();
            let mut suffix = 2;
            while self.0.iter().any(|root| root.name == name) {
                name = format!("{stem}-{suffix}");
                suffix += 1;
            }
            self.0.push(Root {
                name,
                path: path.clone(),
                worktree: false,
            });
        }
    }

    fn select<'a>(&self, path: &'a str) -> Result<(OpenRoot, &'a Path)> {
        let (name, rest) = path.split_once('/').unwrap_or((path, ""));
        let rest = Path::new(rest);
        if name.is_empty() || name == ".." {
            return Err(forbidden());
        }
        check_relative(rest)?;
        let root = self
            .0
            .iter()
            .find(|root| root.name == name)
            .ok_or_else(forbidden)?;
        Ok((root.open()?, rest))
    }

    pub(crate) fn list(&self, path: String) -> Result<TreeView> {
        if path.is_empty() {
            return Ok(TreeView {
                roots: self.0.iter().map(|root| root.name.clone()).collect(),
                path,
                entries: Vec::new(),
                more: 0,
            });
        }
        let (root, rest) = self.select(&path)?;
        let relative = root.resolve(rest)?;
        let directory = descend(root.dir.try_clone()?, &relative)?;
        let mut names = BTreeMap::new();
        let mut more = 0u32;
        for entry in directory.entries().map_err(fs_error)? {
            let entry = entry.map_err(fs_error)?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if check_relative(Path::new(&name)).is_err() {
                continue;
            }
            names.insert(name, entry);
            if names.len() > MAX_ENTRIES {
                names.pop_last();
                more = more.saturating_add(1);
            }
        }

        let mut entries = Vec::with_capacity(names.len());
        for (name, entry) in names {
            let ty = entry.file_type().map_err(fs_error)?;
            let link = ty.is_symlink();
            let metadata = if link {
                root.resolve(&relative.join(&name))
                    .and_then(|resolved| root.metadata(&resolved))
                    .ok()
            } else {
                Some(entry.metadata().map_err(fs_error)?)
            };
            entries.push(TreeEntry {
                name,
                dir: metadata.as_ref().is_some_and(Metadata::is_dir),
                size: metadata.filter(Metadata::is_file).map_or(0, |m| m.len()),
                link,
            });
        }
        Ok(TreeView {
            roots: Vec::new(),
            path,
            entries,
            more,
        })
    }

    /// The roots' names.
    pub(super) fn names(&self) -> impl Iterator<Item = &str> {
        self.0.iter().map(|root| root.name.as_str())
    }

    /// Whether `path` (`<root>/<rest>`) is a file `read` would open.
    pub(super) fn is_file(&self, path: &str) -> bool {
        self.select(path)
            .and_then(|(root, rest)| root.metadata(&root.resolve(rest)?))
            .is_ok_and(|m| m.is_file())
    }

    /// `<root>/<rest>` for an absolute path inside a root, either one
    /// spelled through a link.
    pub(super) fn relative(&self, path: &Path) -> Option<String> {
        let path = path.canonicalize().ok()?;
        self.0.iter().find_map(|root| {
            let base = root.path.canonicalize().ok()?;
            // Tree paths use `/` on Windows too.
            let mut out = root.name.clone();
            for part in path.strip_prefix(base).ok()?.components() {
                out.push('/');
                out.push_str(part.as_os_str().to_str()?);
            }
            Some(out)
        })
    }

    pub(crate) fn read(&self, path: String) -> Result<FileRead> {
        if path.is_empty() {
            return Err(CoreError::BadRequest("a file path is required".into()));
        }
        let (root, rest) = self.select(&path)?;
        let relative = root.resolve(rest)?;
        let name = relative.file_name().ok_or_else(not_a_file)?;
        let directory = descend(
            root.dir.try_clone()?,
            relative.parent().unwrap_or(Path::new("")),
        )?;
        if !directory
            .symlink_metadata(name)
            .map_err(fs_error)?
            .is_file()
        {
            return Err(not_a_file());
        }
        let mut options = OpenOptions::new();
        options.read(true).follow(FollowSymlinks::No);
        // A regular file replaced by a FIFO must not stall a blocking worker.
        options.nonblock(true);
        let file = directory.open_with(name, &options).map_err(fs_error)?;
        let metadata = file.metadata().map_err(fs_error)?;
        if !metadata.is_file() {
            return Err(not_a_file());
        }

        let size = metadata.len();
        let mime = rest
            .file_name()
            .and_then(|name| name.to_str())
            .and_then(super::known_content_type)
            .map(str::to_owned);
        let cap = if raster(mime.as_deref()) && size <= MAX_IMAGE_BYTES as u64 {
            MAX_IMAGE_BYTES
        } else {
            MAX_FILE_BYTES
        };
        let mut bytes = Vec::new();
        file.take(cap as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(fs_error)?;
        let cut = size > cap as u64 || bytes.len() > cap;
        bytes.truncate(cap);
        // SVG is previewed as UTF-8 in an image element. Only send raw bytes
        // for known raster formats, using the same confined, capped read.
        let data = (!cut && raster(mime.as_deref()))
            .then(|| base64::engine::general_purpose::STANDARD.encode(&bytes));
        let abs = root.canonical.join(&relative).to_str().map(str::to_owned);
        let text = match std::str::from_utf8(&bytes) {
            Ok(text) => Some(text.to_owned()),
            // Only a partial character at the preview boundary is allowed.
            Err(error) if cut && bytes.len() == cap && error.error_len().is_none() => {
                bytes.truncate(error.valid_up_to());
                String::from_utf8(bytes).ok()
            }
            Err(_) => None,
        };
        Ok(FileRead {
            path,
            size,
            binary: text.is_none(),
            text,
            cut,
            mime,
            data,
            abs,
        })
    }
}

impl Core {
    pub(crate) fn mate_tree_roots(&self, id: &str) -> Result<TreeRoots> {
        let (mate_dir, layout) = self.layout_of(id)?;
        let mut roots = TreeRoots(
            layout
                .repos
                .iter()
                .map(|repo| {
                    let path = set::worktree_path(&mate_dir, &layout.repos, repo);
                    Root {
                        name: root_name(&mate_dir, &path),
                        path,
                        worktree: true,
                    }
                })
                .collect(),
        );

        if layout.repos.is_empty() {
            // In shared mode add_dirs includes the mate's support folder.
            // Expose it only when it is also where the mate works.
            let shared = std::iter::once(layout.cwd.clone())
                .chain(layout.add_dirs)
                .filter(|dir| dir != &mate_dir)
                .collect::<Vec<_>>();
            if shared.is_empty() || layout.cwd == mate_dir {
                roots.0.push(Root {
                    name: root_name(&mate_dir, &mate_dir),
                    path: mate_dir,
                    worktree: true,
                });
            }
            roots.add_shared(shared);
        } else {
            roots.add_shared(layout.shared);
        }
        Ok(roots)
    }

    pub(crate) fn workspace_tree_roots(&self, n: u32) -> Result<TreeRoots> {
        workspaces::check_n(n)?;
        // This is the same dir list WorkspaceView exposes. Source-derived
        // repositories and folders are resolved only for the mate layout.
        let dirs = workspaces::load(&self.lock().db, n).dirs;
        let mut roots = TreeRoots(Vec::new());
        roots.add_shared(dirs);
        Ok(roots)
    }
}

struct OpenRoot {
    canonical: PathBuf,
    dir: Dir,
}

impl Root {
    fn open(&self) -> Result<OpenRoot> {
        if self.worktree {
            // ttyld assigns these folders. A symlink cannot stand in for one.
            let name = self.path.file_name().ok_or_else(forbidden)?;
            let parent = self.path.parent().ok_or_else(forbidden)?;
            let parent = fs::canonicalize(parent).map_err(fs_error)?;
            let dir = open_absolute_dir(&parent)?;
            check_relative(Path::new(name))?;
            if dir.symlink_metadata(name).map_err(fs_error)?.is_symlink() {
                return Err(forbidden());
            }
            return Ok(OpenRoot {
                canonical: parent.join(name),
                dir: dir.open_dir_nofollow(name).map_err(fs_error)?,
            });
        }
        let canonical = fs::canonicalize(&self.path).map_err(fs_error)?;
        let dir = open_absolute_dir(&canonical)?;
        Ok(OpenRoot { canonical, dir })
    }
}

/// Open the canonical root from the filesystem's root, refusing symlink
/// replacements even in its parent components.
fn open_absolute_dir(canonical: &Path) -> Result<Dir> {
    let filesystem_root = canonical.ancestors().last().ok_or_else(forbidden)?;
    let relative = canonical
        .strip_prefix(filesystem_root)
        .map_err(|_| forbidden())?;
    check_relative(relative)?;
    let start = Dir::open_ambient_dir(filesystem_root, ambient_authority()).map_err(fs_error)?;
    descend(start, relative)
}

impl OpenRoot {
    /// Canonicalize each requested prefix. An escaping link is forbidden
    /// even when the remaining suffix does not exist.
    fn resolve(&self, path: &Path) -> Result<PathBuf> {
        let mut current = self.canonical.clone();
        let mut relative = PathBuf::new();
        for part in path.components() {
            let Component::Normal(name) = part else {
                continue; // check_relative already validated the requested path.
            };
            current.push(name);
            let metadata = fs::symlink_metadata(&current).map_err(fs_error)?;
            current = fs::canonicalize(&current).map_err(|error| {
                if metadata.is_symlink() {
                    forbidden()
                } else {
                    fs_error(error)
                }
            })?;
            relative = current
                .strip_prefix(&self.canonical)
                .map_err(|_| forbidden())?
                .to_path_buf();
            check_relative(&relative)?;
        }
        Ok(relative)
    }

    fn metadata(&self, relative: &Path) -> Result<Metadata> {
        match (relative.parent(), relative.file_name()) {
            (Some(parent), Some(name)) => descend(self.dir.try_clone()?, parent)?
                .symlink_metadata(name)
                .map_err(fs_error),
            _ => self.dir.dir_metadata().map_err(fs_error),
        }
    }
}

fn descend(mut dir: Dir, path: &Path) -> Result<Dir> {
    for component in path.components() {
        dir = dir
            .open_dir_nofollow(component.as_os_str())
            .map_err(fs_error)?;
    }
    Ok(dir)
}

fn check_relative(path: &Path) -> Result<()> {
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::Normal(name) if !blocked_name(name) => {}
            _ => return Err(forbidden()),
        }
    }
    Ok(())
}

fn blocked_name(name: &std::ffi::OsStr) -> bool {
    let name = name.to_string_lossy();
    if name.contains('\0') {
        return true;
    }
    if cfg!(windows) {
        // Win32 also accepts trailing-dot/space aliases and stream syntax.
        name.contains(':')
            || name
                .trim_end_matches(['.', ' '])
                .eq_ignore_ascii_case(".git")
    } else {
        name.eq_ignore_ascii_case(".git")
    }
}

fn forbidden() -> CoreError {
    CoreError::Forbidden("path is outside the accessible project files".into())
}

fn not_a_file() -> CoreError {
    CoreError::BadRequest("path must name a regular file".into())
}

fn fs_error(error: io::Error) -> CoreError {
    match error.kind() {
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory => {
            CoreError::NotFound("project path not found".into())
        }
        io::ErrorKind::PermissionDenied => forbidden(),
        _ => CoreError::Internal(error.into()),
    }
}
