//! `clippy`: drive clippyd from a terminal.

use std::path::PathBuf;

use clap::{Parser, Subcommand};
use clippy_api::api::{
    AnswerApproval, AnswerMerge, ApprovalView, ClippyView, ClosedClippy, ConnectIntegration,
    ConnectStarted, CreateClippy, CreateProfile, CreateRoutine, FactoryView, IntegrationApp,
    IntegrationState, IntegrationView, MergeAction, MergeState, MergeView, MessageView,
    PatchClippy, PatchProfile, PatchRoutine, ProfileMode, ProfileView, Role, RoutineView, RunView,
    SendMessage, SendResult, SetupFactory, StreamEvent, Targets,
};
use clippy_api::channel::Behavior;
use clippy_client::Client;
use clippyd::paths;
use futures_util::StreamExt;
use hyper::Method;

#[derive(Debug, Parser)]
#[command(version, about = "Talk to your clippys from the terminal")]
struct Cli {
    #[arg(long, env = "CLIPPY_SOCKET")]
    socket: Option<PathBuf>,
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Debug, Subcommand)]
enum Cmd {
    /// List open clippys.
    Ls,
    /// Start a clippy.
    New {
        #[arg(long)]
        name: Option<String>,
        #[arg(long)]
        profile: Option<String>,
    },
    /// Send a message. Start it with @3, @research or @all to pick targets;
    /// with none, a new clippy starts.
    Send {
        #[arg(required = true, trailing_var_arg = true)]
        text: Vec<String>,
    },
    /// Show a clippy's conversation.
    Log { target: String },
    /// List pending approvals.
    Approvals,
    /// Allow a pending tool call.
    Allow { approval: String },
    /// Deny a pending tool call.
    Deny { approval: String },
    /// Rename a clippy.
    Rename { target: String, name: String },
    /// Close a clippy and end its session.
    Close { target: String },
    /// Restart a clippy whose session died.
    Restart { target: String },
    /// List clippys closed in the last 30 days.
    Closed,
    /// Reopen a closed clippy by id (see `clippy closed`).
    Reopen { id: String },
    /// Print live events.
    Watch,
    /// Profiles: list, or `new`/`rm`/`mode`.
    Profiles {
        #[command(subcommand)]
        cmd: Option<ProfileCmd>,
    },
    /// Move a clippy to another profile (its session restarts there).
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
    /// Check what Clippy needs: Claude Code, tmux, Bun, the background
    /// service and Claude Code's sign-in.
    Doctor,
    /// The coding team (pm, eng, review): status, or
    /// `setup`/`runs`/`merges`/`merge`/`decline`.
    Team {
        #[command(subcommand)]
        cmd: Option<TeamCmd>,
    },
}

#[derive(Debug, Subcommand)]
enum TeamCmd {
    /// Install the pm, eng and review profiles for a local git checkout.
    Setup { repo: PathBuf },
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
    match &f.repo {
        Some(r) => println!("Repository: {r}"),
        None => println!("Not set up yet: clippy team setup <path to a git checkout>"),
    }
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
    /// read from the CLIPPY_CLIENT_SECRET environment variable or stdin.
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
    format!("{:<8} {:<14} {:<15}{}", i.id, i.name, state, note)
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
    /// Run a profile's new clippys on your plan (`subscription`) or on a
    /// Console API key (`api-key`).
    Mode { name: String, mode: ModeArg },
}

#[derive(Debug, Clone, Copy, clap::ValueEnum)]
enum ModeArg {
    Subscription,
    ApiKey,
}

