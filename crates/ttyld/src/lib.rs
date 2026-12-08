//! ttyld: the ttyl daemon. See docs/SPEC.md ("Gateway service").

pub mod agents;
pub mod alerts;
pub mod api;
pub mod awake;
pub mod browser;
pub mod core;
pub mod cron;
pub mod db;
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
    let listener = claim_socket(socket).await?;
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

/// Takes the app API's socket (mode 0600), which only one ttyld per data
/// directory can hold. ttyld claims it before it opens the database or
/// starts a session: a second ttyld that got that far would start a second
/// worker for every mate, and they'd outlive it.
#[cfg(unix)]
pub async fn claim_socket(socket: &Path) -> anyhow::Result<Listener> {
    use std::os::unix::fs::PermissionsExt;
    if let Some(dir) = socket.parent() {
        std::fs::create_dir_all(dir)?;
    }
    if socket.exists() {
        if ttyl_client::local::connect(socket).await.is_ok() {
            anyhow::bail!("ttyld is already running at {}", socket.display());
        }
        std::fs::remove_file(socket)?;
    }
    let listener = tokio::net::UnixListener::bind(socket)?;
    std::fs::set_permissions(socket, std::fs::Permissions::from_mode(0o600))?;
    Ok(listener)
}

/// Takes the app API's named pipe, which only one ttyld per data directory
/// can hold. See the Unix `claim_socket`.
#[cfg(windows)]
pub async fn claim_socket(socket: &Path) -> anyhow::Result<Listener> {
    use anyhow::Context;
    pipe::PipeListener::bind(socket).with_context(|| {
        format!(
            "ttyld is already running at {}, or can't create it",
            ttyl_client::local::pipe_name(socket)
        )
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_one_ttyld_claims_a_socket() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("data/ttyld.sock");
        let held = claim_socket(&socket).await.unwrap();
        // Held but not served yet, as it is while the first ttyld starts.
        let err = claim_socket(&socket).await.unwrap_err();
        assert!(err.to_string().contains("already running"), "{err}");
        // A socket file nobody listens on is taken over.
        drop(held);
        assert!(socket.exists());
        claim_socket(&socket).await.unwrap();
    }
}
