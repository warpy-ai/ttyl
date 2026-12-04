//! Folders for the workspace form: the native "choose a folder" sheet, a
//! look at what a folder holds (a git checkout, `.env` files), and reading
//! one of those `.env` files so its variables can be imported.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

/// The largest `.env` file read.
const MAX_ENV_BYTES: u64 = 256 * 1024;

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

fn expand(raw: &str) -> PathBuf {
    match (raw.strip_prefix('~'), home()) {
        (Some(""), Some(h)) => h,
        (Some(rest), Some(h)) if rest.starts_with('/') => h.join(&rest[1..]),
        _ => PathBuf::from(raw),
    }
}

/// `/Users/me/code/app` as `~/code/app`.
fn tilde(p: &Path) -> String {
    if let Some(rest) = home().and_then(|h| p.strip_prefix(h).ok().map(Path::to_path_buf)) {
        if rest.as_os_str().is_empty() {
            return "~".into();
        }
        return format!("~/{}", rest.display());
    }
    p.display().to_string()
}

/// Puts text on the clipboard (a GitHub sign-in code) with `pbcopy`.
#[tauri::command]
pub fn copy_text(text: String) -> Result<(), String> {
    if text.len() > 4096 {
        return Err("too long to copy".into());
    }
    pbcopy(text.as_bytes())
}

/// Puts text on the clipboard with `pbcopy`.
pub fn pbcopy(text: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let mut child = std::process::Command::new("pbcopy")
        .stdin(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    child
        .stdin
        .take()
        .ok_or("no stdin")?
        .write_all(text)
        .map_err(|e| e.to_string())?;
    let status = child.wait().map_err(|e| e.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err("pbcopy failed".into())
    }
}

/// The clipboard's text, with `pbpaste`: ⌘⇧V in the input bar pastes a
/// long text inline, which the webview has no menu item for.
#[tauri::command]
pub fn paste_text() -> Result<String, String> {
    let out = std::process::Command::new("pbpaste")
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err("pbpaste failed".into());
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Opens the macOS folder picker. `None` when the owner cancels.
#[tauri::command]
pub async fn pick_folder(app: AppHandle, start: Option<String>) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app
        .dialog()
        .file()
        .set_title(ttyl_api::i18n::tr("Choose a folder"))
        .set_can_create_directories(true);
    if let Some(dir) = start.map(|s| expand(s.trim())).filter(|p| p.is_dir()) {
        dialog = dialog.set_directory(dir);
    }
    dialog.pick_folder(move |picked| {
        let _ = tx.send(picked.and_then(|p| p.into_path().ok()));
    });
    let picked = rx.await.map_err(|e| e.to_string())?;
    Ok(picked.map(|p| tilde(&p)))
}

/// The input bar's `+` menu: files and photos, or (`folders`) folders, to
/// attach. Paths come back absolute, as Finder drops do: ttyld only takes
/// full paths. `None` when the owner cancels.
#[tauri::command]
pub async fn pick_files(app: AppHandle, folders: bool) -> Result<Option<Vec<String>>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let dialog = app
        .dialog()
        .file()
        .set_title(if folders {
            ttyl_api::i18n::tr("Attach folders")
        } else {
            ttyl_api::i18n::tr("Attach files or photos")
        });
    let done = move |picked: Option<Vec<tauri_plugin_dialog::FilePath>>| {
        let paths = picked.map(|list| {
            list.into_iter()
                .filter_map(|p| p.into_path().ok())
                .map(|p| p.display().to_string())
                .collect::<Vec<_>>()
        });
        let _ = tx.send(paths);
    };
    if folders {
        dialog.pick_folders(done);
    } else {
        dialog.pick_files(done);
    }
    rx.await.map_err(|e| e.to_string())
}

/// Opens the macOS file picker for files with these extensions (a
/// `.code-workspace`). `None` when the owner cancels.
#[tauri::command]
pub async fn pick_file(
    app: AppHandle,
    start: Option<String>,
    extensions: Vec<String>,
) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let exts: Vec<&str> = extensions.iter().map(String::as_str).collect();
    let mut dialog = app
        .dialog()
        .file()
        .set_title(ttyl_api::i18n::tr("Choose a file"))
        .add_filter("Workspace", &exts);
    if let Some(dir) = start.map(|s| expand(s.trim())).filter(|p| p.is_dir()) {
        dialog = dialog.set_directory(dir);
    }
    dialog.pick_file(move |picked| {
        let _ = tx.send(picked.and_then(|p| p.into_path().ok()));
    });
    let picked = rx.await.map_err(|e| e.to_string())?;
    Ok(picked.map(|p| tilde(&p)))
}

#[derive(Debug, Default, Serialize, PartialEq)]
pub struct FolderInfo {
    pub exists: bool,
    /// The folder is a git checkout.
    pub git: bool,
    /// `.env`, `.env.local`… in it, `.env` first.
    pub env_files: Vec<String>,
}

fn is_env_name(name: &str) -> bool {
    (name == ".env" || name.starts_with(".env.")) && !name.contains('/')
}

pub fn inspect(dir: &Path) -> FolderInfo {
    if !dir.is_dir() {
        return FolderInfo::default();
    }
    let mut env_files: Vec<String> = std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
                .filter_map(|e| e.file_name().into_string().ok())
                .filter(|n| is_env_name(n))
                .collect()
        })
        .unwrap_or_default();
    // `.env` first, examples last, the rest by name.
    env_files.sort_by_key(|n| {
        let example = [".example", ".sample", ".template", ".dist"]
            .iter()
            .any(|s| n.ends_with(s));
        (n != ".env", example, n.clone())
    });
    env_files.truncate(12);
    FolderInfo {
        exists: true,
        git: dir.join(".git").exists(),
        env_files,
    }
}

#[tauri::command]
pub fn inspect_folder(dir: String) -> FolderInfo {
    inspect(&expand(dir.trim()))
}

pub fn read_env(dir: &Path, name: &str) -> Result<String, String> {
    if !is_env_name(name) || name.contains("..") {
        return Err(format!("{name} isn't a .env file"));
    }
    let path = dir.join(name);
    let meta = std::fs::metadata(&path).map_err(|e| format!("{name}: {e}"))?;
    if !meta.is_file() {
        return Err(format!("{name} isn't a file"));
    }
    if meta.len() > MAX_ENV_BYTES {
        return Err(format!("{name} is too big to be a .env file"));
    }
    std::fs::read_to_string(&path).map_err(|e| format!("{name}: {e}"))
}

/// The text of one `.env` file in a folder, for the form to parse.
#[tauri::command]
pub fn read_env_file(dir: String, name: String) -> Result<String, String> {
    read_env(&expand(dir.trim()), &name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_env_files_and_git() {
        let tmp = std::env::temp_dir().join(format!("ttyl-folders-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join(".git")).unwrap();
        for n in [".env.local", ".env", ".env.example", ".envrc", "README.md"] {
            std::fs::write(tmp.join(n), "A=1\n").unwrap();
        }
        std::fs::create_dir_all(tmp.join(".env.d")).unwrap();
        let info = inspect(&tmp);
        assert!(info.exists && info.git);
        assert_eq!(info.env_files, [".env", ".env.local", ".env.example"]);
        assert_eq!(read_env(&tmp, ".env").unwrap(), "A=1\n");
        assert!(read_env(&tmp, "README.md").is_err());
        assert!(read_env(&tmp, ".env/../README.md").is_err());
        assert!(!inspect(&tmp.join("nope")).exists);
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
