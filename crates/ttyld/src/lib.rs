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
pub mod github;
pub mod hub;
pub mod integrations;
#[cfg(windows)]
pub mod job;
pub mod mcp;
pub mod outlook;
pub mod paths;
#[cfg(windows)]
pub mod pipe;
pub mod preview;
pub mod quote;
pub mod remote;
pub mod secrets;
pub mod status;
pub mod step_output;
pub mod stream;
pub mod terms;
pub mod util;

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

/// Serves the app API on a Unix socket (mode 0600), or the named pipe for
/// it on Windows, until the future is dropped, and runs the watchdog.
pub async fn serve_socket(core: Arc<core::Core>, socket: &Path) -> anyhow::Result<()> {
    let listener = listen(socket).await?;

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
    // once a day, and each project's weekly memory pass
    // (core/consolidate.rs) when it is due.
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
            })
            .await;
        }
    });

    axum::serve(listener, api::router(core)).await?;
    Ok(())
}

#[cfg(unix)]
async fn listen(socket: &Path) -> anyhow::Result<tokio::net::UnixListener> {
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

#[cfg(windows)]
async fn listen(socket: &Path) -> anyhow::Result<pipe::PipeListener> {
    use anyhow::Context;
    pipe::PipeListener::bind(socket).with_context(|| {
        format!(
            "ttyld is already running at {}, or can't create it",
            ttyl_client::local::pipe_name(socket)
        )
    })
}
