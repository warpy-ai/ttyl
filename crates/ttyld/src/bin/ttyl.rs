//! `ttyl`: drive ttyld from a terminal.

use std::path::PathBuf;

use clap::{Parser, Subcommand};
use futures_util::StreamExt;
use hyper::Method;
use ttyl_api::api::AppAction;
use ttyl_api::api::{
    AddHost, DeviceKind, HostView, LimitStatus, PeerView, PutRemote, RemoteView, StartPairing,
};
use ttyl_api::api::{
    AddPlugin, AnswerApproval, AnswerMerge, ApprovalView, ArchivedMate, ConnectIntegration,
    ConnectStarted, CreateMate, CreateProfile, CreateRoutine, FactoryView, IntegrationApp,
    IntegrationState, IntegrationView, MateView, MergeAction, MergeState, MergeView, MessageView,
    PatchMate, PatchProfile, PatchRoutine, PluginView, ProfileMode, ProfileView, Role, RoutineView,
    RunView, SendMessage, SendResult, StreamEvent, Targets, TeamCall, WorkspaceView,
};
use ttyl_api::api::{CrewBaseline, CrewDebug, CrewFeed, CrewWindow, FeedItem};
use ttyl_api::channel::Behavior;
use ttyl_client::Client;
use ttyld::paths;

#[derive(Debug, Parser)]
#[command(name = "ttyl", version, about = "Talk to your mates from the terminal")]
struct Cli {
    #[arg(long, env = "TTYL_SOCKET")]
    socket: Option<PathBuf>,
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Debug, Subcommand)]
enum CrewCmd {
    /// Print how the workspace's team flow went before Crew was switched on
    /// and, once it has been, with it on, side by side: handoffs, replies,
    /// waits, stalls, merge cards.
    Baseline {
        /// The workspace (1 by default).
        #[arg(long, short, default_value_t = 1)]
        workspace: u32,
        /// How many days before the switch-on count as the baseline (the
        /// last days up to now when Crew never went on).
        #[arg(long, default_value_t = 30)]
        days: u32,
        #[arg(long)]
        json: bool,
    },
    /// Print the workspace's stage queues, who works each stage, the latest
    /// claims and the tail of the event log.
    Debug {
        /// The workspace (1 by default).
        #[arg(long, short, default_value_t = 1)]
        workspace: u32,
        /// How many events of the log tail to show.
        #[arg(long, default_value_t = 20)]
        tail: u32,
        #[arg(long)]
        json: bool,
    },
    /// Decide a task blocked because a task it needs failed (#562): retry
    /// the failed one, continue without it, or cancel the run. `cancel` also
    /// drops a task still in the queue, and only that task.
    Decide {
        /// The blocked task's id (`ttyl crew debug` lists them).
        task: String,
        decision: DecisionArg,
    },
}

#[derive(Debug, Clone, Copy, clap::ValueEnum)]
enum DecisionArg {
    Retry,
    Continue,
    Cancel,
}

#[derive(Debug, Subcommand)]
enum Cmd {
    /// Signal the local daemon after a provider's login flow exits.
    #[command(hide = true)]
    AgentConnection { agent: String },
    /// List open mates.
    Ls {
        /// Print them as JSON, for scripts and editor plugins.
        #[arg(long)]
        json: bool,
    },
    /// Who is doing what, in one line per mate. `--line` fits it all on
    /// one line for a statusline; `--json` is for editor plugins.
    Status {
        #[arg(long)]
        json: bool,
        #[arg(long, conflicts_with = "json")]
        line: bool,
    },
    /// Ask one mate (#3, a name, or a new name) about some code and,
    /// with `--wait`, print its reply. The code comes from `--file`
    /// (optionally cut to `--lines 42-51`) or from stdin with `--stdin`.
    Ask {
        /// #3, 3, a mate's name, or a name for a new mate.
        target: String,
        /// The question; may be empty when you only send code.
        text: Vec<String>,
        /// Quote this file (all of it, or --lines of it).
        #[arg(long)]
        file: Option<PathBuf>,
        /// 42, 42-51 or 42:51 (1-based, inclusive). With --file it cuts
        /// those lines out; with --stdin it only says where they came from.
        #[arg(long)]
        lines: Option<String>,
        /// Read the code from stdin (an editor selection, a log).
        #[arg(long)]
        stdin: bool,
        /// Show --file as this path in the quote (e.g. relative to the repo).
        #[arg(long)]
        name: Option<String>,
        /// Code fence language; guessed from the file name otherwise.
        #[arg(long)]
        lang: Option<String>,
        /// Take it in while the mate works, instead of after its turn.
        #[arg(long)]
        steer: bool,
        /// Wait for the mate's reply and print it.
        #[arg(long)]
        wait: bool,
        /// Give up waiting after this many seconds.
        #[arg(long, default_value_t = 900)]
        timeout: u64,
        /// Print the result as JSON: {mate, msg_id, reply}.
        #[arg(long)]
        json: bool,
    },
    /// Start a mate.
    New {
        #[arg(long)]
        name: Option<String>,
        #[arg(long)]
        profile: Option<String>,
    },
    /// Send a message. Start it with @3, @research or @all to pick targets;
    /// with none, a new mate starts.
    Send {
        #[arg(required = true, trailing_var_arg = true)]
        text: Vec<String>,
    },
    /// A mate's session terminals: list, or `open`/`close`.
    Term {
        #[command(subcommand)]
        cmd: TermCmd,
    },
    /// Show a mate's conversation.
    Log {
        target: String,
        /// Only the last N messages.
        #[arg(long)]
        last: Option<usize>,
        /// Print the messages as JSON.
        #[arg(long)]
        json: bool,
    },
    /// List pending approvals.
    Approvals,
    /// Allow a pending tool call.
    Allow { approval: String },
    /// Deny a pending tool call.
    Deny { approval: String },
    /// Rename a mate.
    Rename { target: String, name: String },
    /// Archive a mate: it leaves the roster, and its sessions are kept.
    Archive { target: String },
    /// Restart a mate whose session died.
    Restart { target: String },
    /// List mates archived in the last 30 days.
    Archived,
    /// Reopen an archived mate by id (see `ttyl archived`).
    Reopen { id: String },
    /// Print live events.
    Watch,
    /// Profiles: list, or `new`/`rm`/`mode`.
    Profiles {
        #[command(subcommand)]
        cmd: Option<ProfileCmd>,
    },
    /// Move a mate to another profile (its session restarts there).
    Move { target: String, profile: String },
    /// Routines: list, or `add`/`rm`/`run`/`on`/`off`.
    Routines {
        #[command(subcommand)]
        cmd: Option<RoutineCmd>,
    },
    /// Linear, Slack, Gmail, Drive and Jira: list, or
    /// `connect`/`disconnect`/`app`.
    Integrations {
        #[arg(long, global = true, default_value = "default")]
        profile: String,
        #[command(subcommand)]
        cmd: Option<IntegrationCmd>,
    },
    /// Check what ttyl needs: Claude Code, the background service and
    /// Claude Code's sign-in.
    Doctor,
    /// Set up this machine to run mates with no desktop app open:
    /// `--headless` for a Linux server or a Mac mini with no screen.
    Setup {
        /// Install the background service, turn on lingering (Linux), check
        /// the coding agents' sign-in and turn on the tailnet listener.
        #[arg(long)]
        headless: bool,
    },
    /// The background service that keeps ttyld running (a launch agent on
    /// macOS, a systemd user unit on Linux): `install` or `status`.
    Service {
        #[command(subcommand)]
        cmd: ServiceCmd,
    },
    /// This machine as a host that runs mates for a hub (docs/HOSTS.md):
    /// `pair` or `status`.
    Host {
        #[command(subcommand)]
        cmd: HostCmd,
    },
    /// The hosts this machine is the hub for (docs/HOSTS.md): list them,
    /// `add` one by its pairing code, or `rm` one.
    Hosts {
        #[command(subcommand)]
        cmd: Option<HostsCmd>,
    },
    /// The coding team (pm, eng, review): status, or
    /// `setup`/`runs`/`merges`/`merge`/`decline`.
    Team {
        #[command(subcommand)]
        cmd: Option<TeamCmd>,
    },
    /// Serve ttyl as an MCP server on stdin and stdout, so another app or
    /// agent can see and run your mates. Add it to a client as the command
    /// `ttyl mcp`.
    Mcp {
        /// Also let the client allow or deny your mates' tool calls.
        #[arg(long)]
        allow_approvals: bool,
    },
    /// Plugins every mate loads: list, or `add`/`rm`.
    Plugin {
        #[command(subcommand)]
        cmd: Option<PluginCmd>,
    },
    /// Do what one of the app's global keys does, for a desktop that binds
    /// its own keys (Hyprland, GNOME on Wayland).
    App {
        #[command(subcommand)]
        cmd: AppCmd,
    },
    /// Crew: measure how a workspace's team works and look inside it. Inside
    /// a mate, with no subcommand, prints the crew map and who works each stage.
    Crew {
        #[command(subcommand)]
        cmd: Option<CrewCmd>,
    },
    /// Inside a mate: hand the next step to another mate on the team.
    Handoff {
        /// The mate's name or number.
        to: String,
        /// The next step, in one line.
        task: Vec<String>,
        /// Details the next mate needs; `-` reads them from stdin.
        #[arg(long)]
        context: Option<String>,
    },
    /// Inside a mate: read the latest messages in another mate's box.
    ReadBox {
        mate: String,
        /// How many messages (1 to 50, default 20).
        #[arg(long)]
        limit: Option<u32>,
        /// One of its sessions instead of its current one.
        #[arg(long)]
        session: Option<String>,
    },
    /// Inside a mate: open a mate's box on the person's screen (your own
    /// when no mate is given).
    ShowBox { mate: Option<String> },
    /// Inside a mate: list the games in your folders, or open one thing in
    /// your Studio tab on the person's screen.
    Studio {
        /// An item's id or name, or a file's path. Leave out to list.
        open: Option<String>,
        /// One line on what changed or what to check.
        #[arg(long)]
        note: Option<String>,
    },
    /// Owner only: a mate's Crew Feed (#667) — what crew events are worth
    /// to it, with scores, why, and what was held back and why (`filtered`,
    /// `low`, `folded`, `slots`).
    Feed {
        /// The mate's name or number.
        mate: String,
        /// Only the events of this run.
        #[arg(long)]
        run: Option<String>,
        /// How many held items to list, up to 200 (0 for counts only).
        #[arg(long, default_value_t = 100)]
        held: u32,
        /// Show why each item scored, or why it was held.
        #[arg(long)]
        why: bool,
        #[arg(long)]
        json: bool,
    },
}

#[derive(Debug, Subcommand)]
enum AppCmd {
    /// The window with the input bar ready, or away when it has the
    /// keyboard (⌥Space).
    Toggle,
    /// Push to talk (⌃⌥Space): `start` on press and `stop` on release, or
    /// `toggle` where the desktop has no release.
    Talk { step: TalkStep },
    /// Open mic on, or back to push to talk (⌥⌘V).
    OpenMic,
    /// A snapshot for the input bar, as both ⇧ take one (macOS).
    Snapshot,
}

#[derive(Debug, Clone, Copy, clap::ValueEnum)]
enum TalkStep {
    Start,
    Stop,
    Toggle,
}

impl AppCmd {
    fn action(&self) -> AppAction {
        match self {
            AppCmd::Toggle => AppAction::Toggle,
            AppCmd::Talk {
                step: TalkStep::Start,
            } => AppAction::TalkStart,
            AppCmd::Talk {
                step: TalkStep::Stop,
            } => AppAction::TalkStop,
            AppCmd::Talk {
                step: TalkStep::Toggle,
            } => AppAction::TalkToggle,
            AppCmd::OpenMic => AppAction::OpenMic,
            AppCmd::Snapshot => AppAction::Snapshot,
        }
    }
}

