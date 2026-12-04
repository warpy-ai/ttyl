//! Which Chromium to run. Installed browsers come first, so nothing is
//! downloaded when the owner already has one; ttyl runs it headless with a
//! profile of its own, apart from their windows, logins and tabs. Only with
//! none installed does it use a `chrome-headless-shell` in its data folder.

use std::path::{Path, PathBuf};

/// Installed Chromium browsers on a Mac, in the order tried.
const MAC_APPS: &[&str] = &[
    "Google Chrome.app/Contents/MacOS/Google Chrome",
    "Chromium.app/Contents/MacOS/Chromium",
    "Brave Browser.app/Contents/MacOS/Brave Browser",
    "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "Vivaldi.app/Contents/MacOS/Vivaldi",
    "Opera.app/Contents/MacOS/Opera",
    "Arc.app/Contents/MacOS/Arc",
];

/// The same on Linux, looked up on `PATH`.
const LINUX_BINS: &[&str] = &[
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "brave-browser",
    "microsoft-edge",
];

/// The browser to run: `TTYL_BROWSER_BIN`, an installed Chromium, then a
/// `chrome-headless-shell` under `data_dir/browser/`. The error says what
/// to install.
pub fn chromium(data_dir: &Path) -> Result<PathBuf, String> {
    if let Some(p) = std::env::var_os("TTYL_BROWSER_BIN") {
        let p = PathBuf::from(p);
        return if p.is_file() {
            Ok(p)
        } else {
            Err(format!(
                "TTYL_BROWSER_BIN names {}, which isn't a file",
                p.display()
            ))
        };
    }
    let home = crate::paths::home();
    let path = std::env::var_os("PATH").unwrap_or_default();
    installed(&home, &std::env::split_paths(&path).collect::<Vec<_>>())
        .or_else(|| headless_shell(&data_dir.join("browser")))
        .ok_or_else(|| {
            "no Chromium browser found: install Chrome, Brave, Edge or Chromium, \
             and ttyl runs it headless with a profile of its own"
                .into()
        })
}

/// The first installed browser: an app in /Applications or ~/Applications
/// on a Mac, a known name on `path` elsewhere.
fn installed(home: &Path, path: &[PathBuf]) -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        let roots = [PathBuf::from("/Applications"), home.join("Applications")];
        MAC_APPS
            .iter()
            .flat_map(|app| roots.iter().map(move |r| r.join(app)))
            .find(|p| p.is_file())
    } else {
        LINUX_BINS
            .iter()
            .flat_map(|b| path.iter().map(move |d| d.join(b)))
            .find(|p| p.is_file())
    }
}

/// A Chrome for Testing `chrome-headless-shell` unpacked anywhere under `dir`.
fn headless_shell(dir: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    for e in entries.flatten() {
        let p = e.path();
        if p.is_dir() {
            if let Some(found) = headless_shell(&p) {
                return Some(found);
            }
        } else if p.file_name().is_some_and(|n| n == "chrome-headless-shell") {
            return Some(p);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_downloaded_headless_shell_is_found_anywhere_under_its_folder() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(headless_shell(dir.path()), None);
        let bin = dir
            .path()
            .join("chrome-headless-shell-mac-arm64")
            .join("chrome-headless-shell");
        std::fs::create_dir_all(bin.parent().unwrap()).unwrap();
        std::fs::write(&bin, "").unwrap();
        assert_eq!(headless_shell(dir.path()), Some(bin));
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn on_linux_a_known_browser_on_path_is_found() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(installed(dir.path(), &[dir.path().into()]), None);
        std::fs::write(dir.path().join("chromium"), "").unwrap();
        assert_eq!(
            installed(dir.path(), &[dir.path().into()]),
            Some(dir.path().join("chromium"))
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn on_a_mac_an_app_in_the_home_applications_folder_is_found() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("Applications").join(MAC_APPS[2]);
        std::fs::create_dir_all(bin.parent().unwrap()).unwrap();
        std::fs::write(&bin, "").unwrap();
        // /Applications may hold a browser of its own, which is tried first.
        let found = installed(dir.path(), &[]).unwrap();
        assert!(
            found == bin || found.starts_with("/Applications"),
            "{found:?}"
        );
    }
}
