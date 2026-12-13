//! The router chat (#574, Crew 4.1): one quiet chat per workspace between
//! the owner and the router, the crew's foreman.
//!
//! The router has no mate, no worktree and no tools: each owner message is
//! one quick call (core/quick.rs) on the router's agent and model
//! (`meta.router`, Auto picks the fastest), so it can't edit code and never
//! wakes a sleeping mate. The prompt carries the crew map, the latest tasks
//! and the tail of the chat. The answer is one JSON object, `reply` for the
//! owner and `tasks`: asks for work that go into the map's first stage as
//! new runs, queued like any handoff (core/crew_queue.rs) with the router as
//! sender. A question about where something stands is answered from the
//! tasks and runs listed; one that needs the code read becomes a task.
//!
//! Only a workspace with Crew on has a router chat, so this ships dark.

use std::time::Duration;

use rusqlite::{params, Connection};
use serde_json::Value;
use ttyl_api::api::{RouterChat, RouterChatMessage, RouterChatTask};

use super::crew_queue::NEW;
use super::crew_tasks;
use super::factory::{self, Handing};
use super::quick::Ask;
use super::router::{model_of, object, text};
use super::*;

/// The sender a router task carries in the queue, the claim log and the
/// handoff record.
pub(super) const SENDER: &str = "router";
const SENDER_LABEL: &str = "Router";

/// Lines of the chat `GET` returns, and the prompt quotes.
const KEEP: usize = 50;
const QUOTED: usize = 10;
/// Tasks the prompt lists, newest first.
const LISTED: usize = 20;
/// Tasks one answer may queue.
const MAX_TASKS: usize = 3;
/// What one owner message, one reply and one listed task may be, in
/// characters.
const SAY_CHARS: usize = 4_000;
const TASK_CHARS: usize = 2_000;
const LIST_CHARS: usize = 160;
/// How long the router waits for its answer, unless
/// `TTYL_ROUTER_CHAT_DEADLINE_MS` says otherwise.
const DEADLINE: Duration = Duration::from_secs(45);

const SYSTEM: &str = "You are ttyl's router: the foreman of one workspace's crew. You talk with \
the owner. You have no tools, no folder and never edit code. Answer with one JSON object and \
nothing else: {\"reply\": \"<what you say to the owner>\", \"tasks\": [{\"task\": \"<a \
self-contained task>\"}]}.\n\
Rules:\n\
- When the owner asks for work, turn it into a task for the crew's first stage: write it so a \
mate who has seen none of this chat can do it, and say in the reply that you queued it.\n\
- When the owner asks where something stands, answer from the tasks and the chat below and name \
the task and its state. If they don't tell you, say you don't know.\n\
- A question that needs the code read is a task, not an answer.\n\
- Queue at most 3 tasks per answer; `tasks` is empty when nothing should be queued.\n\
- Keep the reply to a few lines.";

fn deadline() -> Duration {
    std::env::var("TTYL_ROUTER_CHAT_DEADLINE_MS")
        .ok()
        .and_then(|v| v.parse().ok())
        .map_or(DEADLINE, Duration::from_millis)
}

/// What the router answered: its reply and the tasks it wants queued.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Answer {
    pub reply: String,
    pub tasks: Vec<String>,
    /// Tasks it asked for beyond [`MAX_TASKS`].
    pub dropped: usize,
}

/// Reads the router's raw answer. Text that isn't a JSON object with a
/// reply or a task is taken whole as the reply, so a model that ignored the
/// format still answers the owner and queues nothing.
pub(super) fn parse(raw: &str) -> Answer {
    let Ok(obj) = object(raw) else {
        return Answer {
            reply: truncate(raw.trim(), SAY_CHARS),
            tasks: Vec::new(),
            dropped: 0,
        };
    };
    let mut tasks = Vec::new();
    let mut dropped = 0;
    if let Some(Value::Array(list)) = obj.get("tasks") {
        for t in list {
            let task = match t {
                Value::String(s) => s.trim().to_owned(),
                other => text(other.get("task")),
            };
            if task.is_empty() {
                continue;
            }
            if tasks.len() < MAX_TASKS {
                tasks.push(truncate(&task, TASK_CHARS));
            } else {
                dropped += 1;
            }
        }
    }
    let mut reply = text(obj.get("reply"));
    if reply.is_empty() && tasks.is_empty() {
        reply = truncate(raw.trim(), SAY_CHARS);
    }
    Answer {
        reply: truncate(&reply, SAY_CHARS),
        tasks,
        dropped,
    }
}