#[derive(Debug, Subcommand)]
enum TermCmd {
    /// List a mate's terminals.
    Ls { mate: String },
    /// Open one in the mate's folder: a shell, `--run "bun dev"`, or
    /// `--nvim [files]`.
    Open {
        mate: String,
        #[arg(long, conflicts_with = "nvim")]
        run: Option<String>,
        #[arg(long, num_args = 0.., value_name = "FILES")]
        nvim: Option<Vec<String>>,
        #[arg(long)]
        title: Option<String>,
    },
    /// Close a terminal and stop its program.
    Close { id: String },
}

#[derive(Debug, Subcommand)]
enum ServiceCmd {
    /// Start ttyld at login (at boot on Linux) and restart it when it
    /// fails. Takes over from a ttyld you started by hand.
    Install,
    /// Whether it's installed, runs this ttyld, and is up.
    Status,
}

#[derive(Debug, Subcommand)]
enum HostCmd {
    /// Print a code, good for 5 minutes, and this machine's tailnet name,
    /// for the hub to pair with. Turns on tailnet access if it's off.
    Pair,
    /// Load, memory, agents and mates, as the hub sees them.
    Status {
        #[arg(long)]
        json: bool,
    },
}

#[derive(Debug, Subcommand)]
enum HostsCmd {
    /// Each host, online or not, and its mates.
    Ls {
        #[arg(long)]
        json: bool,
    },
    /// Pair with a host: the code and tailnet name `ttyl host pair`
    /// printed on it.
    Add {
        code: String,
        /// Its tailnet name (or address), with `:port` if it isn't the
        /// default.
        #[arg(long)]
        host: String,
        /// What to call it here; its own name when left out.
        #[arg(long)]
        name: Option<String>,
    },
    /// Forget a host, and its mates here.
    Rm { id: String },
}

#[derive(Debug, Subcommand)]
enum PluginCmd {
    /// Add (or update) a Claude Code plugin from a folder, a .zip, a git
    /// URL or GitHub owner/repo. For a marketplace, name the plugin too.
    Add {
        source: String,
        plugin: Option<String>,
    },
    /// Remove a plugin from every mate.
    Rm { name: String },
}

#[derive(Debug, Subcommand)]
enum TeamCmd {
    /// Set the team up in a workspace (its number): pm, eng and review work
    /// in its repositories.
    Setup { workspace: u32 },
    /// Take the team out of a workspace.
    Off { workspace: u32 },
    /// Where a workspace's team takes its issues from: linear, jira,
    /// github, gitlab or clickup.
    Issues { workspace: u32, source: String },
    /// Recent runs: who handed what to whom.
    Runs,
    /// Merge requests waiting for you.
    Merges,
    /// Merge a pull request a mate asked you to merge.
    Merge { id: String },
    /// Don't merge it yet; the note goes back to the mate.
    Decline {
        id: String,
        #[arg(trailing_var_arg = true)]
        note: Vec<String>,
    },
}

fn merge_line(m: &MergeView) -> String {
    let state = match m.state {
        MergeState::Open => "waiting for you",
        MergeState::Merging => "merging…",
        MergeState::Merged => "merged",
        MergeState::Declined => "declined",
    };
    let note = m
        .note
        .as_deref()
        .map(|n| format!("  ({n})"))
        .unwrap_or_default();
    format!(
        "{}  {}#{}  {state}{note}\n    {}",
        m.id, m.repo, m.number, m.summary
    )
}

fn print_team(f: &FactoryView) {
    if !f.on {
        println!(
            "No team in workspace {}: ttyl team setup {}",
            f.workspace, f.workspace
        );
        return;
    }
    let issues = f
        .issue_sources
        .iter()
        .find(|s| s.id == f.issues)
        .map(|s| s.name.as_str())
        .unwrap_or(f.issues.as_str());
    println!(
        "Workspace {}: {} (issues from {issues})",
        f.workspace,
        f.repos.join(", ")
    );
    for r in &f.roles {
        let state = if !r.installed {
            "not installed".to_string()
        } else if r.missing.is_empty() {
            "ready".to_string()
        } else {
            format!(
                "connect {} in the {} profile",
                r.missing.join(" and "),
                r.role
            )
        };
        let open = if r.mate.is_some() { "open" } else { "" };
        println!("{:<7} {:<5} {state}", r.role, open);
    }
}

#[derive(Debug, Subcommand)]
enum IntegrationCmd {
    /// Sign in in the browser and connect it to the profile.
    Connect { id: String },
    /// Forget the profile's sign-in.
    Disconnect { id: String },
    /// Save the OAuth app you registered for Slack or Google. The secret is
    /// read from the TTYL_CLIENT_SECRET environment variable or stdin.
    App {
        id: String,
        #[arg(long)]
        client_id: String,
    },
}

fn integration_line(i: &IntegrationView) -> String {
    let state = match (i.state, i.needs_app) {
        (IntegrationState::Disconnected, true) => "needs an app".to_string(),
        (IntegrationState::Disconnected, false) => "not connected".to_string(),
        (IntegrationState::Connecting, _) => "signing in…".to_string(),
        (IntegrationState::Connected, _) => "connected".to_string(),
        (IntegrationState::Expired, _) => "sign in again".to_string(),
        (IntegrationState::Error, _) => "failed".to_string(),
    };
    let note = i
        .note
        .as_deref()
        .map(|n| format!("  ({n})"))
        .unwrap_or_default();
    format!("{:<12} {:<16} {:<15}{}", i.id, i.name, state, note)
}

#[derive(Debug, Subcommand)]
enum ProfileCmd {
    /// Copy a profile's persona, skills and connectors (not memory).
    New {
        name: String,
        #[arg(long)]
        from: Option<String>,
    },
    /// Move a profile to the trash folder.
    Rm { name: String },
    /// Run a profile's new mates on your plan (`subscription`) or on a
    /// Console API key (`api-key`).
    Mode { name: String, mode: ModeArg },
}

#[derive(Debug, Clone, Copy, clap::ValueEnum)]
enum ModeArg {
    Subscription,
    ApiKey,
    Codex,
}

#[derive(Debug, Subcommand)]
enum RoutineCmd {
    /// `ttyl routines add --workspace 1 morning-brief "0 8 * * 1-5" "Summarise my inbox"`
    Add {
        /// The mate it runs in (started if it isn't open).
        mate: String,
        /// Cron in local time (`minute hour day month weekday`) or `@daily`.
        schedule: String,
        #[arg(required = true, trailing_var_arg = true)]
        prompt: Vec<String>,
        #[arg(long)]
        profile: Option<String>,
        /// The workspace (its number) whose mate runs it.
        #[arg(long)]
        workspace: u32,
    },
    Rm {
        id: String,
    },
    /// Run now, ignoring the schedule.
    Run {
        id: String,
    },
    On {
        id: String,
    },
    Off {
        id: String,
    },
}

fn when(ms: Option<i64>) -> String {
    use chrono::TimeZone;
    ms.and_then(|ms| chrono::Local.timestamp_millis_opt(ms).single())
        .map(|t| t.format("%a %d %b %H:%M").to_string())
        .unwrap_or_else(|| "-".into())
}

/// `ttyl host pair`: a host code from ttyld, with the name the hub
/// reaches this machine by.
async fn host_pair(client: &Client) -> anyhow::Result<()> {
    let mut view: RemoteView = client.get("/v1/remote").await?;
    if !view.enabled {
        view = client
            .request(
                Method::PUT,
                "/v1/remote",
                Some(&PutRemote { enabled: true }),
            )
            .await?;
        println!("Turned on tailnet access, so a hub can reach this machine.");
    }
    // ttyld asks Tailscale right after it's turned on; give it a moment.
    for _ in 0..20 {
        if view.tailnet.is_some() || view.error.is_some() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        view = client.get("/v1/remote").await?;
    }
    if view.tailnet.is_none() {
        anyhow::bail!(view
            .error
            .unwrap_or_else(|| "Tailscale isn't ready yet.".into()));
    }
    let view: RemoteView = client
        .post(
            "/v1/remote/pair",
            &StartPairing {
                kind: DeviceKind::Host,
            },
        )
        .await?;
    let (Some(p), Some(tn)) = (view.host_pairing, view.tailnet) else {
        anyhow::bail!("ttyld didn't open a host code");
    };
    let code = if p.code.len() == 8 {
        format!("{}-{}", &p.code[..4], &p.code[4..])
    } else {
        p.code
    };
    println!("Code:  {code}");
    println!("Host:  {}", tn.dns_name);
    println!("Valid until {}.", when(Some(p.expires_at)));
    println!(
        "On the hub: Settings › Hosts › Add host, or `ttyl hosts add {code} --host {}`.",
        tn.dns_name
    );
    Ok(())
}

async fn hosts(client: &Client, cmd: HostsCmd) -> anyhow::Result<()> {
    match cmd {
        HostsCmd::Ls { json } => {
            let all: Vec<PeerView> = client.get("/v1/hosts").await?;
            if json {
                println!("{}", serde_json::to_string(&all)?);
                return Ok(());
            }
            if all.is_empty() {
                println!("No hosts yet. Run `ttyl host pair` on one, then `ttyl hosts add`.");
            }
            for h in all {
                let state = if h.online {
                    "online".to_owned()
                } else {
                    format!("offline since {}", when(h.last_seen_at))
                };
                let queued = match h.queued {
                    0 => String::new(),
                    n => format!(", {n} waiting"),
                };
                println!(
                    "{:<16} {:<24} {state}, {} mates{queued}",
                    h.id,
                    format!("{}:{}", h.address, h.port),
                    h.mates
                );
            }
        }
        HostsCmd::Add { code, host, name } => {
            let h: PeerView = client
                .post(
                    "/v1/hosts",
                    &AddHost {
                        code,
                        address: host,
                        port: None,
                        name,
                    },
                )
                .await?;
            println!("Added {} as `{}`.", h.name, h.id);
        }
        HostsCmd::Rm { id } => {
            client
                .raw(Method::DELETE, &format!("/v1/hosts/{id}"), None::<&()>)
                .await?;
            println!("Removed {id}.");
        }
    }
    Ok(())
}

async fn host_status(client: &Client, json: bool) -> anyhow::Result<()> {
    let h: HostView = client.get("/v1/host").await?;
    if json {
        println!("{}", serde_json::to_string(&h)?);
        return Ok(());
    }
    let gb = |b: Option<u64>| b.map_or("-".into(), |b| format!("{:.1} GB", b as f64 / 1e9));
    println!("{}  {} {}  ttyld {}", h.name, h.os, h.arch, h.version);
    println!(
        "cpu {} cores, load {}",
        h.cpu_cores,
        h.load_avg.map_or("-".into(), |l| format!(
            "{:.2} {:.2} {:.2}",
            l[0], l[1], l[2]
        ))
    );
    println!("memory {} free of {}", gb(h.mem_free), gb(h.mem_total));
    if let Some(b) = h.on_battery {
        println!("{}", if b { "on battery" } else { "on power" });
    }
    if let Some(s) = h.idle_secs {
        println!("idle {}m {}s", s / 60, s % 60);
    }
    println!(
        "mates {} open, {} working, max {}",
        h.mates, h.mates_working, h.max_mates
    );
    println!(
        "mode {}, {}",
        serde_json::to_value(h.mode)?.as_str().unwrap_or("?"),
        if h.lending {
            "taking work"
        } else {
            "not taking work"
        }
    );
    for a in h.agents.iter().filter(|a| a.installed) {
        let signed = match a.signed_in {
            Some(true) => "signed in",
            Some(false) => "signed out",
            None => "sign-in unknown",
        };
        let limit = match a.limit {
            Some(LimitStatus::Limited) => format!(", limited until {}", when(a.limited_until)),
            Some(LimitStatus::Warning) => ", near its limit".into(),
            _ => String::new(),
        };
        println!("  {:<12} {signed}{limit}", a.id);
    }
    Ok(())
}

