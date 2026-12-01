use std::path::PathBuf;
use std::sync::Arc;

use clap::{Parser, Subcommand, ValueEnum};
use ttyld::core::{Config, Core};
use ttyld::engine::{CommandEngine, Engine, ManualEngine, ModeEngine, TmuxEngine};
use ttyld::integrations::{self, Integrations, IntegrationsConfig};
use ttyld::{db, hub, paths, secrets};

#[derive(Debug, Clone, Copy, ValueEnum)]
enum EngineKind {
    /// Run every mate headless through the Agent SDK worker, on the owner's
    /// own `claude` login or the profile's Console key. No terminal.
    Sdk,
    /// Run subscription mates as `claude` with the ttyl channel in tmux.
    /// Each new mate asks once, in a terminal, to load the channel.
    Tmux,
    /// Run `--engine-command` per mate, for development.
    Command,
    /// Start nothing; run channels by hand.
    Manual,
}

/// The ttyl daemon.
#[derive(Debug, Parser)]
#[command(version)]
struct Args {
    /// Unix socket for the app API.
    #[arg(long, env = "TTYL_SOCKET")]
    socket: Option<PathBuf>,
    /// Where ttyld keeps its database and files.
    #[arg(long, env = "TTYL_DATA_DIR")]
    data_dir: Option<PathBuf>,
    /// Where profile folders live.
    #[arg(long, env = "TTYL_PROFILES_DIR")]
    profiles_dir: Option<PathBuf>,
    /// Loopback port for the channel hub; 0 picks a free one.
    #[arg(long, default_value_t = 0)]
    hub_port: u16,
    #[arg(long, value_enum, default_value_t = EngineKind::Sdk)]
    engine: EngineKind,
    /// The Claude Code binary.
    #[arg(long, env = "TTYL_CLAUDE", default_value = "claude")]
    claude: String,
    /// The command that starts ttyl-channel, space separated.
    #[arg(long, env = "TTYL_CHANNEL_COMMAND")]
    channel_command: Option<String>,
    /// For `--engine command`: the program to run per mate.
    #[arg(long)]
    engine_command: Option<String>,
    /// The command that starts the Agent SDK worker for API-key profiles,
    /// space separated.
    #[arg(long, env = "TTYL_SDK_COMMAND")]
    sdk_command: Option<String>,
    /// Keep sign-ins and tokens in files in this folder instead of the
    /// Keychain, so a second ttyld never reads the installed app's.
    #[arg(long, env = "TTYL_SECRETS_DIR")]
    secrets_dir: Option<PathBuf>,
    #[command(subcommand)]
    cmd: Option<Sub>,
}

#[derive(Debug, Subcommand)]
enum Sub {
    /// Prints the HTTP headers for an integration's MCP server as JSON.
    /// Sessions run this as their `headersHelper`; it asks the running
    /// ttyld, which refreshes the token if needed.
    #[command(hide = true)]
    Header { id: String, profile: String },
    /// Starts a local MCP server the owner added with keys: asks the
    /// running ttyld for its command and environment, then becomes it.
    /// Sessions run this as the server's command, so keys stay in the
    /// Keychain.
    #[command(hide = true)]
    Mcp { id: String, profile: String },
    /// Serves an MCP server ttyld provides itself (Outlook, over Microsoft
    /// Graph) on stdio. Sessions run this as the server's command; each
    /// call asks the running ttyld for a fresh token.
    #[command(hide = true)]
    Serve { id: String, profile: String },
}

fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// `ttyld mcp`: fetch the launch, then exec it with stdio untouched.
async fn exec_mcp(socket: PathBuf, id: &str, profile: &str) -> anyhow::Result<()> {
    use std::os::unix::process::CommandExt;
    let client = ttyl_client::Client::new(socket);
    let launch: ttyl_api::api::McpLaunch = client
        .get(&format!(
            "/v1/integrations/{}/launch?profile={}",
            enc(id),
            enc(profile)
        ))
        .await?;
    let err = std::process::Command::new(&launch.command)
        .args(&launch.args)
        .envs(&launch.env)
        .exec();
    anyhow::bail!("can't start {}: {err}", launch.command)
}

/// `ttyld serve`: one of ttyld's own MCP servers, on stdio.
async fn serve(socket: PathBuf, id: &str, profile: &str) -> anyhow::Result<()> {
    match id {
        "outlook" => {
            let tokens = ttyld::outlook::DaemonTokens {
                client: ttyl_client::Client::new(socket),
                path: format!(
                    "/v1/integrations/{}/headers?profile={}",
                    enc(id),
                    enc(profile)
                ),
            };
            ttyld::outlook::serve_stdio(ttyld::outlook::Server::new(tokens)).await
        }
        _ => anyhow::bail!("ttyld serves no MCP server called {id}"),
    }
}