fn messages(db: &Connection, n: u32, limit: usize) -> rusqlite::Result<Vec<RouterChatMessage>> {
    let mut out: Vec<RouterChatMessage> = db
        .prepare(
            "SELECT id, role, text, tasks, created_at FROM router_chat WHERE workspace = ?1
             ORDER BY created_at DESC, rowid DESC LIMIT ?2",
        )?
        .query_map(params![n, limit as i64], |r| {
            let tasks: String = r.get(3)?;
            Ok(RouterChatMessage {
                id: r.get(0)?,
                role: r.get(1)?,
                text: r.get(2)?,
                tasks: serde_json::from_str(&tasks).unwrap_or_default(),
                created_at: r.get(4)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    out.reverse();
    Ok(out)
}

fn store(
    db: &Connection,
    n: u32,
    role: &str,
    body: &str,
    tasks: &[RouterChatTask],
    at: i64,
) -> rusqlite::Result<()> {
    db.execute(
        "INSERT INTO router_chat (id, workspace, role, text, tasks, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            new_id("rc"),
            n,
            role,
            body,
            serde_json::to_string(tasks).unwrap_or_else(|_| "[]".into()),
            at
        ],
    )?;
    Ok(())
}

/// The prompt: the map, the latest tasks, the chat so far and the message.
fn prompt(db: &Connection, data_dir: &Path, n: u32, say: &str) -> rusqlite::Result<String> {
    let loaded = factory::crew_map(db, data_dir, n);
    let mut out = format!("Workspace: {}\n\n", workspaces::title(db, n));
    out.push_str(&loaded.map.render("router"));
    if let Some(first) = loaded.map.stages.first() {
        out.push_str(&format!(
            "\n\nNew work enters `{}` (role {}).",
            first.name, first.role
        ));
    }
    out.push_str("\n\nLatest tasks, newest first (id, stage, state, run: task):\n");
    let tasks: Vec<String> = db
        .prepare(
            "SELECT id, stage, state, run, task FROM crew_tasks WHERE workspace = ?1
             ORDER BY created_at DESC, rowid DESC LIMIT ?2",
        )?
        .query_map(params![n, LISTED as i64], |r| {
            Ok(format!(
                "- {} {} {} {}: {}",
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                truncate(&factory::first_line(&r.get::<_, String>(4)?), LIST_CHARS)
            ))
        })?
        .collect::<rusqlite::Result<_>>()?;
    if tasks.is_empty() {
        out.push_str("- none yet\n");
    }
    for t in tasks {
        out.push_str(&t);
        out.push('\n');
    }
    let chat = messages(db, n, QUOTED + 1)?;
    // The owner's new line is already stored; it goes last, on its own.
    let earlier = &chat[..chat.len().saturating_sub(1)];
    if !earlier.is_empty() {
        out.push_str("\nThe chat so far:\n");
        for m in earlier {
            out.push_str(&format!(
                "{}: {}\n",
                if m.role == "owner" { "Owner" } else { "Router" },
                truncate(&m.text, 600)
            ));
        }
    }
    out.push_str(&format!("\nThe owner now says:\n{say}\n"));
    Ok(out)
}

impl Core {
    /// Workspace `n`'s router chat, the latest lines oldest first.
    pub fn router_chat(&self, n: u32) -> Result<RouterChat> {
        workspaces::check_n(n)?;
        let inner = self.lock();
        Ok(RouterChat {
            workspace: n,
            messages: messages(&inner.db, n, KEEP)?,
        })
    }

    /// The owner says `say` to workspace `n`'s router. It answers in the
    /// same call, and what it asked for is queued in the first stage.
    pub async fn router_say(&self, n: u32, say: &str) -> Result<RouterChat> {
        workspaces::check_n(n)?;
        let say = say.trim();
        if say.is_empty() {
            return Err(CoreError::BadRequest("say something to the router".into()));
        }
        let say = truncate(say, SAY_CHARS);
        let (prompt, profile) = {
            let inner = self.lock();
            if !factory::crew_on(&inner.db, n) {
                return Err(CoreError::Conflict(format!(
                    "workspace {n} has no crew: turn `crew` on to talk to its router"
                )));
            }
            store(&inner.db, n, "owner", &say, &[], now_ms())?;
            (
                prompt(&inner.db, &inner.data_dir, n, &say)?,
                crate::core::team::PROFILE.to_owned(),
            )
        };
        let pick = self.router_agent(None).await;
        let answer = self
            .quick_ask(
                &profile,
                n,
                Ask {
                    prompt,
                    system: SYSTEM.to_owned(),
                    model: Some(model_of(&pick)),
                    deadline: deadline(),
                    warm: true,
                },
            )
            .await;
        let (reply, wanted, dropped) = match answer {
            Ok(raw) => {
                let a = parse(&raw);
                (a.reply, a.tasks, a.dropped)
            }
            Err(e) if e.is_timeout() => (
                "I didn't answer in time. Nothing was queued; say it again.".to_owned(),
                Vec::new(),
                0,
            ),
            Err(e) => (
                format!("I couldn't answer: {e}. Nothing was queued."),
                Vec::new(),
                0,
            ),
        };
        let queued = {
            let mut inner = self.lock();
            let queued = self.queue_router_tasks(&mut inner, n, &wanted);
            let mut reply = if reply.is_empty() {
                queued_line(&queued)
            } else {
                reply
            };
            let asked = wanted.len() + dropped;
            if queued.len() < asked {
                reply.push_str(&format!("\n(Only queued {} of {asked}.)", queued.len()));
            }
            store(&inner.db, n, "router", &reply, &queued, now_ms())?;
            Self::audit(
                &inner,
                "router_chat",
                None,
                &serde_json::json!({
                    "workspace": n,
                    "agent": pick.agent,
                    "model": pick.model,
                    "tasks": queued.len(),
                })
                .to_string(),
            );
            queued
        };
        if !queued.is_empty() {
            self.drain_queues();
        }
        self.router_chat(n)
    }

    /// Each of `wanted` as a new run in the map's first stage, queued with
    /// the router as its sender. The mate that takes it works in a run of
    /// its own, as for a handoff.
    fn queue_router_tasks(
        &self,
        inner: &mut Inner,
        n: u32,
        wanted: &[String],
    ) -> Vec<RouterChatTask> {
        if !factory::crew_on(&inner.db, n) {
            return Vec::new();
        }
        let Some(first) = factory::crew_map(&inner.db, &inner.data_dir, n)
            .map
            .stages
            .first()
            .map(|s| (s.name.clone(), s.role.clone()))
        else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for task in wanted {
            let h = Handing {
                from: SENDER.into(),
                from_label: SENDER_LABEL.into(),
                workspace: n,
                run: new_id("r"),
                task: task.clone(),
                context: None,
                at: now_ms(),
            };
            let id = new_id("t");
            // The run, the task and its queue row land together or not at all.
            let _ = inner.db.execute_batch("SAVEPOINT router_task");
            let queued = sessions::note_run(&inner.db, &h.run, n, &h.task, h.at).and_then(|()| {
                crew_tasks::create(&inner.db, &id, &h, &first.0, &first.1, &[], "ready", None);
                inner
                    .db
                    .execute(
                        "INSERT INTO crew_queue (id, workspace, stage, role, run, from_id,
                                 from_label, task, context, priority, prefer_id, prefer_until,
                                 enqueued_at, handed_at, task_id)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9, NULL, ?10, ?10,
                                     ?10, ?11)",
                        params![
                            new_id("q"),
                            n,
                            first.0,
                            first.1,
                            h.run,
                            h.from,
                            h.from_label,
                            h.task,
                            NEW,
                            h.at,
                            id
                        ],
                    )
                    .map(|_| ())
            });
            if let Err(e) = queued {
                let _ = inner
                    .db
                    .execute_batch("ROLLBACK TO router_task; RELEASE router_task");
                tracing::warn!("router task for workspace {n}: {e}");
                continue;
            }
            let _ = inner.db.execute_batch("RELEASE router_task");
            crew_events::record(
                &inner.db,
                n,
                "handoff",
                None,
                Some(&h.run),
                &format!(
                    "router to stage {}, queued: {}",
                    first.0,
                    truncate(&h.task, 200)
                ),
            );
            out.push(RouterChatTask {
                id,
                run: h.run,
                stage: first.0.clone(),
                task: h.task,
            });
        }
        out
    }
}

/// What the router says when its answer had tasks and no words.
fn queued_line(queued: &[RouterChatTask]) -> String {
    match queued {
        [] => "Nothing to queue.".to_owned(),
        [t] => format!("Queued in {}: {}", t.stage, truncate(&t.task, 120)),
        many => format!("Queued {} tasks in {}.", many.len(), many[0].stage),
    }
}
