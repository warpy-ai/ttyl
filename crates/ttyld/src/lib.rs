//! ttyld: the ttyl daemon. See docs/SPEC.md ("Gateway service").

pub mod agents;
pub mod alerts;
pub mod api;
pub mod awake;
pub mod browser;
pub mod core;
pub mod cron;
pub mod db;
pub mod direct;
pub mod engine;
pub mod federation;
pub mod github;
pub mod host;
pub mod http;
pub mod hub;
pub mod integrations;
#[cfg(windows)]
pub mod job;
pub mod limits;
pub mod mcp;
pub mod outlook;
pub mod paths;
#[cfg(windows)]
pub mod pipe;
pub mod preview;
pub mod procstats;
pub mod quote;
pub mod remote;
pub mod secrets;
pub mod startup;
pub mod status;
pub mod step_output;
pub mod stream;
pub mod terms;
pub mod util;

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

/// The app API's listener: a Unix socket, or the named pipe for it on
/// Windows.
#[cfg(unix)]
pub type Listener = tokio::net::UnixListener;
#[cfg(windows)]
pub type Listener = pipe::PipeListener;

/// Claims the app API's socket and serves on it. See [`claim_socket`] and
/// [`serve_listener`].
pub async fn serve_socket(core: Arc<core::Core>, socket: &Path) -> anyhow::Result<()> {
    // Tests and embedders keep the lock and pid file beside the socket.
    let dir = socket.parent().unwrap_or(Path::new("."));
    let (listener, _guard) = claim_socket(socket, dir).await?;
    serve_listener(core, listener).await
}

/// Serves the app API on a claimed socket until the future is dropped, and
/// runs the watchdog.
pub async fn serve_listener(core: Arc<core::Core>, listener: Listener) -> anyhow::Result<()> {
    let watchdog = Arc::clone(&core);
    tokio::spawn(async move {
        let mut every = tokio::time::interval(Duration::from_secs(5));
        loop {
            every.tick().await;
            let core = Arc::clone(&watchdog);
            let _ = tokio::task::spawn_blocking(move || core.tick()).await;
        }
    });

    // Pull requests mates linked: settles a mate when its work merges.
    let prs = Arc::clone(&core);
    tokio::spawn(async move {
        let mut every = tokio::time::interval(Duration::from_secs(30));
        loop {
            every.tick().await;
            prs.check_prs().await;
            prs.check_repo_events().await;
        }
    });

    // Worktrees and branches closed mates left behind (core/cleanup.rs),
    // once a day, each project's weekly memory pass (core/consolidate.rs)
    // when it is due, and call frames past their day (core/call.rs).
    let sweeper = Arc::clone(&core);
    tokio::spawn(async move {
        let mut every = tokio::time::interval(Duration::from_secs(3600));
        loop {
            every.tick().await;
            if sweeper.sweep_due() {
                let core = Arc::clone(&sweeper);
                let _ = tokio::task::spawn_blocking(move || core.sweep()).await;
            }
            let core = Arc::clone(&sweeper);
            let _ = tokio::task::spawn_blocking(move || {
                core.tick_memory_passes(crate::util::now_ms());
                core.prune_call_frames();
            })
            .await;
        }
    });

    axum::serve(listener, api::router(core)).await?;
    Ok(())
}

/// What a ttyld holds for its data directory while it runs: the socket it
/// bound (remembered by device and inode), a lock on `ttyld.lock` and its
/// pid in `ttyld.pid`, both in the data directory. Releasing it unlinks only
/// what is still this ttyld's, so a displaced ttyld that exits never takes
/// down the live one's socket (issue #487).
pub struct Guard {
    #[cfg(unix)]
    socket: std::path::PathBuf,
    dir: std::path::PathBuf,
    #[cfg(unix)]
    id: Option<(u64, u64)>,
    #[cfg(unix)]
    _lock: Option<std::fs::File>,
}

/// The pid file in data directory `dir`.
pub fn pid_file(dir: &Path) -> std::path::PathBuf {
    dir.join("ttyld.pid")
}

#[cfg(unix)]
fn id_of(path: &Path) -> Option<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    std::fs::symlink_metadata(path)
        .ok()
        .map(|m| (m.dev(), m.ino()))
}

impl Guard {
    /// Whether this ttyld no longer owns its data directory: the socket is
    /// gone or another ttyld's now, or the directory itself was removed.
    /// It then has nothing to serve and must retire, not run orphaned.
    #[cfg(unix)]
    pub fn displaced(&self) -> bool {
        let dir_gone = self.socket.parent().is_some_and(|d| !d.is_dir());
        // With no id remembered there is nothing to compare against.
        let gone_or_other = self.id.is_some() && id_of(&self.socket) != self.id;
        dir_gone || gone_or_other
    }

    #[cfg(not(unix))]
    pub fn displaced(&self) -> bool {
        false
    }