fn routine_line(r: &RoutineView) -> String {
    format!(
        "{}  {:<3} {:<14} {:<16} {:<3} next {:<16} last {}  {}",
        r.id,
        r.workspace,
        r.mate,
        r.schedule,
        if r.enabled { "on" } else { "off" },
        when(r.next_run_at),
        r.last_result.as_deref().unwrap_or("-"),
        r.prompt.chars().take(40).collect::<String>()
    )
}

/// `ttyl status`: one line per mate, one line for a statusline, or JSON.
/// `1h 05m`, `42s`: a duration for the baseline table.
fn human_secs(s: f64) -> String {
    let t = s.round() as i64;
    match t {
        0..=89 => format!("{t}s"),
        90..=5399 => format!("{}m {:02}s", t / 60, t % 60),
        _ => format!("{}h {:02}m", t / 3600, t % 3600 / 60),
    }
}

/// One table of the baseline: the numbers of the time before, of the time
/// with Crew on, and the change.
fn baseline_table(b: &CrewBaseline) -> String {
    use std::fmt::Write;
    fn row(
        out: &mut String,
        label: &str,
        before: Option<f64>,
        on: Option<Option<f64>>,
        fmt: &dyn Fn(f64) -> String,
    ) {
        let cell = |v: Option<f64>| v.map_or("-".to_string(), fmt);
        let _ = write!(out, "{label:<34}{:>12}", cell(before));
        if let Some(on) = on {
            let diff = match (before, on) {
                (Some(a), Some(b)) => {
                    let d = b - a;
                    format!("{}{}", if d >= 0.0 { "+" } else { "-" }, fmt(d.abs()))
                }
                _ => "-".into(),
            };
            let _ = write!(out, "{:>12}{diff:>12}", cell(on));
        }
        out.push('\n');
    }
    let when = |ms: i64| {
        chrono::DateTime::from_timestamp_millis(ms)
            .map(|d| d.format("%Y-%m-%d %H:%M UTC").to_string())
            .unwrap_or_default()
    };
    let mut out = format!(
        "Workspace {}: Crew is {}.\n",
        b.workspace,
        if b.crew { "on" } else { "off" }
    );
    out += &format!("Before: {} to {}", when(b.before.from), when(b.before.to));
    if let Some(on) = &b.on {
        out += &format!("   On: {} to {}", when(on.from), when(on.to));
    }
    out += "\n\n";
    let _ = write!(out, "{:<34}{:>12}", "", "before");
    if b.on.is_some() {
        let _ = write!(out, "{:>12}{:>12}", "on", "change");
    }
    out.push('\n');
    let n = |v: f64| format!("{v:.0}");
    let n1 = |v: f64| format!("{v:.1}");
    let n2 = |v: f64| format!("{v:.2}");
    let rows = |w: &CrewWindow| -> Vec<(&'static str, Option<f64>, u8)> {
        vec![
            ("handoffs", Some(f64::from(w.handoffs)), 0),
            ("runs with a handoff", Some(f64::from(w.runs)), 0),
            ("handoffs per run", w.handoffs_per_run, 1),
            ("handoff to reply, median", w.reply_median_s, 3),
            ("handoff to reply, p90", w.reply_p90_s, 3),
            ("handoffs never answered", Some(f64::from(w.unanswered)), 0),
            ("work waiting to be delivered, median", w.wait_median_s, 3),
            ("work waiting to be delivered, p90", w.wait_p90_s, 3),
            ("session errors per day", Some(w.session_errors_per_day), 2),
            ("stall nudges per day", Some(w.stall_nudges_per_day), 2),
            ("stall restarts per day", Some(w.stall_restarts_per_day), 2),
            ("restarts per day", Some(w.restarts_per_day), 2),
            (
                "runs that reached a merge card",
                Some(f64::from(w.runs_with_card)),
                0,
            ),
            ("cards merged", Some(f64::from(w.cards_merged)), 0),
            ("first handoff to card, median", w.to_card_median_s, 3),
            ("first handoff to merge, median", w.to_merged_median_s, 3),
        ]
    };
    let before = rows(&b.before);
    let on = b.on.as_ref().map(rows);
    for (i, (label, v, kind)) in before.iter().enumerate() {
        let fmt: &dyn Fn(f64) -> String = match kind {
            0 => &n,
            1 => &n1,
            2 => &n2,
            _ => &human_secs,
        };
        row(&mut out, label, *v, on.as_ref().map(|o| o[i].1), fmt);
    }
    out
}

/// `ttyl crew baseline`.
async fn crew_baseline(
    client: &Client,
    workspace: u32,
    days: u32,
    json: bool,
) -> anyhow::Result<()> {
    let b: CrewBaseline = client
        .get(&format!(
            "/v1/crew/baseline?workspace={workspace}&days={days}"
        ))
        .await?;
    if json {
        println!("{}", serde_json::to_string(&b)?);
    } else {
        print!("{}", baseline_table(&b));
    }
    Ok(())
}

/// `1h 05m ago`-style age of a ms timestamp.
fn age(at: i64) -> String {
    format!("{} ago", human_secs((now_ms() - at).max(0) as f64 / 1000.0))
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

/// What is left until `at` (ms), or `expired`.
fn time_left(at: i64) -> String {
    let left = at - now_ms();
    if left <= 0 {
        "expired".into()
    } else {
        format!("{} left", human_secs(left as f64 / 1000.0))
    }
}

/// The text of `ttyl crew debug`.
fn debug_text(d: &CrewDebug) -> String {
    use std::fmt::Write;
    let mut out = String::new();
    if !d.crew {
        let _ = writeln!(out, "Crew is off in workspace {}.", d.workspace);
        return out;
    }
    let _ = writeln!(out, "Crew, workspace {}", d.workspace);
    for w in &d.warnings {
        let _ = writeln!(out, "warning: {w}");
    }
    let _ = writeln!(out, "\nStages:");
    for s in &d.stages {
        let _ = write!(out, "- {} ({}), {} queued", s.stage, s.role, s.queued);
        if s.mates.is_empty() {
            let _ = writeln!(out, ", no mate");
            continue;
        }
        let _ = writeln!(out);
        for m in &s.mates {
            let _ = write!(
                out,
                "    {} {}",
                m.label,
                if m.busy { "busy" } else { "idle" }
            );
            if let Some(r) = &m.run {
                let _ = write!(out, ", run {r}");
            }
            let _ = writeln!(out);
        }
    }
    let _ = writeln!(out, "\nQueue (next first):");
    if d.queue.is_empty() {
        let _ = writeln!(out, "  empty");
    }
    for (i, q) in d.queue.iter().enumerate() {
        let _ = write!(
            out,
            "{:>3}. {} {} run {} from {}, {}: {}",
            i + 1,
            q.stage,
            q.kind,
            q.run,
            q.from,
            age(q.enqueued_at),
            q.task.lines().next().unwrap_or("")
        );
        if let (Some(p), Some(u)) = (&q.prefer, q.prefer_until) {
            let _ = write!(out, " [prefers {p}, {}]", time_left(u));
        }
        let _ = writeln!(out);
    }
    if !d.tasks.is_empty() {
        let _ = writeln!(out, "\nTasks (needs):");
        for t in &d.tasks {
            let _ = write!(out, "  {} {} {} run {}", t.id, t.stage, t.state, t.run);
            if !t.needs.is_empty() {
                let _ = write!(out, ", needs {}", t.needs.join(", "));
            }
            if let Some(w) = &t.block_reason {
                let _ = write!(out, " ({w})");
            }
            if t.block_kind.as_deref() == Some("needs_failed") {
                let _ = write!(
                    out,
                    " <- decide: ttyl crew decide {} retry|continue|cancel",
                    t.id
                );
            }
            let _ = writeln!(out);
        }
    }
    let _ = writeln!(out, "\nClaims held (lease, epoch):");
    if d.leases.is_empty() {
        let _ = writeln!(out, "  none");
    }
    for l in &d.leases {
        let _ = writeln!(
            out,
            "  {} run {}: {} epoch {}, lease {}",
            l.stage,
            l.run,
            l.mate_id,
            l.epoch,
            time_left(l.lease_until)
        );
    }
    let _ = writeln!(out, "\nLatest claim events:");
    if d.claims.is_empty() {
        let _ = writeln!(out, "  none");
    }
    for e in &d.claims {
        let _ = writeln!(
            out,
            "  #{} {} {} {} run {}: {}",
            e.seq,
            age(e.at),
            e.kind,
            e.mate_id.as_deref().unwrap_or("-"),
            e.run.as_deref().unwrap_or("-"),
            e.detail
        );
    }
    let _ = writeln!(out, "\nEvent log tail (last seq {}):", d.last_seq);
    for e in &d.events {
        let _ = writeln!(
            out,
            "  #{} {} {} {}: {}",
            e.seq,
            age(e.at),
            e.kind,
            e.mate_id.as_deref().unwrap_or("-"),
            e.detail
        );
    }
    out
}

/// `ttyl crew debug`.
async fn crew_debug(client: &Client, workspace: u32, tail: u32, json: bool) -> anyhow::Result<()> {
    let d: CrewDebug = client
        .get(&format!("/v1/crew/debug?workspace={workspace}&tail={tail}"))
        .await?;
    if json {
        println!("{}", serde_json::to_string(&d)?);
    } else {
        print!("{}", debug_text(&d));
    }
    Ok(())
}

/// `s`, cut to at most `n` chars, with a trailing `…` when it was longer.
fn trunc(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        return s.to_string();
    }
    let mut t: String = s.chars().take(n).collect();
    t.push('…');
    t
}

fn feed_line(i: &FeedItem, why: bool) -> String {
    let detail = trunc(i.detail.trim(), 160);
    let prefix = match &i.held {
        Some(code) => format!("[{code}] "),
        None => String::new(),
    };
    if why {
        format!("- {prefix}{:.2} {detail} (why: {})", i.score, i.reason)
    } else {
        format!("- {prefix}{detail}")
    }
}

/// The text of `ttyl feed`.
fn feed_text(v: &CrewFeed, why: bool) -> String {
    use std::fmt::Write;
    let mut out = String::new();
    let _ = write!(out, "Crew feed, {}", v.mate_id);
    if let Some(r) = &v.run {
        let _ = write!(out, ", run {r}");
    }
    let _ = writeln!(out);
    let _ = writeln!(out, "Urgent ({} and up): {}", v.urgent_from, v.urgent.len());
    for i in &v.urgent {
        let _ = writeln!(out, "{}", feed_line(i, why));
    }
    let _ = writeln!(
        out,
        "Digest, next turn ({} of {} slots): {}",
        v.digest.used,
        v.digest.of,
        v.digest.items.len()
    );
    for i in &v.digest.items {
        let _ = writeln!(out, "{}", feed_line(i, why));
    }
    let _ = writeln!(out, "Held: {}", v.held.total);
    for c in &v.held.by_reason {
        let _ = writeln!(out, "{:>4} {}", c.count, c.label);
    }
    for i in &v.held.items {
        let _ = writeln!(out, "{}", feed_line(i, why));
    }
    out
}

