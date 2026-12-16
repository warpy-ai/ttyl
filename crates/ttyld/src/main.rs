use std::path::{Path, PathBuf};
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
    /// Where project and mate memory live.
    #[arg(long, env = "TTYL_MEMORY_DIR")]
    memory_dir: Option<PathBuf>,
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
/// Windows has no exec, so there it runs the server and exits with its
/// code.
async fn exec_mcp(socket: PathBuf, id: &str, profile: &str) -> anyhow::Result<()> {
    let client = ttyl_client::Client::new(socket);
    let launch: ttyl_api::api::McpLaunch = client
        .get(&format!(
            "/v1/integrations/{}/launch?profile={}",
            enc(id),
            enc(profile)
        ))
        .await?;
    let mut cmd = std::process::Command::new(&launch.command);
    cmd.args(&launch.args).envs(&launch.env);
    #[cfg(unix)]
    let err = std::os::unix::process::CommandExt::exec(&mut cmd);
    #[cfg(windows)]
    let err = match cmd.status() {
        Ok(status) => std::process::exit(status.code().unwrap_or(1)),
        Err(e) => e,
    };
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

/// How ttyld starts a worker role, `channel` or `sdk`: the compiled
/// `ttyl-worker` beside ttyld (the app's Contents/MacOS, or the CLI
/// tarball), else the repo's source on Bun in development.
fn default_worker(exe_dir: Option<&Path>, role: &str, source: &str) -> Vec<String> {
    if let Some(worker) = exe_dir
        .map(|d| d.join(format!("ttyl-worker{}", std::env::consts::EXE_SUFFIX)))
        .filter(|w| w.is_file())
    {
        return vec![worker.display().to_string(), role.into()];
    }
    let source = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../channel/src")
        .join(source);
    let source = source.canonicalize().unwrap_or(source);
    vec!["bun".into(), source.display().to_string()]
}

/// A command from the command line, split on whitespace.
fn words(cmd: &str) -> Vec<String> {
    cmd.split_whitespace().map(str::to_owned).collect()
}

fn split(cmd: Vec<String>) -> (String, Vec<String>) {
    let mut parts = cmd.into_iter();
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
    // Before any worker starts, so each inherits the raised limit.
    if let Some((before, after)) = ttyld::limits::raise_open_files() {
        tracing::info!("open-file limit raised from {before} to {after}");
    }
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

    #[cfg(windows)]
    ttyld::job::take_children_along();
    let data_dir = args.data_dir.unwrap_or_else(paths::data_dir);
    let mut laps = ttyld::startup::Laps::new();
    let socket = args.socket.unwrap_or_else(|| data_dir.join("ttyld.sock"));
    ttyld::terms::set_socket(&socket);
    // Before anything else: a ttyld that isn't the only one must not open
    // the database or start a worker.
    let (listener, guard) = ttyld::claim_socket(&socket, &data_dir).await?;
    let guard = Arc::new(guard);
    let profiles_dir = args.profiles_dir.unwrap_or_else(paths::profiles_dir);
    let exe_dir = std::env::current_exe()
        .and_then(|e| e.canonicalize())
        .ok()
        .and_then(|e| e.parent().map(Path::to_path_buf));
    let channel_command = match &args.channel_command {
        Some(cmd) => words(cmd),
        None => default_worker(exe_dir.as_deref(), "channel", "index.ts"),
    };
    let sdk_command = match &args.sdk_command {
        Some(cmd) => words(cmd),
        None => default_worker(exe_dir.as_deref(), "sdk", "sdk-main.ts"),
    };
    // One spare SDK worker for the next Claude mate that wakes, shared by
    // both modes (issue #491).
    let spare = ttyld::engine::SparePool::enabled().then(|| {
        let (program, rest) = split(sdk_command.clone());
        Arc::new(ttyld::engine::SparePool::new(
            program,
            rest,
            vec![("TTYL_CLAUDE".into(), args.claude.clone())],
        ))
    });
    let sdk_engine = || -> Box<dyn Engine> {
        let (program, rest) = split(sdk_command.clone());
        let e = CommandEngine::new(program, rest).with_env("TTYL_CLAUDE", &args.claude);
        Box::new(match &spare {
            Some(p) => e.with_spare(Arc::clone(p)),
            None => e,
        })
    };
    let subscription: Box<dyn Engine> = match args.engine {
        EngineKind::Sdk => sdk_engine(),
        EngineKind::Tmux if cfg!(windows) => {
            anyhow::bail!("--engine tmux isn't available on Windows")
        }
        EngineKind::Tmux => Box::new(TmuxEngine {
            claude: args.claude.clone(),
            extra_args: vec![],
        }),
        EngineKind::Manual => Box::new(ManualEngine),
        EngineKind::Command => {
            let cmd = args
                .engine_command
                .ok_or_else(|| anyhow::anyhow!("--engine command needs --engine-command"))?;
            let (program, rest) = split(words(&cmd));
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
    // A profile with `"claude_in_ttyld": true` in its ttyl.json runs its Claude
    // mates inside this process, with no Bun worker (issue #827, a spike).
    // Off by default; under `--engine tmux` or `manual` it is never used.
    let engine: Arc<dyn Engine> = match args.engine {
        EngineKind::Sdk => Arc::new(ttyld::direct::DirectEngine::new(
            engine,
            args.claude.clone(),
        )),
        _ => engine,
    };

    // Each startup step logs at debug, so a start that stalls (as the
    // channel's end-to-end test once saw on CI) shows where.
    laps.step("opening the database");
    std::fs::create_dir_all(&data_dir)?;
    let conn = db::open(&data_dir.join(DB_FILE))?;
    laps.step("loading the core");
    let core = Core::new(
        Config {
            data_dir: data_dir.clone(),
            profiles_dir: profiles_dir.clone(),
            memory_dir: args.memory_dir.unwrap_or_else(paths::memory_dir),
            channel_command,
        },
        engine,
        conn,
    )?;
    let exe = std::env::current_exe()?;
    laps.step("setting up integrations");
    let store: Arc<dyn secrets::SecretStore> = Arc::from(secrets::platform_store(&data_dir));
    core.set_secrets(Arc::clone(&store));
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
            gh_cli: ttyl_setup::Env::current().find("gh"),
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
    laps.step("starting the journal");
    // Number events, decide alerts and keep the Mac awake from the start.
    core.journal();
    laps.step("asking agents for models");
    // Ask the installed agents for their models before a picker opens.
    core.agents().refresh();
    laps.step("setting up phone access");
    // Phone access over Tailscale; listens only once the owner turns it on.
    let remote = ttyld::remote::Remote::new(
        &data_dir,
        ttyld::util::host_name(),
        Arc::new(ttyld::remote::TailscaleCli::find()),
        core.event_sender(),
    );
    core.set_remote(Arc::clone(&remote));
    // Peers this ttyld is the hub for (docs/HOSTS.md).
    let hosts = ttyld::federation::Hosts::new(
        &data_dir,
        ttyld::util::host_name(),
        core.event_sender(),
        ttyld::federation::Timing::default(),
    );
    core.set_hosts(Arc::clone(&hosts));
    hosts.start();
    remote.start(ttyld::api::router(Arc::clone(&core)));
    laps.step("starting the channel hub");
    let hub_url = hub::serve(Arc::clone(&core), args.hub_port).await?;
    core.set_hub_url(hub_url.clone())?;
    tracing::info!("channel hub at {hub_url}");
    tracing::info!("app API at {}", socket.display());
    // One line saying where the start went, so it can be watched across releases.
    tracing::info!("{}", laps.finish());

    let stopping = Arc::clone(&core);
    tokio::select! {
        r = ttyld::serve_listener(core, listener) => r?,
        _ = stop_signal() => {
            stopping.browsers().stop_all().await;
            // Only what is still this ttyld's: a displaced one must not
            // take the live ttyld's socket with it.
            guard.release();
            // Now, rather than after the runtime waits on blocking tasks.
            std::process::exit(0);
        }
        _ = guard.retired() => {
            // Its socket was replaced by another ttyld's, or its data
            // directory was removed: nothing reaches it, so it retires
            // instead of running orphaned.
            tracing::warn!("{} is gone or another ttyld's; retiring", socket.display());
            stopping.browsers().stop_all().await;
            guard.release();
            std::process::exit(0);
        }
    }
    Ok(())
}

/// Ctrl-C, or the SIGTERM that launchd, an update or a quitting app sends.
/// Without this a SIGTERM ends ttyld at once and its browsers keep running.
async fn stop_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        match signal(SignalKind::terminate()) {
            Ok(mut term) => tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = term.recv() => {}
            },
            Err(_) => {
                let _ = tokio::signal::ctrl_c().await;
            }
        }
    }
    #[cfg(not(unix))]
    let _ = tokio::signal::ctrl_c().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runs_the_worker_beside_ttyld_else_the_repo_source() {
        let dir = tempfile::tempdir().unwrap();
        let source = default_worker(Some(dir.path()), "sdk", "sdk-main.ts");
        assert_eq!(source[0], "bun");
        assert!(
            Path::new(&source[1]).ends_with("channel/src/sdk-main.ts"),
            "{source:?}"
        );

        let worker = dir
            .path()
            .join(format!("ttyl-worker{}", std::env::consts::EXE_SUFFIX));
        std::fs::write(&worker, "").unwrap();
        assert_eq!(
            default_worker(Some(dir.path()), "sdk", "sdk-main.ts"),
            [worker.display().to_string(), "sdk".into()]
        );
    }
}
