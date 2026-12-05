//! Default locations. On macOS these follow docs/SPEC.md; on Windows they
//! are in the user's profile; elsewhere (CI and development on Linux) they
//! follow XDG.

use std::path::PathBuf;

/// `HOME`, or `USERPROFILE` on Windows.
pub fn home() -> PathBuf {
    std::env::var_os(ttyl_setup::HOME_VAR)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/tmp"))
}

/// `~/Library/Application Support/ttyl` on macOS, `%LOCALAPPDATA%\ttyl`
/// on Windows.
pub fn data_dir() -> PathBuf {
    if cfg!(target_os = "macos") {
        home().join("Library/Application Support/ttyl")
    } else if cfg!(windows) {
        std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home().join("AppData").join("Local"))
            .join("ttyl")
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home().join(".local/share"))
            .join("ttyl")
    }
}

pub fn socket_path() -> PathBuf {
    data_dir().join("ttyld.sock")
}

/// `~/ttyl/profiles`.
pub fn profiles_dir() -> PathBuf {
    home().join("ttyl/profiles")
}

/// `~/ttyl/memory`.
pub fn memory_dir() -> PathBuf {
    home().join("ttyl/memory")
}

/// Claude Code's home: `CLAUDE_CONFIG_DIR`, else `~/.claude`.
pub fn claude_home() -> PathBuf {
    std::env::var_os("CLAUDE_CONFIG_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".claude"))
}

/// Codex's home: `CODEX_HOME`, else `~/.codex`.
pub fn codex_home() -> PathBuf {
    std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".codex"))
}

/// `~/.gemini`.
pub fn gemini_home() -> PathBuf {
    home().join(".gemini")
}
