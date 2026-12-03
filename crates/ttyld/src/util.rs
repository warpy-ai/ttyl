use rand::RngExt;

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

const ALPHABET: &[u8] = b"abcdefghijkmnopqrstuvwxyz23456789";

/// A short random id with a prefix, like `c_k3x9qd2mwa`.
pub fn new_id(prefix: &str) -> String {
    let mut rng = rand::rng();
    let tail: String = (0..10)
        .map(|_| ALPHABET[rng.random_range(0..ALPHABET.len())] as char)
        .collect();
    format!("{prefix}_{tail}")
}

/// A 256-bit secret, hex encoded.
pub fn new_secret() -> String {
    let bytes: [u8; 32] = rand::rng().random();
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Compares two secrets without leaking where they differ.
pub fn secrets_match(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// `~` and `~/…` as the home folder; anything else as it is.
pub fn expand_home(raw: &str) -> std::path::PathBuf {
    match raw.strip_prefix('~') {
        Some("") => crate::paths::home(),
        Some(rest) if rest.starts_with('/') => crate::paths::home().join(&rest[1..]),
        _ => std::path::PathBuf::from(raw),
    }
}

/// Writes a file readable only by the owner.
pub fn write_private(path: &std::path::Path, contents: &str) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(path)?;
    f.write_all(contents.as_bytes())?;
    // `mode` only applies on create; tighten an existing file too.
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
}

/// This machine's name, as clients show it ("Lucas's MacBook Pro").
pub fn host_name() -> String {
    let run = |cmd: &str, args: &[&str]| {
        std::process::Command::new(cmd)
            .args(args)
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
            .filter(|s| !s.is_empty())
    };
    if cfg!(target_os = "macos") {
        if let Some(n) = run("/usr/sbin/scutil", &["--get", "ComputerName"]) {
            return n;
        }
    }
    run("hostname", &[]).unwrap_or_else(|| "this computer".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_and_secrets() {
        let a = new_id("c");
        assert!(a.starts_with("c_") && a.len() == 12);
        assert_ne!(a, new_id("c"));
        let s = new_secret();
        assert_eq!(s.len(), 64);
        assert!(secrets_match(&s, &s.clone()));
        assert!(!secrets_match(&s, &new_secret()));
        assert!(!secrets_match("ab", "abc"));
    }
}