/// `ttyl feed <mate>`.
async fn crew_feed_cmd(
    client: &Client,
    mate: &str,
    run: Option<String>,
    held: u32,
    why: bool,
    json: bool,
) -> anyhow::Result<()> {
    let c = resolve(client, mate).await?;
    let mut url = format!(
        "/v1/crew/feed?workspace={}&mate={}&held={held}",
        c.workspace, c.id
    );
    if let Some(r) = run.filter(|r| !r.is_empty()) {
        url.push_str(&format!("&run={r}"));
    }
    let v: CrewFeed = client.get(&url).await?;
    if json {
        println!("{}", serde_json::to_string(&v)?);
    } else {
        print!("{}", feed_text(&v, why));
    }
    Ok(())
}

async fn status(client: &Client, json: bool, one_line: bool) -> anyhow::Result<()> {
    let all: Vec<MateView> = client.get("/v1/mates").await?;
    if json {
        let rows: Vec<serde_json::Value> = all
            .iter()
            .map(|c| {
                serde_json::json!({
                    "id": c.id,
                    "number": c.number,
                    "name": c.name,
                    "status": c.status.as_str(),
                    "note": c.status_note,
                    "unread": c.unread,
                    "workspace": c.workspace,
                })
            })
            .collect();
        println!("{}", serde_json::to_string(&rows)?);
    } else if one_line {
        let parts: Vec<String> = all
            .iter()
            .map(|c| {
                format!(
                    "{} {}:{}",
                    c.number,
                    c.name.as_deref().unwrap_or("mate"),
                    c.status.as_str()
                )
            })
            .collect();
        println!("{}", parts.join(" · "));
    } else if all.is_empty() {
        println!("No mates open.");
    } else {
        for c in &all {
            println!("{}", line(c));
        }
    }
    Ok(())
}

/// `ttyl term ls|open|close`.
async fn term_cmd(client: &Client, cmd: TermCmd) -> anyhow::Result<()> {
    use ttyl_api::api::{OpenTerm, TermView};
    let show = |t: &TermView| {
        format!(
            "{}  {:<6} {:<24} {}{}",
            t.id,
            t.kind,
            t.title,
            t.cwd,
            t.exited
                .map(|c| format!("  (exited {c})"))
                .unwrap_or_default()
        )
    };
    match cmd {
        TermCmd::Ls { mate } => {
            let c = resolve(client, &mate).await?;
            let all: Vec<TermView> = client.get(&format!("/v1/mates/{}/terms", c.id)).await?;
            if all.is_empty() {
                println!("#{} has no terminals open.", c.number);
            }
            for t in &all {
                println!("{}", show(t));
            }
        }
        TermCmd::Open {
            mate,
            run,
            nvim,
            title,
        } => {
            let c = resolve(client, &mate).await?;
            let (kind, command) = match (run, nvim) {
                (Some(r), _) => ("run", Some(r)),
                (None, Some(files)) => ("nvim", Some(files.join(" ")).filter(|f| !f.is_empty())),
                (None, None) => ("shell", None),
            };
            let t: TermView = client
                .post(
                    &format!("/v1/mates/{}/terms", c.id),
                    &OpenTerm {
                        kind: Some(kind.into()),
                        command,
                        title,
                        ..Default::default()
                    },
                )
                .await?;
            println!("{}", show(&t));
        }
        TermCmd::Close { id } => {
            client
                .raw(Method::DELETE, &format!("/v1/terms/{id}"), None::<&()>)
                .await?;
            println!("Closed {id}.");
        }
    }
    Ok(())
}

/// Everything `ttyl ask` was given.
struct Ask {
    target: String,
    question: String,
    file: Option<PathBuf>,
    lines: Option<String>,
    stdin: bool,
    name: Option<String>,
    lang: Option<String>,
    steer: bool,
    wait: bool,
    timeout: u64,
    json: bool,
}

/// `ttyl ask`: quote the code, send it to one mate, and with `--wait`
/// print the reply to that message.
async fn ask_mate(client: &Client, a: Ask) -> anyhow::Result<()> {
    use std::io::Read;
    use ttyld::quote;

    if a.stdin && a.file.is_some() {
        anyhow::bail!("use --file or --stdin, not both");
    }
    let mut code = String::new();
    let mut lines = None;
    let shown = a
        .name
        .clone()
        .or_else(|| a.file.as_ref().map(|f| f.display().to_string()));
    if let Some(file) = &a.file {
        let text = std::fs::read_to_string(file)
            .map_err(|e| anyhow::anyhow!("can't read {}: {e}", file.display()))?;
        code = match &a.lines {
            Some(l) => {
                let l = quote::Lines::parse(l).map_err(anyhow::Error::msg)?;
                lines = Some(l);
                quote::slice(&text, l).map_err(anyhow::Error::msg)?
            }
            None => text,
        };
    } else if a.stdin {
        std::io::stdin().read_to_string(&mut code)?;
        if let Some(l) = &a.lines {
            lines = Some(quote::Lines::parse(l).map_err(anyhow::Error::msg)?);
        }
    } else if a.lines.is_some() {
        anyhow::bail!("--lines needs --file or --stdin");
    }
    let text = quote::message(
        &a.question,
        &code,
        &quote::Source {
            path: shown.as_deref(),
            lines,
            lang: a.lang.as_deref(),
        },
    );
    if text.trim().is_empty() {
        anyhow::bail!("nothing to ask: give a question, --file or --stdin");
    }

    let open: Vec<MateView> = client.get("/v1/mates").await?;
    let t = a.target.trim_start_matches(['#', '@']).to_ascii_lowercase();
    let found = open
        .iter()
        .find(|c| c.number.to_string() == t || c.name.as_deref() == Some(&t) || c.id == t);
    let mut targets = Targets::default();
    let mut new_name = None;
    match found {
        Some(c) => targets.ids.push(c.id.clone()),
        None if !t.is_empty()
            && t.chars()
                .all(|ch| ch.is_alphanumeric() || ch == '-' || ch == '_')
            && !t.chars().all(|ch| ch.is_ascii_digit()) =>
        {
            new_name = Some(t.clone())
        }
        None => anyhow::bail!("no open mate matches `{}`", a.target),
    }

    // Listen before sending, so a fast reply can't slip past.
    let mut events = if a.wait {
        Some(client.stream().await?)
    } else {
        None
    };
    let r: SendResult = client
        .post(
            "/v1/messages",
            &SendMessage {
                via: Some(targets.via()),
                route: None,
                targets,
                text,
                new_name,
                new_workspace: None,
                new_model: None,
                attachments: Vec::new(),
                steer: a.steer,
                at_reset: false,
                backlog: None,
                idempotency_key: None,
                tone: None,
            },
        )
        .await?;
    let d = r
        .deliveries
        .first()
        .ok_or_else(|| anyhow::anyhow!("ttyld didn't deliver the message"))?
        .clone();
    let mates: Vec<MateView> = client.get("/v1/mates").await?;
    let mate = mates.iter().find(|c| c.id == d.mate_id);
    let who = serde_json::json!({
        "id": d.mate_id,
        "number": mate.map(|c| c.number),
        "name": mate.and_then(|c| c.name.clone()),
    });

    let mut reply: Option<MessageView> = None;
    if let Some(events) = events.as_mut() {
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(a.timeout);
        let mut told_ask = false;
        loop {
            let ev = match tokio::time::timeout_at(deadline, events.next()).await {
                Err(_) => anyhow::bail!(
                    "no reply after {}s; see `ttyl log {}`",
                    a.timeout,
                    d.mate_id
                ),
                Ok(None) => anyhow::bail!("ttyld closed the stream before the mate answered"),
                Ok(Some(ev)) => ev?,
            };
            match ev {
                StreamEvent::Message { message }
                    if message.mate_id == d.mate_id
                        && message.role == Role::Mate
                        && message.reply_to.as_deref() == Some(d.msg_id.as_str()) =>
                {
                    reply = Some(message);
                    break;
                }
                StreamEvent::Mate { mate } if mate.id == d.mate_id => {
                    match mate.status {
                        ttyl_api::Status::Error => anyhow::bail!(
                            "#{} stopped with an error: {}",
                            mate.number,
                            mate.status_note.unwrap_or_default()
                        ),
                        ttyl_api::Status::Ask if !told_ask && !a.json => {
                            told_ask = true;
                            eprintln!("#{} is asking you something; answer it in ttyl (or `ttyl approvals`).", mate.number);
                        }
                        _ => {}
                    }
                }
                _ => {}
            }
        }
    }

    if a.json {
        println!(
            "{}",
            serde_json::json!({
                "mate": who,
                "msg_id": d.msg_id,
                "reply": reply.as_ref().map(|m| &m.text),
                "options": reply.as_ref().map(|m| &m.options),
            })
        );
    } else if let Some(m) = reply {
        println!("{}", m.text);
        for o in m.options {
            println!("  · {o}");
        }
    } else {
        let n = mate.map(|c| format!("#{}", c.number)).unwrap_or_default();
        println!("Sent to {n}.");
    }
    Ok(())
}

fn line(c: &MateView) -> String {
    format!(
        "#{:<2} {:<16} {:<8} {}{}",
        c.number,
        c.name.as_deref().unwrap_or("-"),
        c.status.as_str(),
        c.status_note.as_deref().unwrap_or(""),
        if c.unread > 0 {
            format!("  ({} unread)", c.unread)
        } else {
            String::new()
        }
    )
}

async fn resolve(client: &Client, target: &str) -> anyhow::Result<MateView> {
    let all: Vec<MateView> = client.get("/v1/mates").await?;
    let t = target.trim_start_matches(['#', '@']).to_ascii_lowercase();
    all.into_iter()
        .find(|c| c.number.to_string() == t || c.name.as_deref() == Some(&t) || c.id == t)
        .ok_or_else(|| anyhow::anyhow!("no open mate matches `{target}`"))
}

/// Splits leading `@` mentions off a message.
fn parse_mentions(text: &str) -> (Vec<String>, String) {
    let mut mentions = Vec::new();
    let mut rest = text.trim_start();
    while let Some(after) = rest.strip_prefix('@') {
        let end = after.find(char::is_whitespace).unwrap_or(after.len());
        mentions.push(after[..end].to_owned());
        rest = after[end..].trim_start();
    }
    (mentions, rest.to_owned())
}