    /// Resolves once [`Guard::displaced`] turns true.
    pub async fn retired(&self) {
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            if self.displaced() {
                return;
            }
        }
    }

    /// Lets go of what is still ours: the socket only when it is the one
    /// this ttyld bound, the pid file only when it holds this pid.
    pub fn release(&self) {
        #[cfg(unix)]
        if self.id.is_some() && id_of(&self.socket) == self.id {
            let _ = std::fs::remove_file(&self.socket);
        }
        let pid = pid_file(&self.dir);
        if std::fs::read_to_string(&pid)
            .ok()
            .and_then(|t| t.trim().parse::<u32>().ok())
            == Some(std::process::id())
        {
            let _ = std::fs::remove_file(pid);
        }
    }
}

/// Takes the app API's socket (mode 0600), which only one ttyld per data
/// directory can hold. ttyld claims it before it opens the database or
/// starts a session: a second ttyld that got that far would start a second
/// worker for every mate, and they'd outlive it. Also takes the lock beside
/// it (in the data directory `dir`) and writes the pid file, so every ttyld of a data directory can be
/// found, not only the one on the socket.
#[cfg(unix)]
pub async fn claim_socket(socket: &Path, dir: &Path) -> anyhow::Result<(Listener, Guard)> {
    use std::os::fd::AsRawFd;
    use std::os::unix::fs::PermissionsExt;
    if let Some(parent) = socket.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::create_dir_all(dir)?;
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("ttyld.lock"))?;
    // SAFETY: flock on a descriptor we own.
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        anyhow::bail!("ttyld is already running at {}", socket.display());
    }
    if socket.exists() {
        if ttyl_client::local::connect(socket).await.is_ok() {
            anyhow::bail!("ttyld is already running at {}", socket.display());
        }
        std::fs::remove_file(socket)?;
    }
    let listener = tokio::net::UnixListener::bind(socket)?;
    std::fs::set_permissions(socket, std::fs::Permissions::from_mode(0o600))?;
    std::fs::write(pid_file(dir), std::process::id().to_string())?;
    let guard = Guard {
        socket: socket.to_path_buf(),
        dir: dir.to_path_buf(),
        id: id_of(socket),
        _lock: Some(lock),
    };
    Ok((listener, guard))
}

/// Takes the app API's named pipe, which only one ttyld per data directory
/// can hold. See the Unix `claim_socket`.
#[cfg(windows)]
pub async fn claim_socket(socket: &Path, dir: &Path) -> anyhow::Result<(Listener, Guard)> {
    use anyhow::Context;
    let listener = pipe::PipeListener::bind(socket).with_context(|| {
        format!(
            "ttyld is already running at {}, or can't create it",
            ttyl_client::local::pipe_name(socket)
        )
    })?;
    let _ = std::fs::write(pid_file(dir), std::process::id().to_string());
    Ok((
        listener,
        Guard {
            dir: dir.to_path_buf(),
        },
    ))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_one_ttyld_claims_a_socket() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("data/ttyld.sock");
        let held = claim_socket(&socket, socket.parent().unwrap())
            .await
            .unwrap();
        // Held but not served yet, as it is while the first ttyld starts.
        let err = claim_socket(&socket, socket.parent().unwrap())
            .await
            .err()
            .unwrap();
        assert!(err.to_string().contains("already running"), "{err}");
        // A socket file nobody listens on is taken over once its ttyld lets go.
        drop(held);
        assert!(socket.exists());
        claim_socket(&socket, socket.parent().unwrap())
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn a_displaced_ttyld_leaves_its_successors_socket_alone() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("ttyld.sock");
        let (old_listener, old) = claim_socket(&socket, socket.parent().unwrap())
            .await
            .unwrap();
        assert!(!old.displaced());
        // A reset replaced the socket under it, and another ttyld bound it.
        std::fs::remove_file(&socket).unwrap();
        std::fs::remove_file(socket.parent().unwrap().join("ttyld.lock")).unwrap();
        let (_new_listener, new) = claim_socket(&socket, socket.parent().unwrap())
            .await
            .unwrap();
        assert!(old.displaced(), "the old one sees it was replaced");
        assert!(!new.displaced());
        // Two processes in life; here one, so the new one's pid file says another.
        std::fs::write(pid_file(socket.parent().unwrap()), "1").unwrap();
        // The old one going away takes neither the new socket nor its pid file.
        drop(old_listener);
        old.release();
        assert!(socket.exists(), "the live socket survives");
        assert!(pid_file(socket.parent().unwrap()).exists());
        assert!(ttyl_client::local::connect(&socket).await.is_ok());
    }

    #[tokio::test]
    async fn a_ttyld_whose_data_dir_is_deleted_sees_it_is_displaced() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        let socket = data.join("ttyld.sock");
        let (_listener, guard) = claim_socket(&socket, socket.parent().unwrap())
            .await
            .unwrap();
        assert!(!guard.displaced());
        std::fs::remove_dir_all(&data).unwrap();
        assert!(guard.displaced());
        tokio::time::timeout(Duration::from_secs(5), guard.retired())
            .await
            .expect("it retires");
    }

    #[tokio::test]
    async fn releasing_removes_its_own_socket_and_pid_file() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("ttyld.sock");
        let (_listener, guard) = claim_socket(&socket, socket.parent().unwrap())
            .await
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(pid_file(socket.parent().unwrap())).unwrap(),
            std::process::id().to_string()
        );
        guard.release();
        assert!(!socket.exists());
        assert!(!pid_file(socket.parent().unwrap()).exists());
    }
}
