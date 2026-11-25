//! Default locations. On macOS these follow docs/SPEC.md; elsewhere (CI and
//! development on Linux) they follow XDG.

use std::path::PathBuf;

fn home() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/tmp"))
}

/// `~/Library/Application Support/Clippy` on macOS.
pub fn data_dir() -> PathBuf {
    if cfg!(target_os = "macos") {
        home().join("Library/Application Support/Clippy")
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home().join(".local/share"))
            .join("clippy")
    }
}

pub fn socket_path() -> PathBuf {
    data_dir().join("clippyd.sock")
}

/// `~/Clippy/profiles`.
pub fn profiles_dir() -> PathBuf {
    home().join("Clippy/profiles")
}