/// `ttyld header`: one request to the running daemon.
async fn print_headers(socket: PathBuf, id: &str, profile: &str) -> anyhow::Result<()> {
    let client = ttyl_client::Client::new(socket);
    let headers: serde_json::Value = client
        .get(&format!(
            "/v1/integrations/{}/headers?profile={}",
            enc(id),
            enc(profile)
        ))
        .await?;
    println!("{headers}");
    Ok(())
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

/// The database inside the data folder.
const DB_FILE: &str = "ttyl.db";

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "ttyld=info".into()),
        )
        .init();
    ttyld::api::note_build();
    let args = Args::parse();
    if let Some(cmd) = &args.cmd {
        let socket = args.socket.clone().unwrap_or_else(|| {
            args.data_dir
                .clone()
                .unwrap_or_else(paths::data_dir)
                .join("ttyld.sock")
        });
        let (what, result) = match cmd {
            Sub::Header { id, profile } => ("header", print_headers(socket, id, profile).await),
            Sub::Mcp { id, profile } => ("mcp", exec_mcp(socket, id, profile).await),
            Sub::Serve { id, profile } => ("serve", serve(socket, id, profile).await),
        };
        if let Err(e) = result {
            eprintln!("ttyld {what}: {e:#}");
            std::process::exit(1);
        }
        return Ok(());
    }

    let data_dir = args.data_dir.unwrap_or_else(paths::data_dir);
    let socket = args.socket.unwrap_or_else(|| data_dir.join("ttyld.sock"));
    ttyld::terms::set_socket(&socket);
    let profiles_dir = args.profiles_dir.unwrap_or_else(paths::profiles_dir);
    let channel_command: Vec<String> = args
        .channel_command
        .unwrap_or_else(|| default_bun_command("index.js", "index.ts", "bun ttyl-channel"))
        .split_whitespace()
        .map(str::to_owned)
        .collect();

    let sdk_command = args
        .sdk_command
        .unwrap_or_else(|| default_bun_command("sdk.js", "sdk-main.ts", "bun ttyl-sdk"));
    let sdk_engine = || -> Box<dyn Engine> {
        let (program, rest) = split(&sdk_command);
        Box::new(CommandEngine::new(program, rest).with_env("TTYL_CLAUDE", &args.claude))
    };
    let subscription: Box<dyn Engine> = match args.engine {
        EngineKind::Sdk => sdk_engine(),
        EngineKind::Tmux => Box::new(TmuxEngine {
            claude: args.claude.clone(),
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
        _ => sdk_engine(),
    };
    let engine: Arc<dyn Engine> = Arc::new(ModeEngine::new(subscription, api_key));

    std::fs::create_dir_all(&data_dir)?;
    let conn = db::open(&data_dir.join(DB_FILE))?;
    let core = Core::new(
        Config {
            data_dir: data_dir.clone(),
            profiles_dir: profiles_dir.clone(),
            channel_command,
        },
        engine,
        conn,
    )?;
    let exe = std::env::current_exe()?;
    let store: Arc<dyn secrets::SecretStore> = match &args.secrets_dir {
        Some(dir) => Arc::new(secrets::FileStore::new(dir.clone())),
        None => Arc::from(secrets::platform_store(&data_dir)),
    };
    core.set_integrations(Integrations::new(
        IntegrationsConfig {
            data_dir: data_dir.clone(),
            profiles_dir,
            helper: vec![
                exe.display().to_string(),
                "--socket".into(),
                socket.display().to_string(),
                "header".into(),
            ],
            launcher: vec![
                exe.display().to_string(),
                "--socket".into(),
                socket.display().to_string(),
                "mcp".into(),
            ],
            server: vec![
                exe.display().to_string(),
                "--socket".into(),
                socket.display().to_string(),
                "serve".into(),
            ],
            callback_port: integrations::CALLBACK_PORT,
            providers: integrations::catalog(),
            apps: integrations::builtin_apps(),
        },
        Arc::clone(&store),
        core.event_sender(),
    ));
    let github = ttyld::github::Github::new(
        ttyld::github::GithubConfig::standard(&paths::home()),
        store,
        core.event_sender(),
    );
    // The GitHub integration rides on the owner's GitHub App sign-in.
    if let Ok(integrations) = core.integrations() {
        integrations.set_github(Arc::clone(&github));
    }
    core.set_github(github);
    match ttyld::share::ShareService::from_env() {
        Some(Ok(share)) => core.set_share(Arc::new(share)),
        Some(Err(e)) => tracing::warn!("sharing is off: TTYL_SHARE_URL: {e}"),
        None => {}
    }
    // Number events, decide alerts and keep the Mac awake from the start.
    core.journal();
    // Phone access over Tailscale; listens only once the owner turns it on.
    let remote = ttyld::remote::Remote::new(
        &data_dir,
        ttyld::util::host_name(),
        Arc::new(ttyld::remote::TailscaleCli::find()),
        core.event_sender(),
    );
    core.set_remote(Arc::clone(&remote));
    remote.start(ttyld::api::router(Arc::clone(&core)));
    let hub_url = hub::serve(Arc::clone(&core), args.hub_port).await?;
    core.set_hub_url(hub_url.clone())?;
    tracing::info!("channel hub at {hub_url}");
    tracing::info!("app API at {}", socket.display());

    tokio::select! {
        r = ttyld::serve_socket(core, &socket) => r?,
        _ = tokio::signal::ctrl_c() => {
            let _ = std::fs::remove_file(&socket);
        }
    }
    Ok(())
}
