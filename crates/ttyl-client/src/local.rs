//! The connection between ttyld and a client on the same machine. Both
//! sides name it by ttyld's socket path (`<data dir>/ttyld.sock`):
//!
//! - On macOS and Linux it is a Unix socket at that path. ttyld makes it
//!   mode 0600.
//! - On Windows it is a named pipe whose name [`pipe_name`] derives from
//!   that path, so two ttylds with different data folders get different
//!   pipes. ttyld lets only the current user open it.

use std::io;
use std::path::Path;

/// A connected client stream.
#[cfg(unix)]
pub type LocalStream = tokio::net::UnixStream;
/// A connected client stream.
#[cfg(windows)]
pub type LocalStream = tokio::net::windows::named_pipe::NamedPipeClient;

/// Connects to whatever listens at `socket`.
#[cfg(unix)]
pub async fn connect(socket: &Path) -> io::Result<LocalStream> {
    tokio::net::UnixStream::connect(socket).await
}

/// Connects to whatever listens at `socket`.
#[cfg(windows)]
pub async fn connect(socket: &Path) -> io::Result<LocalStream> {
    use tokio::net::windows::named_pipe::ClientOptions;
    // Every instance of the pipe is taken until ttyld creates the next one,
    // which it does as soon as it accepts a connection.
    const ERROR_PIPE_BUSY: i32 = 231;
    let name = pipe_name(socket);
    let mut tries = 0;
    loop {
        match ClientOptions::new().open(&name) {
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) && tries < 50 => {
                tries += 1;
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            r => return r,
        }
    }
}

/// The named pipe for `socket`: `\\.\pipe\ttyl-<hash of the path>`. A
/// path that already is a pipe name (a worker's `TTYL_TOOLS_SOCKET`) is
/// used as it is. Only Windows has pipes, so `socket` is read the way
/// Windows reads a path: either slash, any case, and with or without the
/// `\\?\` that `canonicalize` adds all name one pipe.
pub fn pipe_name(socket: &Path) -> String {
    const PREFIX: &str = r"\\.\pipe\";
    let path = socket.to_string_lossy();
    let key = path.replace('/', r"\").to_ascii_lowercase();
    if key.starts_with(PREFIX) {
        return path.into_owned();
    }
    let key = key.strip_prefix(r"\\?\").unwrap_or(&key);
    // FNV-1a: stable across builds and Rust versions, unlike `DefaultHasher`,
    // so the app, the CLI and ttyld always agree.
    let hash = key.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| {
        (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
    });
    format!("{PREFIX}ttyl-{hash:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_data_folder_has_its_own_pipe() {
        let a = pipe_name(Path::new(r"C:\Users\me\AppData\Local\ttyl\ttyld.sock"));
        let b = pipe_name(Path::new(r"C:\Users\me\dev-ttyl\ttyld.sock"));
        assert!(a.starts_with(r"\\.\pipe\ttyl-"), "{a}");
        assert_ne!(a, b);
        assert_eq!(
            a,
            pipe_name(Path::new(r"C:\Users\me\AppData\Local\ttyl\ttyld.sock"))
        );
    }

    #[test]
    fn every_spelling_of_a_path_names_one_pipe() {
        let pipe = pipe_name(Path::new(r"C:\Users\me\AppData\Local\ttyl\ttyld.sock"));
        for spelling in [
            r"c:\users\ME\appdata\local\TTYL\ttyld.sock",
            "C:/Users/me/AppData/Local/ttyl/ttyld.sock",
            r"\\?\C:\Users\me\AppData\Local\ttyl\ttyld.sock",
        ] {
            assert_eq!(pipe_name(Path::new(spelling)), pipe, "{spelling}");
        }
    }

    #[test]
    fn a_pipe_name_is_kept() {
        for name in [r"\\.\pipe\ttyl-worker-1", r"\\.\PIPE\ttyl-worker-1"] {
            assert_eq!(pipe_name(Path::new(name)), name);
        }
    }
}
