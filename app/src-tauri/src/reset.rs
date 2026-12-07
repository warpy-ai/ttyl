//! Settings → About "Reset this Mac": scripts/reset-local.sh, built in. It
//! stops ttyld and this app, wipes ttyl's state, and opens the app again for
//! a first run. The app itself and its macOS permissions stay.

use serde::Serialize;
use std::path::{Path, PathBuf};

const SCRIPT: &str = include_str!("../../../scripts/reset-local.sh");

/// The word the person types to confirm.
const CONFIRM: &str = "reset";

#[derive(Serialize)]
pub struct ResetReady {
    ready: bool,
}

/// The installed app's bundle, when this process runs from one. A dev build
/// has none, and resets from a checkout with scripts/reset-local.sh instead.
fn bundle_of(exe: &Path) -> Option<PathBuf> {
    exe.ancestors()
        .find(|p| p.extension().is_some_and(|e| e == "app"))
        .map(Path::to_path_buf)
}

fn bundle() -> Option<PathBuf> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    bundle_of(&std::env::current_exe().ok()?)
}

#[tauri::command]
pub fn reset_ready() -> ResetReady {
    ResetReady {
        ready: bundle().is_some(),
    }
}

fn confirmed(typed: &str) -> bool {
    typed.trim().eq_ignore_ascii_case(CONFIRM)
}

/// Starts the wipe beside this process; the script stops it, so this
/// returns only if the wipe could not start.
#[tauri::command]
pub fn reset_mac(typed: String) -> Result<(), String> {
    if !confirmed(&typed) {
        return Err(format!("type {CONFIRM} to confirm"));
    }
    let app = bundle().ok_or("only the installed app can reset this Mac")?;
    let dir = std::env::temp_dir();
    let script = dir.join("ttyl-reset.sh");
    std::fs::write(&script, SCRIPT).map_err(|e| e.to_string())?;
    let log = std::fs::File::create(dir.join("ttyl-reset.log")).map_err(|e| e.to_string())?;
    let mut cmd = std::process::Command::new("/bin/sh");
    cmd.arg(&script)
        .args(["--yes", "--keep-app", "--then-open"])
        .arg(&app)
        .stdin(std::process::Stdio::null())
        .stdout(log.try_clone().map_err(|e| e.to_string())?)
        .stderr(log);
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    cmd.spawn().map(drop).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_typed_word_confirms() {
        assert!(confirmed("reset"));
        assert!(confirmed(" Reset\n"));
        assert!(!confirmed(""));
        assert!(!confirmed("yes"));
    }

    #[test]
    fn the_bundle_is_the_app_folder_around_the_binary() {
        assert_eq!(
            bundle_of(Path::new("/Applications/ttyl.app/Contents/MacOS/ttyl-app")),
            Some(PathBuf::from("/Applications/ttyl.app"))
        );
        assert_eq!(
            bundle_of(Path::new("/src/ttyl/target/debug/ttyl-app")),
            None
        );
    }

    /// Runs the built-in script with `--files-only` against a made-up home, so
    /// no process, keychain item or real file is touched.
    #[cfg(unix)]
    #[test]
    fn the_wipe_takes_ttyls_files_and_keeps_the_rest() {
        let home = std::env::temp_dir().join(format!("ttyl-reset-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let ttyl = [
            "Library/Application Support/ttyl/ttyl.db",
            "ttyl/profiles/default/CLAUDE.md",
            "Library/Logs/ttyl/ttyld.log",
            "Library/LaunchAgents/ai.warpy.ttyl.ttyld.plist",
            "Library/WebKit/ai.warpy.ttyl/LocalStorage/x",
            "Library/Preferences/ai.warpy.ttyl.plist",
        ];
        let kept = [
            "Applications/ttyl.app/Contents/Info.plist",
            "Library/Application Support/other/keep",
            "Library/LaunchAgents/com.example.plist",
            ".claude/projects/-Users-me-ttyl-profiles-default/log",
        ];
        for f in ttyl.iter().chain(&kept) {
            let p = home.join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, b"x").unwrap();
        }
        let script = home.join("reset.sh");
        std::fs::write(&script, SCRIPT).unwrap();
        let out = std::process::Command::new("/bin/sh")
            .arg(&script)
            .args(["--yes", "--files-only", "--keep-app"])
            .env("HOME", &home)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        for f in ttyl {
            assert!(!home.join(f).exists(), "{f} should be gone");
        }
        for f in kept {
            assert!(home.join(f).exists(), "{f} should stay");
        }
        std::fs::remove_dir_all(&home).unwrap();
    }
}