#[derive(Debug, Subcommand)]
enum RoutineCmd {
    /// `clippy routines add morning-brief "0 8 * * 1-5" "Summarise my inbox"`
    Add {
        /// The clippy it runs in (started if it isn't open).
        clippy: String,
        /// Cron in local time (`minute hour day month weekday`) or `@daily`.
        schedule: String,
        #[arg(required = true, trailing_var_arg = true)]
        prompt: Vec<String>,
        #[arg(long)]
        profile: Option<String>,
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

fn routine_line(r: &RoutineView) -> String {
    format!(
        "{}  {:<14} {:<16} {:<3} next {:<16} last {}  {}",
        r.id,
        r.clippy,
        r.schedule,
        if r.enabled { "on" } else { "off" },
        when(r.next_run_at),
        r.last_result.as_deref().unwrap_or("-"),
        r.prompt.chars().take(40).collect::<String>()
    )
}

fn line(c: &ClippyView) -> String {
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

async fn resolve(client: &Client, target: &str) -> anyhow::Result<ClippyView> {
    let all: Vec<ClippyView> = client.get("/v1/clippys").await?;
    let t = target.trim_start_matches(['#', '@']).to_ascii_lowercase();
    all.into_iter()
        .find(|c| c.number.to_string() == t || c.name.as_deref() == Some(&t) || c.id == t)
        .ok_or_else(|| anyhow::anyhow!("no open clippy matches `{target}`"))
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

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let cli = Cli::parse();
    let client = Client::new(cli.socket.unwrap_or_else(paths::socket_path));
    match cli.cmd {
        Cmd::Doctor => doctor(&client).await,
        Cmd::Ls => {
            let all: Vec<ClippyView> = client.get("/v1/clippys").await?;
            if all.is_empty() {
                println!("No clippys open.");
            }
            for c in &all {
                println!("{}", line(c));
            }
        }
        Cmd::New { name, profile } => {
            let c: ClippyView = client
                .post("/v1/clippys", &CreateClippy { profile, name })
                .await?;
            println!("{}", line(&c));
        }
        Cmd::Send { text } => {
            let (mentions, text) = parse_mentions(&text.join(" "));
            let mut targets = Targets::default();
            let mut new_name = None;
            let open: Vec<ClippyView> = client.get("/v1/clippys").await?;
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
                        targets,
                        text,
                        new_name,
                    },
                )
                .await?;
            println!("Sent to {} clippy(s).", r.deliveries.len());
        }
        Cmd::Log { target } => {
            let c = resolve(&client, &target).await?;
            let msgs: Vec<MessageView> = client
                .get(&format!("/v1/clippys/{}/messages", c.id))
                .await?;
            for m in msgs {
                let who = match m.role {
                    Role::User => "you",
                    Role::Clippy => c.name.as_deref().unwrap_or("clippy"),
                    Role::System => "clippyd",
                };
                match m.file {
                    Some(f) => println!("{who}: [file {} · {} bytes]", f.name, f.size),
                    None => println!("{who}: {}", m.text),
                }
            }
            let _: ClippyView = client
                .request(
                    Method::PATCH,
                    &format!("/v1/clippys/{}", c.id),
                    Some(&PatchClippy {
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
            let c: ClippyView = client
                .request(
                    Method::PATCH,
                    &format!("/v1/clippys/{}", c.id),
                    Some(&PatchClippy {
                        name: Some(name),
                        ..Default::default()
                    }),
                )
                .await?;
            println!("{}", line(&c));
        }
        Cmd::Close { target } => {
            let c = resolve(&client, &target).await?;
            client
                .raw(
                    Method::DELETE,
                    &format!("/v1/clippys/{}", c.id),
                    None::<&()>,
                )
                .await?;
            println!("Closing #{}.", c.number);
        }
        Cmd::Restart { target } => {
            let c = resolve(&client, &target).await?;
            let c: ClippyView = client
                .post(&format!("/v1/clippys/{}/restart", c.id), &())
                .await?;
            println!("{}", line(&c));
        }
        Cmd::Closed => {
            let all: Vec<ClosedClippy> = client.get("/v1/closed").await?;
            if all.is_empty() {
                println!("Nothing closed recently.");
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
            let c: ClippyView = client
                .post(&format!("/v1/clippys/{id}/reopen"), &())
                .await?;
            println!("{}", line(&c));
        }
        Cmd::Profiles { cmd: None } => {
            let all: Vec<ProfileView> = client.get("/v1/profiles").await?;
            for p in all {
                let mode = match (p.mode, p.key_set) {
                    (ProfileMode::Subscription, _) => "plan",
                    (ProfileMode::ApiKey, true) => "api key",
                    (ProfileMode::ApiKey, false) => "api key (missing)",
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
                    "{} now runs new clippys on a Console API key. Put ANTHROPIC_API_KEY=... in {file} \
                     and make it private: chmod 600 {file}",
                    p.name
                ),
                (ProfileMode::ApiKey, _) => {
                    println!("{} now runs new clippys on its Console API key.", p.name)
                }
                _ => println!("{} now runs new clippys on your plan.", p.name),
            }
        }
        Cmd::Move { target, profile } => {
            let c = resolve(&client, &target).await?;
            let c: ClippyView = client
                .request(
                    Method::PATCH,
                    &format!("/v1/clippys/{}", c.id),
                    Some(&PatchClippy {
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
                println!("No routines. Add one with `clippy routines add`.");
            }
            for r in all {
                println!("{}", routine_line(&r));
            }
        }
        Cmd::Routines { cmd: Some(cmd) } => {
            let r: Option<RoutineView> = match cmd {
                RoutineCmd::Add {
                    clippy,
                    schedule,
                    prompt,
                    profile,
                } => Some(
                    client
                        .post(
                            "/v1/routines",
                            &CreateRoutine {
                                clippy,
                                profile,
                                schedule,
                                prompt: prompt.join(" "),
                                enabled: None,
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
                     Save it with `clippy integrations app <id> --client-id ...`.",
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
                    },
                )
                .await?;
            println!(
                "Opening your browser to sign in. If it doesn't open, visit:\n{}",
                started.auth_url
            );
            if cfg!(target_os = "macos") {
                let _ = std::process::Command::new("open")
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
                                "{} is connected to {profile}. New clippys there can use it.",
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
            let secret = match std::env::var("CLIPPY_CLIENT_SECRET") {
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
            let f: FactoryView = client.get("/v1/factory").await?;
            print_team(&f);
        }
        Cmd::Team {
            cmd: Some(TeamCmd::Setup { repo }),
        } => {
            let repo = std::fs::canonicalize(&repo).unwrap_or(repo);
            let f: FactoryView = client
                .post(
                    "/v1/factory",
                    &SetupFactory {
                        repo: repo.display().to_string(),
                    },
                )
                .await?;
            print_team(&f);
            println!("The pm triage routine is paused; turn it on with `clippy routines on <id>`.");
        }
        Cmd::Team {
            cmd: Some(TeamCmd::Runs),
        } => {
            let runs: Vec<RunView> = client.get("/v1/runs").await?;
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
                    },
                )
                .await?;
            println!("{}", merge_line(&m));
        }
        Cmd::Watch => {
            let mut events = client.stream().await?;
            while let Some(ev) = events.next().await {
                match ev? {
                    StreamEvent::Snapshot { clippys, approvals } => {
                        for c in &clippys {
                            println!("{}", line(c));
                        }
                        if !approvals.is_empty() {
                            println!("{} approval(s) pending", approvals.len());
                        }
                    }
                    StreamEvent::Clippy { clippy } => println!("{}", line(&clippy)),
                    StreamEvent::ClippyClosed { id } => println!("closed {id}"),
                    StreamEvent::Message { message } => {
                        println!(
                            "[{}] {:?}: {}",
                            message.clippy_id, message.role, message.text
                        )
                    }
                    StreamEvent::Approval { approval } => println!(
                        "approval {}: {} {}",
                        approval.id, approval.tool_name, approval.input_preview
                    ),
                    StreamEvent::ApprovalResolved { id, behavior, .. } => {
                        println!("approval {id}: {behavior:?}")
                    }
                    StreamEvent::Passed { clippy_id, .. } => println!("{clippy_id} passed"),
                    StreamEvent::Routine { routine } => println!("{}", routine_line(&routine)),
                    StreamEvent::RoutineDeleted { id } => println!("routine {id} deleted"),
                    StreamEvent::Notify {
                        clippy_id, body, ..
                    } => println!("[{clippy_id}] notify: {body}"),
                    StreamEvent::Integration { integration } => {
                        println!(
                            "{}: {}",
                            integration.profile,
                            integration_line(&integration)
                        )
                    }
                    StreamEvent::Handoff { handoff: h } => {
                        println!("{} -> {}: {}", h.from_label, h.to_label, h.task)
                    }
                    StreamEvent::Merge { merge } => println!("{}", merge_line(&merge)),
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

/// `clippy doctor`: the same checks as the app's setup window.
async fn doctor(client: &Client) {
    use clippy_setup::{Env, State};
    let env = Env::current();
    let mark = |s: State| match s {
        State::Ok => "ok  ",
        State::Missing => "miss",
        State::Problem => "warn",
        State::Unknown => "??  ",
    };
    for c in clippy_setup::check_tools(&env) {
        let what = c.version.or(c.path).or(c.detail).unwrap_or_default();
        println!("{}  {:<8} {what}", mark(c.state), c.id);
        if let Some(fix) = c.install {
            println!("           fix: {fix}");
        }
    }
    let beside = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|d| d.to_path_buf()));
    let clippyd = clippy_setup::find_clippyd(&env, beside.as_deref());
    let agent = clippy_setup::check_agent(&env, clippyd.as_deref());
    println!(
        "{}  {:<8} {}",
        mark(agent.state),
        "service",
        agent.detail.unwrap_or_else(|| "starts at login".into())
    );
    let up = client
        .raw(Method::GET, "/v1/health", None::<&()>)
        .await
        .is_ok();
    println!(
        "{}  {:<8} {}",
        mark(if up { State::Ok } else { State::Missing }),
        "clippyd",
        if up {
            "answering"
        } else {
            "not answering on its socket"
        }
    );
    let auth = clippy_setup::claude_auth(&env);
    let what = auth
        .method
        .map(|m| format!("signed in ({m})"))
        .or(auth.detail)
        .unwrap_or_default();
    println!("{}  {:<8} {what}", mark(auth.state), "sign-in");
    if auth.state == State::Missing && env.find("claude").is_some() {
        println!("           fix: {}", clippy_setup::SIGN_IN_COMMAND);
    }
}

#[cfg(test)]
mod tests {
    use super::parse_mentions;

    #[test]
    fn mentions() {
        assert_eq!(
            parse_mentions("@2 @research hi there"),
            (vec!["2".into(), "research".into()], "hi there".into())
        );
        assert_eq!(parse_mentions("hello @2"), (vec![], "hello @2".into()));
    }
}
