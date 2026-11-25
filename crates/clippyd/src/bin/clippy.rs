//! `clippy`: drive clippyd from a terminal.

use std::path::PathBuf;

use clap::{Parser, Subcommand};
use clippy_api::api::{
    AnswerApproval, ApprovalView, ClippyView, ClosedClippy, CreateClippy, MessageView, PatchClippy,
    Role, SendMessage, SendResult, StreamEvent, Targets,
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
                }
            }
        }
    }
    Ok(())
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