fn is_mate_shell_cmd(cmd: &Cmd) -> bool {
    matches!(
        cmd,
        Cmd::Handoff { .. }
            | Cmd::ReadBox { .. }
            | Cmd::ShowBox { .. }
            | Cmd::Studio { .. }
            | Cmd::Crew { cmd: None }
    )
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let cli = Cli::parse();
    if std::env::var_os("TTYL_TOOLS_SOCKET").is_some() && !is_mate_shell_cmd(&cli.cmd) {
        eprintln!(
            "ttyl: owner commands are blocked inside a mate; use ttyl handoff, ttyl read-box, ttyl show-box, or ttyl crew"
        );
        std::process::exit(2);
    }
    // The service serves the default socket; a ttyl pointed elsewhere
    // talks to a ttyld of its own (a dev or throwaway copy).
    let own_socket = cli
        .socket
        .as_ref()
        .is_some_and(|s| *s != paths::socket_path());
    let client = Client::new(cli.socket.unwrap_or_else(paths::socket_path));
    match cli.cmd {
        Cmd::AgentConnection { agent } => {
            if ttyld::agents::by_id(&agent).is_none() {
                anyhow::bail!("unknown coding agent");
            }
            client
                .raw(
                    ttyl_client::Method::POST,
                    &format!("/v1/agents/{agent}/connection"),
                    Some(&ttyl_api::api::AgentConnectionChange {
                        disconnected: false,
                    }),
                )
                .await?;
        }
        Cmd::Handoff { to, task, context } => {
            let context = match context.as_deref() {
                Some("-") => Some(std::io::read_to_string(std::io::stdin())?),
                _ => context,
            };
            let mut args = serde_json::json!({ "to": to, "task": task.join(" ") });
            if let Some(c) = context {
                args["context"] = c.into();
            }
            shell_tool("handoff", args).await
        }
        Cmd::ReadBox {
            mate,
            limit,
            session,
        } => {
            let mut args = serde_json::json!({ "mate": mate });
            if let Some(n) = limit {
                args["limit"] = n.into();
            }
            if let Some(s) = session {
                args["session"] = s.into();
            }
            shell_tool("read_box", args).await
        }
        Cmd::ShowBox { mate } => {
            let args = match mate {
                Some(m) => serde_json::json!({ "mate": m }),
                None => serde_json::json!({}),
            };
            shell_tool("show_box", args).await
        }
        Cmd::Studio { open, note } => {
            let mut args = serde_json::json!({});
            if let Some(o) = open {
                args["open"] = o.into();
            }
            if let Some(n) = note {
                args["note"] = n.into();
            }
            shell_tool("studio", args).await
        }
        Cmd::Feed {
            mate,
            run,
            held,
            why,
            json,
        } => crew_feed_cmd(&client, &mate, run, held, why, json).await?,
        Cmd::Crew { cmd: None } => shell_tool("crew", serde_json::json!({})).await,
        Cmd::Crew {
            cmd:
                Some(CrewCmd::Baseline {
                    workspace,
                    days,
                    json,
                }),
        } => crew_baseline(&client, workspace, days, json).await?,
        Cmd::Crew {
            cmd:
                Some(CrewCmd::Debug {
                    workspace,
                    tail,
                    json,
                }),
        } => crew_debug(&client, workspace, tail, json).await?,
        Cmd::Crew {
            cmd: Some(CrewCmd::Decide { task, decision }),
        } => {
            let decision = match decision {
                DecisionArg::Retry => ttyl_api::api::CrewDecision::Retry,
                DecisionArg::Continue => ttyl_api::api::CrewDecision::Continue,
                DecisionArg::Cancel => ttyl_api::api::CrewDecision::Cancel,
            };
            let r: serde_json::Value = client
                .post(
                    &format!("/v1/crew/tasks/{task}/decide"),
                    &ttyl_api::api::CrewDecide { decision },
                )
                .await?;
            println!("{}", r["said"].as_str().unwrap_or("done"));
        }
        Cmd::Doctor => doctor(&client).await,
        Cmd::Setup { headless } => {
            anyhow::ensure!(
                headless,
                "the desktop app sets ttyl up; on a machine with no desktop, run `ttyl setup --headless`"
            );
            if !setup_headless(&client, own_socket).await? {
                std::process::exit(1);
            }
        }
        Cmd::App { cmd } => {
            client
                .raw(Method::POST, "/v1/app/action", Some(&cmd.action()))
                .await?;
        }
        Cmd::Service { cmd } => service(&client, cmd, own_socket).await?,
        Cmd::Host { cmd: HostCmd::Pair } => host_pair(&client).await?,
        Cmd::Host {
            cmd: HostCmd::Status { json },
        } => host_status(&client, json).await?,
        Cmd::Hosts { cmd } => hosts(&client, cmd.unwrap_or(HostsCmd::Ls { json: false })).await?,
        Cmd::Mcp { allow_approvals } => {
            ttyld::mcp::serve_stdio(ttyld::mcp::Server::new(client, allow_approvals)).await?
        }
        Cmd::Ls { json } => {
            let all: Vec<MateView> = client.get("/v1/mates").await?;
            if json {
                println!("{}", serde_json::to_string(&all)?);
                return Ok(());
            }
            if all.is_empty() {
                println!("No mates open.");
            }
            for c in &all {
                println!("{}", line(c));
            }
        }
        Cmd::New { name, profile } => {
            let c: MateView = client
                .post(
                    "/v1/mates",
                    &CreateMate {
                        profile,
                        name,
                        ..Default::default()
                    },
                )
                .await?;
            println!("{}", line(&c));
        }
        Cmd::Send { text } => {
            let (mentions, text) = parse_mentions(&text.join(" "));
            let mut targets = Targets::default();
            let mut new_name = None;
            let open: Vec<MateView> = client.get("/v1/mates").await?;
            for m in mentions {
                let lower = m.to_ascii_lowercase();
                if lower == "all" {
                    targets.all = true;
                } else if let Some(c) = open.iter().find(|c| c.number.to_string() == lower) {
                    targets.ids.push(c.id.clone());
                } else if open.iter().any(|c| c.name.as_deref() == Some(&lower)) {
                    targets.names.push(lower);
                } else {
                    new_name = Some(lower);
                }
            }
            if targets.all && open.is_empty() {
                targets.all = false;
            }
            let r: SendResult = client
                .post(
                    "/v1/messages",
                    &SendMessage {
                        via: Some(targets.via()),
                        route: None,
                        targets,
                        text,
                        new_name,
                        new_workspace: None,
                        new_model: None,
                        attachments: Vec::new(),
                        steer: false,
                        at_reset: false,
                        backlog: None,
                        idempotency_key: None,
                        tone: None,
                    },
                )
                .await?;
            println!("Sent to {} mate(s).", r.deliveries.len());
        }
        Cmd::Status { json, line } => status(&client, json, line).await?,
        Cmd::Term { cmd } => term_cmd(&client, cmd).await?,
        Cmd::Ask {
            target,
            text,
            file,
            lines,
            stdin,
            name,
            lang,
            steer,
            wait,
            timeout,
            json,
        } => {
            let ask = Ask {
                target,
                question: text.join(" "),
                file,
                lines,
                stdin,
                name,
                lang,
                steer,
                wait,
                timeout,
                json,
            };
            ask_mate(&client, ask).await?
        }
        Cmd::Log { target, last, json } => {
            let c = resolve(&client, &target).await?;
            let mut msgs: Vec<MessageView> =
                client.get(&format!("/v1/mates/{}/messages", c.id)).await?;
            if let Some(n) = last {
                let skip = msgs.len().saturating_sub(n);
                msgs.drain(..skip);
            }
            if json {
                println!("{}", serde_json::to_string(&msgs)?);
                msgs.clear();
            }
            for m in msgs {
                let who = match m.role {
                    Role::User => "you",
                    Role::Mate => c.name.as_deref().unwrap_or("mate"),
                    Role::System => "ttyld",
                };
                match m.file {
                    Some(f) => println!("{who}: [file {} · {} bytes]", f.name, f.size),
                    None => println!("{who}: {}", m.text),
                }
            }
            let _: MateView = client
                .request(
                    Method::PATCH,
                    &format!("/v1/mates/{}", c.id),
                    Some(&PatchMate {
                        read: true,
                        ..Default::default()
                    }),
                )
                .await?;
        }
        Cmd::Approvals => {
            let all: Vec<ApprovalView> = client.get("/v1/approvals").await?;
            if all.is_empty() {
                println!("Nothing waiting for you.");
            }
            for a in all {
                println!(
                    "{}  {}  {}\n    {}",
                    a.id, a.tool_name, a.description, a.input_preview
                );
            }
        }
        Cmd::Allow { approval } => answer(&client, &approval, Behavior::Allow).await?,
        Cmd::Deny { approval } => answer(&client, &approval, Behavior::Deny).await?,
        Cmd::Rename { target, name } => {
            let c = resolve(&client, &target).await?;
            let c: MateView = client
                .request(
                    Method::PATCH,
                    &format!("/v1/mates/{}", c.id),
                    Some(&PatchMate {
                        name: Some(name),
                        ..Default::default()
                    }),
                )
                .await?;
            println!("{}", line(&c));
        }
        Cmd::Archive { target } => {
            let c = resolve(&client, &target).await?;
            client
                .raw(
                    Method::POST,
                    &format!("/v1/mates/{}/archive", c.id),
                    None::<&()>,
                )
                .await?;
            println!("Archiving #{}.", c.number);
        }
        Cmd::Restart { target } => {
            let c = resolve(&client, &target).await?;
            let c: MateView = client
                .post(&format!("/v1/mates/{}/restart", c.id), &())
                .await?;
            println!("{}", line(&c));
        }
        Cmd::Archived => {
            let all: Vec<ArchivedMate> = client.get("/v1/archived").await?;
            if all.is_empty() {
                println!("Nothing archived recently.");
            }
            for c in all {
                println!(
                    "{}  {:<16} {}",
                    c.id,
                    c.name.as_deref().unwrap_or("-"),
                    c.last_message.as_deref().unwrap_or("")
                );
            }
        }
        Cmd::Reopen { id } => {
            let c: MateView = client.post(&format!("/v1/mates/{id}/reopen"), &()).await?;
            println!("{}", line(&c));
        }
        Cmd::Plugin { cmd: None } => {
            let all: Vec<PluginView> = client.get("/v1/plugins").await?;
            if all.is_empty() {
                println!("No plugins yet. Add one with `ttyl plugin add <folder|zip|git url>`.");
            }
            for p in all {
                println!(
                    "{:<20} {:<10} {} commands/skills  {}",
                    p.name,
                    p.version.unwrap_or_default(),
                    p.commands.len(),
                    p.source
                );
            }
        }
        Cmd::Plugin {
            cmd: Some(PluginCmd::Add { source, plugin }),
        } => {
            let p: PluginView = client
                .post("/v1/plugins", &AddPlugin { source, plugin })
                .await?;
            println!(
                "Added {} for every mate ({} commands/skills).",
                p.name,
                p.commands.len()
            );
            if p.hooks {
                println!("It has hooks: they run commands on this Mac.");
            }
        }
        Cmd::Plugin {
            cmd: Some(PluginCmd::Rm { name }),
        } => {
            client
                .raw(Method::DELETE, &format!("/v1/plugins/{name}"), None::<&()>)
                .await?;
            println!("Removed {name}.");
        }
        Cmd::Profiles { cmd: None } => {
            let all: Vec<ProfileView> = client.get("/v1/profiles").await?;
            for p in all {
                let mode = match (p.mode, p.key_set) {
                    (ProfileMode::Subscription, _) => "plan",
                    (ProfileMode::ApiKey, true) => "api key",
                    (ProfileMode::ApiKey, false) => "api key (missing)",
                    (ProfileMode::Codex, _) => "codex",
                };
                println!(
                    "{:<16} {:<18} {} open, {} routines  {}",
                    p.name, mode, p.open, p.routines, p.path
                );
            }
        }
        Cmd::Profiles {
            cmd: Some(ProfileCmd::New { name, from }),
        } => {
            let p: ProfileView = client
                .post("/v1/profiles", &CreateProfile { name, from })
                .await?;
            println!("Created {} at {}", p.name, p.path);
        }
        Cmd::Profiles {
            cmd: Some(ProfileCmd::Rm { name }),
        } => {
            client
                .raw(Method::DELETE, &format!("/v1/profiles/{name}"), None::<&()>)
                .await?;
            println!("Moved {name} to the trash folder.");
        }
        Cmd::Profiles {
            cmd: Some(ProfileCmd::Mode { name, mode }),
        } => {
            let mode = match mode {
                ModeArg::Subscription => ProfileMode::Subscription,
                ModeArg::ApiKey => ProfileMode::ApiKey,
                ModeArg::Codex => ProfileMode::Codex,
            };
            let p: ProfileView = client
                .request(
                    Method::PATCH,
                    &format!("/v1/profiles/{name}"),
                    Some(&PatchProfile { mode: Some(mode) }),
                )
                .await?;
            match (p.mode, p.key_file) {
                (ProfileMode::ApiKey, Some(file)) if !p.key_set => println!(
                    "{} now runs new mates on a Console API key. Put ANTHROPIC_API_KEY=... in {file} \
                     and make it private: chmod 600 {file}",
                    p.name
                ),
                (ProfileMode::ApiKey, _) => {
                    println!("{} now runs new mates on its Console API key.", p.name)
                }
                (ProfileMode::Codex, _) => println!(
                    "{} now starts new mates on Codex, on your ChatGPT plan.",
                    p.name
                ),
                _ => println!("{} now runs new mates on your plan.", p.name),
            }
        }
        Cmd::Move { target, profile } => {
            let c = resolve(&client, &target).await?;
            let c: MateView = client
                .request(
                    Method::PATCH,
                    &format!("/v1/mates/{}", c.id),
                    Some(&PatchMate {
                        profile: Some(profile),
                        ..Default::default()
                    }),
                )
                .await?;
            println!("{}  ({})", line(&c), c.profile);
        }
        Cmd::Routines { cmd: None } => {
            let all: Vec<RoutineView> = client.get("/v1/routines").await?;
            if all.is_empty() {
                println!("No routines. Add one with `ttyl routines add`.");
            }
            for r in all {
                println!("{}", routine_line(&r));
            }
        }
        Cmd::Routines { cmd: Some(cmd) } => {
            let r: Option<RoutineView> = match cmd {
                RoutineCmd::Add {
                    mate,
                    schedule,
                    prompt,
                    profile,
                    workspace,
                } => Some(
                    client
                        .post(
                            "/v1/routines",
                            &CreateRoutine {
                                mate,
                                profile,
                                schedule,
                                prompt: prompt.join(" "),
                                enabled: None,
                                workspace,
                                title: None,
                                ..Default::default()
                            },
                        )
                        .await?,
                ),
                RoutineCmd::Rm { id } => {
                    client
                        .raw(Method::DELETE, &format!("/v1/routines/{id}"), None::<&()>)
                        .await?;
                    println!("Deleted.");
                    None
                }
                RoutineCmd::Run { id } => {
                    Some(client.post(&format!("/v1/routines/{id}/run"), &()).await?)
                }
                RoutineCmd::On { id } => Some(toggle(&client, &id, true).await?),
                RoutineCmd::Off { id } => Some(toggle(&client, &id, false).await?),
            };
            if let Some(r) = r {
                println!("{}", routine_line(&r));
            }
        }
        Cmd::Integrations { profile, cmd: None } => {
            let all: Vec<IntegrationView> = client
                .get(&format!("/v1/integrations?profile={profile}"))
                .await?;
            for i in &all {
                println!("{}", integration_line(i));
            }
            if let Some(i) = all.iter().find(|i| i.needs_app) {
                println!(
                    "\nSlack and Google need an OAuth app you register once (redirect URL {}). \
                     Save it with `ttyl integrations app <id> --client-id ...`.",
                    i.redirect_uri.as_deref().unwrap_or("-")
                );
            }
        }
        Cmd::Integrations {
            profile,
            cmd: Some(IntegrationCmd::Connect { id }),
        } => {
            let mut events = client.stream().await?;
            let started: ConnectStarted = client
                .post(
                    &format!("/v1/integrations/{id}/connect"),
                    &ConnectIntegration {
                        profile: Some(profile.clone()),
                        profiles: None,
                    },
                )
                .await?;
            if started.done {
                println!("{id} is connected. It needs no sign-in.");
                return Ok(());
            }
            match &started.user_code {
                Some(code) => println!(
                    "Your GitHub code is {code}. Opening GitHub to enter it. If it doesn't \
                     open, visit:\n{}",
                    started.auth_url
                ),
                None => println!(
                    "Opening your browser to sign in. If it doesn't open, visit:\n{}",
                    started.auth_url
                ),
            }
            let desktop = ["DISPLAY", "WAYLAND_DISPLAY"]
                .iter()
                .any(|v| std::env::var_os(v).is_some());
            if let Some(opener) = url_opener(std::env::consts::OS, desktop) {
                let _ = std::process::Command::new(opener)
                    .arg(&started.auth_url)
                    .spawn();
            }
            while let Some(ev) = events.next().await {
                if let StreamEvent::Integration { integration: i } = ev? {
                    if i.id != id || i.profile != profile {
                        continue;
                    }
                    match i.state {
                        IntegrationState::Connecting => continue,
                        IntegrationState::Connected => {
                            println!(
                                "{} is connected to {profile}. New mates there can use it.",
                                i.name
                            );
                            break;
                        }
                        _ => anyhow::bail!("{}", integration_line(&i)),
                    }
                }
            }
        }
        Cmd::Integrations {
            profile,
            cmd: Some(IntegrationCmd::Disconnect { id }),
        } => {
            let i: IntegrationView = client
                .request(
                    Method::DELETE,
                    &format!("/v1/integrations/{id}?profile={profile}"),
                    None::<&()>,
                )
                .await?;
            println!("Disconnected {} from {profile}.", i.name);
        }
        Cmd::Integrations {
            cmd: Some(IntegrationCmd::App { id, client_id }),
            ..
        } => {
            let secret = match std::env::var("TTYL_CLIENT_SECRET") {
                Ok(s) => s,
                Err(_) => {
                    eprintln!("Client secret (then Enter; leave empty for none):");
                    let mut line = String::new();
                    std::io::stdin().read_line(&mut line)?;
                    line
                }
            };
            let views: Vec<IntegrationView> = client
                .request(
                    Method::PUT,
                    &format!("/v1/integrations/{id}/app"),
                    Some(&IntegrationApp {
                        client_id,
                        client_secret: Some(secret.trim().to_owned()).filter(|s| !s.is_empty()),
                    }),
                )
                .await?;
            let names: Vec<&str> = views.iter().map(|v| v.name.as_str()).collect();
            println!(
                "Saved the app in the Keychain. Connect {} next.",
                names.join(" or ")
            );
        }
        Cmd::Team { cmd: None } => {
            let list: Vec<WorkspaceView> = client.get("/v1/workspaces").await?;
            let with_team: Vec<u32> = list.iter().filter(|w| w.team).map(|w| w.n).collect();
            if with_team.is_empty() {
                println!("No coding team yet: ttyl team setup <workspace>");
            }
            for n in with_team {
                let f: FactoryView = client.get(&format!("/v1/workspaces/{n}/team")).await?;
                print_team(&f);
            }
        }
        Cmd::Team {
            cmd: Some(TeamCmd::Setup { workspace }),
        } => {
            let f: FactoryView = client
                .post(
                    &format!("/v1/workspaces/{workspace}/team"),
                    &serde_json::json!({}),
                )
                .await?;
            print_team(&f);
            println!("The pm triage routine is paused; turn it on with `ttyl routines on <id>`.");
        }
        Cmd::Team {
            cmd: Some(TeamCmd::Issues { workspace, source }),
        } => {
            let f: FactoryView = client
                .request(
                    Method::PATCH,
                    &format!("/v1/workspaces/{workspace}/team"),
                    Some(&serde_json::json!({ "issues": source })),
                )
                .await?;
            print_team(&f);
        }
        Cmd::Team {
            cmd: Some(TeamCmd::Off { workspace }),
        } => {
            client
                .raw(
                    Method::DELETE,
                    &format!("/v1/workspaces/{workspace}/team"),
                    None::<&()>,
                )
                .await?;
            println!("The team is out of workspace {workspace}; its mates stay open until you close them.");
        }
        Cmd::Team {
            cmd: Some(TeamCmd::Runs),
        } => {
            let runs: Vec<RunView> = client.get("/v1/runs?team=true").await?;
            for r in runs {
                println!("run {}", r.id);
                for h in &r.steps {
                    println!("  {} -> {}: {}", h.from_label, h.to_label, h.task);
                }
                for m in &r.merges {
                    println!("  {}", merge_line(m));
                }
            }
        }
        Cmd::Team {
            cmd: Some(TeamCmd::Merges),
        } => {
            let merges: Vec<MergeView> = client.get("/v1/merges").await?;
            if merges.is_empty() {
                println!("Nothing waiting.");
            }
            for m in merges {
                println!("{}", merge_line(&m));
            }
        }
        Cmd::Team {
            cmd: Some(TeamCmd::Merge { id }),
        } => {
            let m: MergeView = client
                .post(
                    &format!("/v1/merges/{id}"),
                    &AnswerMerge {
                        action: MergeAction::Merge,
                        note: None,
                        scope: None,
                        method: None,
                    },
                )
                .await?;
            println!("{}", merge_line(&m));
        }
        Cmd::Team {
            cmd: Some(TeamCmd::Decline { id, note }),
        } => {
            let note = note.join(" ");
            let m: MergeView = client
                .post(
                    &format!("/v1/merges/{id}"),
                    &AnswerMerge {
                        action: MergeAction::Decline,
                        note: Some(note).filter(|n| !n.trim().is_empty()),
                        scope: None,
                        method: None,
                    },
                )
                .await?;
            println!("{}", merge_line(&m));
        }
        Cmd::Watch => {
            let mut events = client.stream().await?;
            while let Some(ev) = events.next().await {
                match ev? {
                    StreamEvent::Snapshot { mates, approvals } => {
                        for c in &mates {
                            println!("{}", line(c));
                        }
                        if !approvals.is_empty() {
                            println!("{} approval(s) pending", approvals.len());
                        }
                    }
                    StreamEvent::Mate { mate } => println!("{}", line(&mate)),
                    StreamEvent::Hello {
                        host,
                        protocol,
                        seq,
                        ..
                    } => println!("connected to {host} (protocol {protocol}, at event {seq})"),
                    StreamEvent::Remote { remote } => println!(
                        "phone access {}: {} device(s){}",
                        if remote.enabled { "on" } else { "off" },
                        remote.devices.len(),
                        remote.error.map(|e| format!(" ({e})")).unwrap_or_default()
                    ),
                    StreamEvent::Alert { alert } => {
                        println!("alert {:?}: {}: {}", alert.kind, alert.title, alert.body)
                    }
                    StreamEvent::Hosts { hosts } => println!(
                        "hosts: {}",
                        hosts
                            .iter()
                            .map(|h| format!(
                                "{} {}",
                                h.id,
                                if h.online { "online" } else { "offline" }
                            ))
                            .collect::<Vec<_>>()
                            .join(", ")
                    ),
                    StreamEvent::Appearance { appearance: a } => println!(
                        "appearance: {} {:?}, accent {}",
                        a.theme,
                        a.scheme,
                        a.accent.as_deref().unwrap_or("the theme's own")
                    ),
                    StreamEvent::Import { progress: p } => println!(
                        "import {} into {}: {:?} {}/{}, {} new, {} refreshed{}{}",
                        p.key,
                        p.workspace
                            .map_or("a new workspace".into(), |n| format!("workspace {n}")),
                        p.state,
                        p.done,
                        p.of,
                        p.added,
                        p.refreshed,
                        p.error.map(|e| format!(" ({e})")).unwrap_or_default(),
                        match p.team {
                            None => String::new(),
                            Some(TeamCall::Asking) => "; asking for a team".into(),
                            Some(TeamCall::Proposed { mates, map }) => {
                                let map = if map { " and a crew map" } else { "" };
                                format!("; proposed {mates} mate(s){map}")
                            }
                            Some(TeamCall::Failed { why }) => format!("; no team: {why}"),
                        }
                    ),
                    StreamEvent::Scan { scan } => println!(
                        "scan {}: {} candidates, still asking [{}]{}",
                        scan.id,
                        scan.candidates.len(),
                        scan.asking.join(", "),
                        scan.unlisted
                            .iter()
                            .map(|u| format!("; {} couldn't list ({:?})", u.agent, u.why))
                            .collect::<String>()
                    ),
                    StreamEvent::Call { call: c } => println!(
                        "call in workspace {}: {} marks, {} pointing, sharing [{}]{}",
                        c.workspace,
                        c.marks.len(),
                        c.pointers.len(),
                        c.feeds
                            .iter()
                            .map(|f| format!("{f:?}").to_lowercase())
                            .collect::<Vec<_>>()
                            .join(", "),
                        c.saved
                            .as_deref()
                            .map(|p| format!("; saved to {p}"))
                            .unwrap_or_default()
                    ),
                    StreamEvent::MateClosed { id } => println!("closed {id}"),
                    StreamEvent::Session { session: s } => println!(
                        "[{}] session {} {}: {}",
                        s.mate_id.as_deref().unwrap_or("-"),
                        s.id,
                        s.state.as_str(),
                        s.title
                    ),
                    StreamEvent::Message { message } => {
                        println!("[{}] {:?}: {}", message.mate_id, message.role, message.text)
                    }
                    StreamEvent::Route { route: r } => println!(
                        "route {} in workspace {}: {} {} {}{}",
                        r.id,
                        r.workspace,
                        r.state.as_str(),
                        r.rule.as_str(),
                        match &r.decision {
                            Some(ttyl_api::api::RouteDecision::Propose {
                                name,
                                mate_id: None,
                                ..
                            }) => format!("new mate {name}"),
                            d => d.as_ref().and_then(|d| d.mate_id()).unwrap_or("-").into(),
                        },
                        r.why.map(|w| format!(" ({w})")).unwrap_or_default()
                    ),
                    StreamEvent::Artifact { artifact: a } => println!(
                        "[{}] artifact {} v{}: {}",
                        a.mate_id, a.id, a.latest, a.title
                    ),
                    // A draft is text still being written: the version follows as `artifact`.
                    StreamEvent::Prototype { prototype: p } => println!(
                        "prototype {} ({}): {}",
                        p.id,
                        p.title,
                        p.runs.last().map_or("added", |r| r.state.as_str())
                    ),
                    StreamEvent::PrototypeRemoved { id, .. } => println!("prototype {id} removed"),
                    StreamEvent::ArtifactDraft { .. }
                    | StreamEvent::PrototypeDraft { .. }
                    | StreamEvent::StepInput { .. }
                    | StreamEvent::TurnChanges { .. } => {}
                    StreamEvent::ArtifactComment { comment: c } => println!(
                        "artifact {} v{} line {}: {}{}",
                        c.artifact_id,
                        c.version,
                        c.line,
                        c.body,
                        c.resolved_by
                            .map(|n| format!(" (resolved by v{n})"))
                            .unwrap_or_default()
                    ),
                    StreamEvent::Approval { approval } => println!(
                        "approval {}: {} {}",
                        approval.id, approval.tool_name, approval.input_preview
                    ),
                    StreamEvent::ApprovalResolved { id, behavior, .. } => {
                        println!("approval {id}: {behavior:?}")
                    }
                    StreamEvent::Passed { mate_id, .. } => println!("{mate_id} passed"),
                    StreamEvent::MessageDeleted { mate_id, id } => {
                        println!("{mate_id} dropped queued {id}")
                    }
                    StreamEvent::MessageRated {
                        mate_id,
                        id,
                        rating,
                    } => match rating {
                        Some(r) => println!("{mate_id} reply {id} rated {r:?}"),
                        None => println!("{mate_id} reply {id} unrated"),
                    },
                    StreamEvent::Routine { routine } => println!("{}", routine_line(&routine)),
                    StreamEvent::RoutineDeleted { id } => println!("routine {id} deleted"),
                    StreamEvent::Notify { mate_id, body, .. } => {
                        println!("[{mate_id}] notify: {body}")
                    }
                    StreamEvent::StudioOpen { mate_id, path, .. } => {
                        println!("[{mate_id}] opens {path} in Studio")
                    }
                    StreamEvent::ShowBox { mate_id, by } => {
                        println!("[{by}] shows {mate_id}'s box")
                    }
                    StreamEvent::AppAction { action } => println!("app: {action:?}"),
                    StreamEvent::Term { term } => println!(
                        "[{}] terminal {} {}{}",
                        term.mate_id,
                        term.id,
                        term.title,
                        term.exited
                            .map(|c| format!(" (exited {c})"))
                            .unwrap_or_default()
                    ),
                    StreamEvent::TermClosed { id, mate_id } => {
                        println!("[{mate_id}] terminal {id} closed")
                    }
                    StreamEvent::Integration { integration } => {
                        println!(
                            "{}: {}",
                            integration.profile,
                            integration_line(&integration)
                        )
                    }
                    StreamEvent::IntegrationRemoved { id } => println!("app {id} removed"),
                    StreamEvent::Handoff { handoff: h } => {
                        println!("{} -> {}: {}", h.from_label, h.to_label, h.task)
                    }
                    StreamEvent::Merge { merge } => println!("{}", merge_line(&merge)),
                    StreamEvent::RouterChat {
                        workspace,
                        message: m,
                    } => {
                        println!("router chat {workspace} [{:?}]: {}", m.kind, m.text)
                    }
                    StreamEvent::Talk { talk: t } => println!(
                        "{} {:?} {}: {}",
                        t.from_label,
                        t.kind,
                        t.to_label.as_deref().unwrap_or("memory"),
                        t.summary
                    ),
                    StreamEvent::Talking { talk: t } => println!(
                        "{} {:?} {}{}: {}",
                        t.from_label,
                        t.kind,
                        t.to_label,
                        if t.ended_at.is_some() { " (ended)" } else { "" },
                        t.summary
                    ),
                    StreamEvent::CrewFeed { feed: f } => println!(
                        "feed {}: {} urgent, {} digest, {} held",
                        f.mate_id,
                        f.urgent.len(),
                        f.digest.used,
                        f.held.total
                    ),
                    StreamEvent::CrewBounds { workspace } => {
                        println!("workspace {workspace}: crew bounds changed")
                    }
                    StreamEvent::WorkspaceRemoved { n } => println!("workspace {n} removed"),
                    StreamEvent::Workspace { workspace: w } => println!(
                        "workspace {}{}: {} mate(s)",
                        w.n,
                        w.name.map(|n| format!(" ({n})")).unwrap_or_default(),
                        w.mates.len()
                    ),
                    StreamEvent::Skills { skills } => println!(
                        "skills: {}",
                        skills
                            .iter()
                            .map(|s| s.name.as_str())
                            .collect::<Vec<_>>()
                            .join(", ")
                    ),
                    StreamEvent::Plugins { plugins } => println!(
                        "plugins: {}",
                        plugins
                            .iter()
                            .map(|p| p.name.as_str())
                            .collect::<Vec<_>>()
                            .join(", ")
                    ),
                    StreamEvent::Github { github } => println!(
                        "github: {}",
                        github
                            .login
                            .map(|l| format!("signed in as {l}"))
                            .unwrap_or_else(|| "signed out".into())
                    ),
                    StreamEvent::AgentCatalog { revision } => {
                        println!("agent catalog revision {revision}");
                    }
                    StreamEvent::Usage { usage } => println!("usage: {}", usage_line(&usage)),
                    StreamEvent::Turn {
                        mate_id, entries, ..
                    } => {
                        // Only finished steps; the streaming draft would flood the terminal.
                        for e in entries {
                            println!("[{mate_id}] {:?}: {}", e.kind, e.text);
                        }
                    }
                    StreamEvent::Subagent {
                        mate_id, subagent, ..
                    } => println!(
                        "[{mate_id}] subagent {} {:?}: {}",
                        subagent.id, subagent.status, subagent.description
                    ),
                }
            }
        }
    }
    Ok(())
}

