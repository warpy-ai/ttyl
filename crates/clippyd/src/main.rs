use std::path::PathBuf;
use std::sync::Arc;

use clap::{Parser, ValueEnum};
use clippyd::core::{Config, Core};
use clippyd::engine::{CommandEngine, Engine, ManualEngine, ModeEngine, TmuxEngine};
use clippyd::{db, hub, paths};

#[derive(Debug, Clone, Copy, ValueEnum)]
enum EngineKind {
    /// Run `claude` with the clippy channel in tmux (the real thing).
    Tmux,
    /// Run `--engine-command` per clippy, for development.
    Command,
    /// Start nothing; run channels by hand.
    Manual,
}

/// The Clippy daemon.
#[derive(Debug, Parser)]
#[command(version)]
struct Args {
    /// Unix socket for the app API.
    #[arg(long, env = "CLIPPY_SOCKET")]
    socket: Option<PathBuf>,
    /// Where clippyd keeps its database and files.
    #[arg(long, env = "CLIPPY_DATA_DIR")]
    data_dir: Option<PathBuf>,
    /// Where profile folders live.
    #[arg(long, env = "CLIPPY_PROFILES_DIR")]
    profiles_dir: Option<PathBuf>,
    /// Loopback port for the channel hub; 0 picks a free one.
    #[arg(long, default_value_t = 0)]
    hub_port: u16,
    #[arg(long, value_enum, default_value_t = EngineKind::Tmux)]
    engine: EngineKind,
    /// The Claude Code binary.
    #[arg(long, env = "CLIPPY_CLAUDE", default_value = "claude")]
    claude: String,
    /// The command that starts clippy-channel, space separated.
    #[arg(long, env = "CLIPPY_CHANNEL_COMMAND")]
    channel_command: Option<String>,
    /// For `--engine command`: the program to run per clippy.
    #[arg(long)]
    engine_command: Option<String>,
    /// The command that starts the Agent SDK worker for API-key profiles,
    /// space separated.
    #[arg(long, env = "CLIPPY_SDK_COMMAND")]
    sdk_command: Option<String>,
}

/// `bun <script>` from the release bundle, or from the repo in development.
fn default_bun_command(bundled: &str, source: &str, fallback: &str) -> String {
    let exe = std::env::current_exe().ok();
    let candidates = [
        exe.as_ref()
            .and_then(|e| e.parent())
            .map(|d| d.join("../Resources/channel").join(bundled)),
        Some(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../channel/src")
                .join(source),
        ),
    ];
    for c in candidates.into_iter().flatten() {
        if c.exists() {
            let c = c.canonicalize().unwrap_or(c);
            return format!("bun {}", c.display());
        }
    }
    fallback.into()
}

fn split(cmd: &str) -> (String, Vec<String>) {
    let mut parts = cmd.split_whitespace().map(str::to_owned);
    (parts.next().unwrap_or_default(), parts.collect())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "clippyd=info".into()),
        )
        .init();
    let args = Args::parse();

    let data_dir = args.data_dir.unwrap_or_else(paths::data_dir);
    let socket = args.socket.unwrap_or_else(|| data_dir.join("clippyd.sock"));
    let profiles_dir = args.profiles_dir.unwrap_or_else(paths::profiles_dir);
    let channel_command: Vec<String> = args
        .channel_command
        .unwrap_or_else(|| default_bun_command("index.js", "index.ts", "bun clippy-channel"))
        .split_whitespace()
        .map(str::to_owned)
        .collect();

    let subscription: Box<dyn Engine> = match args.engine {
        EngineKind::Tmux => Box::new(TmuxEngine {
            claude: args.claude,
            extra_args: vec![],
        }),
        EngineKind::Manual => Box::new(ManualEngine),
        EngineKind::Command => {
            let cmd = args
                .engine_command
                .ok_or_else(|| anyhow::anyhow!("--engine command needs --engine-command"))?;
            let (program, rest) = split(&cmd);
            Box::new(CommandEngine::new(program, rest))
        }
    };
    // API-key profiles run the Agent SDK worker, except under `--engine
    // manual`, where everything is run by hand.
    let api_key: Box<dyn Engine> = match args.engine {
        EngineKind::Manual => Box::new(ManualEngine),
        _ => {
            let cmd = args
                .sdk_command
                .unwrap_or_else(|| default_bun_command("sdk.js", "sdk-main.ts", "bun clippy-sdk"));
            let (program, rest) = split(&cmd);
            Box::new(CommandEngine::new(program, rest))
        }
    };
    let engine: Arc<dyn Engine> = Arc::new(ModeEngine::new(subscription, api_key));

    std::fs::create_dir_all(&data_dir)?;
    let conn = db::open(&data_dir.join("clippy.db"))?;
    let core = Core::new(
        Config {
            data_dir,
            profiles_dir,
            channel_command,
        },
        engine,
        conn,
    )?;
    let hub_url = hub::serve(Arc::clone(&core), args.hub_port).await?;
    core.set_hub_url(hub_url.clone())?;
    tracing::info!("channel hub at {hub_url}");
    tracing::info!("app API at {}", socket.display());

    tokio::select! {
        r = clippyd::serve_socket(core, &socket) => r?,
        _ = tokio::signal::ctrl_c() => {
            let _ = std::fs::remove_file(&socket);
        }
    }
    Ok(())
}