async fn toggle(client: &Client, id: &str, enabled: bool) -> anyhow::Result<RoutineView> {
    client
        .request(
            Method::PATCH,
            &format!("/v1/routines/{id}"),
            Some(&PatchRoutine {
                enabled: Some(enabled),
                ..Default::default()
            }),
        )
        .await
}

async fn answer(client: &Client, id: &str, behavior: Behavior) -> anyhow::Result<()> {
    client
        .raw(
            Method::POST,
            &format!("/v1/approvals/{id}"),
            Some(&AnswerApproval { behavior }),
        )
        .await?;
    println!("Done.");
    Ok(())
}

/// `ttyl doctor`: the same checks as the app's setup window.
async fn doctor(client: &Client) {
    use ttyl_setup::{Env, State};
    let env = Env::current();
    for c in ttyl_setup::check_tools(&env) {
        let what = c.version.or(c.path).or(c.detail).unwrap_or_default();
        println!("{}  {:<8} {what}", mark(c.state), c.id);
        if let Some(fix) = c.install {
            println!("           fix: {fix}");
        }
    }
    print_service(&env, local_ttyld(&env).as_deref());
    let up = client
        .raw(Method::GET, "/v1/health", None::<&()>)
        .await
        .is_ok();
    println!(
        "{}  {:<8} {}",
        mark(if up { State::Ok } else { State::Missing }),
        "ttyld",
        if up {
            "answering"
        } else {
            "not answering on its socket"
        }
    );
    let auth = ttyl_setup::claude_auth(&env);
    let what = auth
        .method
        .map(|m| format!("signed in ({m})"))
        .or(auth.detail)
        .unwrap_or_default();
    println!("{}  {:<8} {what}", mark(auth.state), "sign-in");
    if auth.state == State::Missing && env.find("claude").is_some() {
        println!("           fix: {}", ttyl_setup::SIGN_IN_COMMAND);
    }
}

/// What opens a URL in the person's browser: `open` on macOS, `xdg-open`
/// in a Linux desktop session. Over SSH there is no browser to open, and
/// xdg-open would start a text one in this terminal, so the printed URL
/// is the way.
fn url_opener(os: &str, desktop: bool) -> Option<&'static str> {
    match os {
        "macos" => Some("open"),
        "linux" if desktop => Some("xdg-open"),
        _ => None,
    }
}

fn mark(s: ttyl_setup::State) -> &'static str {
    use ttyl_setup::State;
    match s {
        State::Ok => "ok  ",
        State::Missing => "miss",
        State::Problem => "warn",
        State::Unknown => "??  ",
    }
}

/// This ttyl's ttyld: `TTYLD_BIN`, the one beside ttyl, else the search
/// path.
fn local_ttyld(env: &ttyl_setup::Env) -> Option<PathBuf> {
    let beside = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|d| d.to_path_buf()));
    ttyl_setup::find_ttyld(env, beside.as_deref())
}

/// The `service` row of `ttyl doctor` and `ttyl service`.
fn print_service(env: &ttyl_setup::Env, ttyld: Option<&std::path::Path>) {
    let agent = ttyl_setup::check_agent(env, ttyld);
    let ok = match env.manager {
        ttyl_setup::Manager::Launchd => "starts at login",
        ttyl_setup::Manager::Systemd => "starts at boot",
    };
    println!(
        "{}  {:<8} {}",
        mark(agent.state),
        "service",
        agent.detail.as_deref().unwrap_or(ok)
    );
}

/// `ttyl service install|status`.
async fn service(client: &Client, cmd: ServiceCmd, own_socket: bool) -> anyhow::Result<()> {
    let env = ttyl_setup::Env::current();
    let ttyld = local_ttyld(&env);
    if let ServiceCmd::Install = cmd {
        anyhow::ensure!(
            !own_socket,
            "this ttyl talks to its own ttyld (TTYL_SOCKET), not the service"
        );
        let Some(bin) = ttyld.as_deref() else {
            anyhow::bail!("no ttyld beside ttyl or on PATH; set TTYLD_BIN to one");
        };
        // A ttyld started by hand holds the socket; the service takes over.
        let running = client
            .get::<serde_json::Value>("/v1/version")
            .await
            .ok()
            .and_then(|v| v["pid"].as_u64())
            .and_then(|p| u32::try_from(p).ok());
        let log = paths::data_dir().join("ttyld.log");
        ttyl_setup::install_agent(&env, bin, &log, running).map_err(anyhow::Error::msg)?;
        println!("Installed {}", env.manager.file(&env.home).display());
    }
    print_service(&env, ttyld.as_deref());
    Ok(())
}

/// One row of `ttyl setup --headless`, with its fix. Returns whether it's
/// done.
fn setup_row(c: &ttyl_setup::Check) -> bool {
    println!(
        "{}  {:<8} {}",
        mark(c.state),
        c.id,
        c.detail.as_deref().unwrap_or_default()
    );
    if let Some(fix) = &c.install {
        println!("           fix: {fix}");
    }
    c.state == ttyl_setup::State::Ok
}

/// `ttyl setup --headless` (docs/HOSTS.md, "Pairing a host"): the service,
/// what keeps it running with nobody at the machine, the agents' sign-in
/// and the tailnet listener. Safe to run again; prints a fix for each
/// step it can't do without the owner. Returns whether every step is done.
async fn setup_headless(client: &Client, own_socket: bool) -> anyhow::Result<bool> {
    use ttyl_setup::{headless, Check, Manager, State};
    anyhow::ensure!(
        !cfg!(windows),
        "headless hosts run on Linux or macOS for now"
    );
    anyhow::ensure!(
        !own_socket,
        "this ttyl talks to its own ttyld (TTYL_SOCKET), not the service"
    );
    let env = ttyl_setup::Env::current();
    let Some(bin) = local_ttyld(&env) else {
        anyhow::bail!("no ttyld beside ttyl or on PATH; set TTYLD_BIN to one");
    };
    if env.manager == Manager::Systemd {
        if let Some(c) = headless::no_user_bus(std::env::var_os("XDG_RUNTIME_DIR").as_deref()) {
            setup_row(&c);
            anyhow::bail!("systemctl --user can't run in this session");
        }
    }
    let mut done = true;

    // The service. A Mac nobody is logged in to has no session for the
    // launch agent yet: it is written now and loads at the next login.
    let log = paths::data_dir().join("ttyld.log");
    let waiting_for_login =
        env.manager == Manager::Launchd && headless::mac_gui_session(&env) == Some(false);
    if waiting_for_login {
        ttyl_setup::write_agent(&env, &bin, &log).map_err(anyhow::Error::msg)?;
    } else {
        let running = client
            .get::<serde_json::Value>("/v1/version")
            .await
            .ok()
            .and_then(|v| v["pid"].as_u64())
            .and_then(|p| u32::try_from(p).ok());
        ttyl_setup::install_agent(&env, &bin, &log, running).map_err(anyhow::Error::msg)?;
    }
    // systemd says `activating` for a moment after `enable --now`.
    // Lingering is left out here: it has its own row below.
    let mut service = ttyl_setup::check_agent_running(&env, Some(&bin));
    for _ in 0..10 {
        if waiting_for_login || service.state == State::Ok {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        service = ttyl_setup::check_agent_running(&env, Some(&bin));
    }
    if waiting_for_login {
        service.detail = Some("Installed; it starts when you log in to this Mac.".into());
    } else if service.state == State::Ok {
        service.detail = Some(format!(
            "{} runs {}",
            env.manager.file(&env.home).display(),
            bin.display()
        ));
    }
    done &= setup_row(&service);

    let me = std::env::var("USER").unwrap_or_default();
    for c in headless::host_checks(&env, &me) {
        done &= setup_row(&c);
    }
    done &= setup_row(&headless::agents_check(&ttyl_setup::check_coding_agents(
        &env,
    )));

    let tailnet = headless::tailnet_check(&ttyl_setup::check_tailscale(&env));
    done &= setup_row(&tailnet);
    if tailnet.state == State::Ok && waiting_for_login {
        // No ttyld to ask until someone logs in; the listener is a
        // setting it keeps, so this run can't turn it on yet.
        let mut c = Check::new("listener", State::Problem);
        c.detail = Some(
            "Off until ttyld runs: log in to this Mac, then run `ttyl setup --headless` again."
                .into(),
        );
        done &= setup_row(&c);
    } else if tailnet.state == State::Ok {
        let mut c = Check::new("listener", State::Ok);
        match enable_remote(client).await {
            Ok(r) if !r.listening.is_empty() => {
                c.detail = Some(format!("listening on {}", r.listening.join(", ")));
            }
            Ok(r) => {
                c.state = State::Problem;
                c.detail = Some(
                    r.error
                        .unwrap_or_else(|| "turned on, not listening yet".into()),
                );
            }
            Err(e) => {
                c.state = State::Problem;
                c.detail = Some(format!("couldn't turn it on: {e}"));
            }
        }
        done &= setup_row(&c);
    }

    println!();
    if done {
        println!("Ready. To add it to your hub, run `ttyl host pair` here.");
    } else {
        println!("Run the fixes above, then `ttyl setup --headless` again.");
    }
    Ok(done)
}

/// Turns on the tailnet listener (as Settings › Phone does) once ttyld
/// answers, and waits a moment for it to bind.
async fn enable_remote(client: &Client) -> anyhow::Result<ttyl_api::api::RemoteView> {
    use std::time::Duration;
    use ttyl_api::api::{PutRemote, RemoteView};
    let mut tries = 0;
    while client
        .raw(Method::GET, "/v1/health", None::<&()>)
        .await
        .is_err()
    {
        tries += 1;
        anyhow::ensure!(tries < 30, "ttyld isn't answering on its socket");
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    let mut view: RemoteView = client
        .request(
            Method::PUT,
            "/v1/remote",
            Some(&PutRemote { enabled: true }),
        )
        .await?;
    for _ in 0..20 {
        if !view.listening.is_empty() || view.error.is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
        view = client.get("/v1/remote").await?;
    }
    Ok(view)
}

/// `5h 72% · 7d 40%`, and when work can go again if a limit is hit.
fn usage_line(u: &ttyl_api::api::UsageView) -> String {
    let mut parts: Vec<String> = u
        .windows
        .iter()
        .map(|w| {
            let label = match w.kind.as_str() {
                "five_hour" => "5h".to_owned(),
                "seven_day" => "7d".to_owned(),
                k => k.replace('_', " "),
            };
            match w.used {
                Some(p) => format!("{label} {p:.0}%"),
                None => format!("{label} {:?}", w.status).to_lowercase(),
            }
        })
        .collect();
    if parts.is_empty() {
        parts.push("nothing reported yet".into());
    }
    if let Some(t) = u.limited_until {
        parts.push(format!("limited until {t}"));
    }
    parts.join(" · ")
}

/// Runs one of a mate's own tools through its worker's socket
/// (docs/MATE-CLI.md): exit 2 outside a mate, 1 when the tool refuses.
async fn shell_tool(tool: &str, args: serde_json::Value) {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let Some(path) = std::env::var_os("TTYL_TOOLS_SOCKET") else {
        eprintln!(
            "ttyl {}: only works inside a mate; to give a mate work, use ttyl send",
            tool.replace('_', "-")
        );
        std::process::exit(2);
    };
    let result: anyhow::Result<serde_json::Value> = async {
        let mut sock = ttyl_client::local::connect(path.as_ref())
            .await
            .map_err(|e| {
                anyhow::anyhow!(
                    "can't reach this mate's worker at {}: {e}",
                    path.to_string_lossy()
                )
            })?;
        let line = serde_json::json!({ "tool": tool, "args": args }).to_string() + "\n";
        sock.write_all(line.as_bytes()).await?;
        let mut answer = String::new();
        BufReader::new(sock).read_line(&mut answer).await?;
        Ok(serde_json::from_str(&answer)?)
    }
    .await;
    match result {
        Ok(v) if v["ok"] == true => println!("{}", v["text"].as_str().unwrap_or("")),
        Ok(v) => {
            eprintln!("{}", v["error"].as_str().unwrap_or("the worker refused"));
            std::process::exit(1);
        }
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{is_mate_shell_cmd, parse_mentions, url_opener, Cli, Cmd, ServiceCmd};
    use clap::Parser;
    use ttyl_api::api::AppAction;

    #[test]
    fn app_commands_name_the_keys_actions() {
        let action = |args: &[&str]| match Cli::try_parse_from([&["ttyl", "app"], args].concat()) {
            Ok(Cli {
                cmd: Cmd::App { cmd },
                ..
            }) => Some(cmd.action()),
            _ => None,
        };
        assert_eq!(action(&["toggle"]), Some(AppAction::Toggle));
        assert_eq!(action(&["talk", "start"]), Some(AppAction::TalkStart));
        assert_eq!(action(&["talk", "stop"]), Some(AppAction::TalkStop));
        assert_eq!(action(&["talk", "toggle"]), Some(AppAction::TalkToggle));
        assert_eq!(action(&["open-mic"]), Some(AppAction::OpenMic));
        assert_eq!(action(&["snapshot"]), Some(AppAction::Snapshot));
        assert_eq!(action(&["talk"]), None);
        assert_eq!(action(&["talk", "louder"]), None);
        assert!(!is_mate_shell_cmd(
            &Cli::parse_from(["ttyl", "app", "talk", "start"]).cmd
        ));
    }

    #[test]
    fn mentions() {
        assert_eq!(
            parse_mentions("@2 @research hi there"),
            (vec!["2".into(), "research".into()], "hi there".into())
        );
        assert_eq!(parse_mentions("hello @2"), (vec![], "hello @2".into()));
    }

    #[test]
    fn opens_the_browser_only_where_there_is_one() {
        assert_eq!(url_opener("macos", false), Some("open"));
        assert_eq!(url_opener("linux", true), Some("xdg-open"));
        assert_eq!(url_opener("linux", false), None);
        assert_eq!(url_opener("windows", true), None);
    }

    #[test]
    fn service_install_is_an_owner_command() {
        let cmd = Cli::parse_from(["ttyl", "service", "install"]).cmd;
        assert!(matches!(
            cmd,
            Cmd::Service {
                cmd: ServiceCmd::Install
            }
        ));
        assert!(!is_mate_shell_cmd(&cmd));
    }

    #[test]
    fn mate_shell_guard_allows_only_mate_tools() {
        assert!(is_mate_shell_cmd(
            &Cli::parse_from(["ttyl", "handoff", "eng", "fix bug"]).cmd
        ));
        assert!(is_mate_shell_cmd(
            &Cli::parse_from(["ttyl", "read-box", "eng"]).cmd
        ));
        assert!(is_mate_shell_cmd(
            &Cli::parse_from(["ttyl", "show-box"]).cmd
        ));
        assert!(!is_mate_shell_cmd(&Cli::parse_from(["ttyl", "ls"]).cmd));
        assert!(!is_mate_shell_cmd(
            &Cli::parse_from(["ttyl", "send", "hello"]).cmd
        ));
        assert!(!is_mate_shell_cmd(
            &Cli::parse_from(["ttyl", "approvals"]).cmd
        ));
        assert!(!is_mate_shell_cmd(
            &Cli::parse_from(["ttyl", "feed", "eng"]).cmd
        ));
    }

    #[test]
    fn feed_parses_mate_and_flags() {
        let cmd = Cli::parse_from(["ttyl", "feed", "eng", "--run", "r1", "--why", "--json"]).cmd;
        assert!(matches!(
            cmd,
            Cmd::Feed {
                ref mate,
                ref run,
                held: 100,
                why: true,
                json: true,
            } if mate == "eng" && run.as_deref() == Some("r1")
        ));
    }
}
