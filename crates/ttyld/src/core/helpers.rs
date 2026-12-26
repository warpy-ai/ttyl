//! Helpers (docs/DESIGN.md, "Helpers and side panels"): mates another mate
//! started to take part of its work. A helper is an ordinary mate with a
//! `parent`: its own session (Claude or another agent), the shared plugins,
//! its parent's profile, workspace, effort and permission mode. The owner
//! types to it directly from the side panel on the parent's box.
//!
//! - A mate starts one with the `start_helper` tool, the owner with
//!   `/helper` (`POST /v1/mates/:id/helpers`), and a background Agent call
//!   in the SDK worker becomes one too, so plugin skills that fan out
//!   (huddle's fanout and panel) get helpers the owner can steer.
//! - Its first message is the task, shown as from its parent. Each reply
//!   it makes also goes to the parent, as a message from the helper.
//! - Helpers take the lowest free number from 10 and don't count against
//!   the running cap (core/cap.rs). A mate has at
//!   most [`MAX_HELPERS`] open; a helper can't start one. Archiving a mate
//!   archives its helpers.
//! - A helper closes when its parent calls `close_helper`, when the owner
//!   closes it, or on its own once it has been finished
//!   ([`Work::finished`]) for [`CLOSE_FINISHED_AFTER_MS`], unless the owner
//!   wrote to it directly or its parent hasn't answered its report yet. Closing archives it, as for any mate.

use super::*;
use ttyl_api::api::{StartHelper, SubagentStatus};
use ttyl_api::MAX_HELPERS;

/// The longest task a helper is given.
pub const MAX_HELPER_TASK: usize = 8000;
/// The longest report passed to the parent.
const MAX_REPORT: usize = 8000;
/// How long a finished helper stays open, so its parent and the owner can
/// read its report and follow up, before ttyld closes it.
pub const CLOSE_FINISHED_AFTER_MS: i64 = 10 * 60_000;

/// What ttyld knows of a helper's work, to tell whether it is done.
pub(super) struct Work {
    status: Status,
    /// The latest of: its status changing, its last sign of life, its last
    /// turn ending, its parent answering one of its reports.
    pub quiet_since: i64,
    /// The `seq` of the last message it was given: by its parent, another
    /// mate or the owner.
    last_given: Option<i64>,
    /// The `seq` of its last reply. Each reply also reaches its parent.
    last_reply: Option<i64>,
    /// Messages to it not answered yet, held ones included.
    unanswered: usize,
    /// Its approvals the owner hasn't answered.
    approvals: usize,
    /// Its merge cards the owner hasn't answered.
    merges: usize,
    /// A turn of its own runs or is about to, or one of its subagents runs.
    in_turn: bool,
    /// The owner wrote to it directly, not through its parent.
    pub owner_wrote: bool,
    /// Its parent hasn't answered a report of its yet: closing it now
    /// would leave the parent nobody to follow up with.
    parent_reading: bool,
}

impl Work {
    pub(super) fn of(inner: &Inner, l: &Live) -> rusqlite::Result<Work> {
        let id = &l.rec.id;
        let (last_given, last_reply, unanswered, approvals, owner_wrote) = inner.db.query_row(
            "SELECT
               (SELECT MAX(seq) FROM messages WHERE mate_id = ?1 AND role = 'user'
                  AND kind IN ('chat', 'handoff', 'routine')),
               (SELECT MAX(seq) FROM messages WHERE mate_id = ?1 AND role = 'mate'
                  AND kind = 'chat' AND file_id IS NULL AND artifact_id IS NULL),
               (SELECT COUNT(*) FROM messages WHERE mate_id = ?1 AND role = 'user'
                  AND answered_at IS NULL),
               (SELECT COUNT(*) FROM approvals WHERE mate_id = ?1 AND resolved_at IS NULL),
               EXISTS (SELECT 1 FROM messages WHERE mate_id = ?1 AND role = 'user'
                  AND kind = 'chat')",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )?;
        let (parent_reading, parent_answered) = match &l.rec.parent {
            Some(p) => inner.db.query_row(
                "SELECT COUNT(*) > COUNT(answered_at), MAX(answered_at) FROM messages
                 WHERE mate_id = ?1 AND role = 'user' AND kind = 'handoff' AND from_label = ?2",
                params![p, l.label()],
                |r| Ok((r.get(0)?, r.get::<_, Option<i64>>(1)?)),
            )?,
            None => (false, None),
        };
        let turn_ended = l.turns.last().and_then(|t| t.ended_at).unwrap_or(0);
        Ok(Work {
            status: l.derived.status,
            quiet_since: l
                .status_since
                .max(l.last_activity_at)
                .max(turn_ended)
                .max(parent_answered.unwrap_or(0)),
            last_given,
            last_reply,
            unanswered,
            approvals,
            merges: Core::open_merges_of(inner, id),
            in_turn: sessions::mid_turn(inner, l)
                || l.busy.is_some()
                || l.subagents
                    .iter()
                    .any(|s| s.agent.status == SubagentStatus::Running),
            owner_wrote,
            parent_reading,
        })
    }

    /// Finished: it has reported to its parent since it was last given
    /// anything, and nothing waits on it or on the owner.
    fn finished(&self) -> bool {
        self.status == Status::Waiting
            && matches!((self.last_given, self.last_reply), (Some(g), Some(r)) if r > g)
            && self.nothing_open()
    }

    /// Nothing waits on it or on the owner, and no turn runs.
    pub(super) fn nothing_open(&self) -> bool {
        self.unanswered == 0 && self.stopped()
    }

    /// No turn runs and the owner has nothing of its to decide on.
    pub(super) fn stopped(&self) -> bool {
        self.approvals == 0 && self.merges == 0 && !self.in_turn
    }

    /// ttyld closes it on its own: finished and quiet for
    /// [`CLOSE_FINISHED_AFTER_MS`], its parent has answered its reports,
    /// and the owner never wrote to it.
    fn closes(&self, now: i64) -> bool {
        self.finished()
            && !self.owner_wrote
            && !self.parent_reading
            && now - self.quiet_since >= CLOSE_FINISHED_AFTER_MS
    }
}

/// What a helper, or a mate's second worker (core/second.rs), takes from
/// its parent.
pub(super) struct HelperSpec {
    pub parent: String,
    pub slot: u32,
    pub effort: Option<String>,
    pub permission_mode: PermissionMode,
    pub agent_type: Option<String>,
    /// A second worker, not a helper.
    pub second: bool,
}

/// The lowest helper number not in use, from 10.
pub(super) fn pick_helper_number(inner: &Inner) -> u32 {
    let in_use: HashSet<u32> = inner.live.values().map(|l| l.rec.number).collect();
    (10..).find(|n| !in_use.contains(n)).unwrap()
}

/// A Claude Code agent name: a plugin's (`plugin:agent`) or a plain one.
fn check_agent_type(t: &str) -> Result<String> {
    let t = t.trim();
    let ok = !t.is_empty()
        && t.len() <= 80
        && t.chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_.:".contains(c));
    if ok {
        Ok(t.to_owned())
    } else {
        Err(CoreError::BadRequest(format!("`{t}` isn't an agent name")))
    }
}

/// A helper's name from its task, when none was given: its first words.
fn name_from(task: &str) -> Option<String> {
    let words: Vec<String> = task
        .split_whitespace()
        .map(|w| {
            w.chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .collect::<String>()
                .to_ascii_lowercase()
        })
        .filter(|w| !w.is_empty())
        .take(2)
        .collect();
    let n: String = words.join("-").chars().take(16).collect();
    let n = n.trim_end_matches('-').to_owned();
    (!n.is_empty() && n.chars().next().is_some_and(|c| c.is_ascii_lowercase())).then_some(n)
}

impl Core {
    /// Starts a helper of `parent_id` and hands it the task.
    pub fn start_helper(&self, parent_id: &str, req: StartHelper) -> Result<MateView> {
        let task = req.task.trim();
        if task.is_empty() {
            return Err(CoreError::BadRequest(
                "say what the helper should do".into(),
            ));
        }
        if task.chars().count() > MAX_HELPER_TASK {
            return Err(CoreError::BadRequest(format!(
                "a helper's task is at most {MAX_HELPER_TASK} characters"
            )));
        }
        let agent_type = req
            .agent_type
            .as_deref()
            .map(check_agent_type)
            .transpose()?;
        let (spec, create) = {
            let inner = self.lock();
            let p = open_live(&inner, parent_id)?;
            if p.rec.parent.is_some() {
                return Err(CoreError::Conflict(
                    "a helper can't start helpers of its own".into(),
                ));
            }
            Self::mem_room(&inner, p)?;
            let live = inner
                .live
                .values()
                .filter(|l| {
                    !l.closing && l.rec.is_helper() && l.rec.parent.as_deref() == Some(parent_id)
                })
                .count();
            if live >= MAX_HELPERS {
                return Err(CoreError::Conflict(format!(
                    "{} has {live} helpers open; close one first",
                    p.label()
                )));
            }
            // A taken name gets a number on the end.
            let base = req
                .name
                .as_deref()
                .map(|n| n.trim().to_ascii_lowercase())
                .filter(|n| !n.is_empty())
                .or_else(|| name_from(task));
            let name = base.map(|b| {
                let taken = |n: &str| {
                    inner
                        .live
                        .values()
                        .any(|l| !l.closing && l.rec.name.as_deref() == Some(n))
                };
                if !taken(&b) {
                    return b;
                }
                let stem: String = b.chars().take(13).collect();
                (2..)
                    .map(|i| format!("{stem}-{i}"))
                    .find(|n| !taken(n))
                    .unwrap()
            });
            (
                HelperSpec {
                    parent: parent_id.into(),
                    slot: p.rec.slot,
                    effort: p.rec.effort.clone(),
                    permission_mode: p.rec.permission_mode,
                    agent_type,
                    second: false,
                },
                CreateMate {
                    profile: Some(p.rec.profile.clone()),
                    name,
                    // It works where its parent runs.
                    workspace: Some(sessions::runs_in(&inner.db, &p.rec)),
                    model: req.model.clone().or_else(|| p.rec.model.clone()),
                    host: None,
                },
            )
        };
        let view = self.create_with(create, Some(spec), None)?;
        let mut inner = self.lock();
        self.step_to_helper(&mut inner, parent_id, &view.id);
        let from = inner
            .live
            .get(parent_id)
            .map(Live::label)
            .unwrap_or_default();
        self.deliver_from(&mut inner, &view.id, &from, task)
            .map_err(CoreError::from)?;
        Self::audit(&inner, "helper_start", Some(parent_id), &view.id);
        let l = open_live(&inner, &view.id)?;
        Ok(Self::view(&inner, l))
    }

    /// A message to a mate shown as from another mate (`#3 research`),
    /// sent to its session when it is connected.
    pub(super) fn deliver_from(
        &self,
        inner: &mut Inner,
        to: &str,
        from_label: &str,
        text: &str,
    ) -> rusqlite::Result<MessageView> {
        let mut msg = insert_message(
            inner,
            to,
            Role::User,
            EventKind::Handoff,
            text,
            None,
            None,
            None,
        )?;
        inner.db.execute(
            "UPDATE messages SET from_label = ?2 WHERE id = ?1",
            params![msg.id, from_label],
        )?;
        msg.from = Some(from_label.into());
        let now = now_ms();
        if let Some(l) = inner.live.get_mut(to) {
            l.last_user_msg_at = Some(now);
            l.last_activity_at = now;
            l.nudged_at = None;
        }
        self.emit(StreamEvent::Message {
            message: msg.clone(),
        });
        let _ = self.flush(inner, to);
        self.refresh(inner, to, false);
        Ok(msg)
    }

    /// A helper replied: its parent hears it too.
    pub(super) fn report_to_parent(&self, inner: &mut Inner, helper: &str, text: &str) {
        let Some((parent, label)) = inner
            .live
            .get(helper)
            .filter(|l| l.rec.is_helper())
            .and_then(|l| l.rec.parent.clone().map(|p| (p, l.label())))
        else {
            return;
        };
        if inner.live.get(&parent).is_none_or(|l| l.closing) {
            return;
        }
        let body = format!(
            "Your helper {label} says:\n\n{}",
            truncate(text.trim(), MAX_REPORT)
        );
        if let Err(e) = self.deliver_from(inner, &parent, &label, &body) {
            tracing::warn!("couldn't pass {helper}'s reply to {parent}: {e}");
        }
    }

    /// A mate's open helpers and second workers, by id.
    pub(super) fn helpers_of(inner: &Inner, parent: &str) -> Vec<String> {
        inner
            .live
            .values()
            .filter(|l| !l.closing && l.rec.parent.as_deref() == Some(parent))
            .map(|l| l.rec.id.clone())
            .collect()
    }

    /// Finds a helper of `parent` by name, `#number` or id.
    fn find_helper(&self, parent: &str, who: &str) -> std::result::Result<String, String> {
        let inner = self.lock();
        let want = who
            .trim()
            .trim_start_matches(['@', '#'])
            .to_ascii_lowercase();
        let n = want.parse::<u32>().ok();
        let mut ids = Self::helpers_of(&inner, parent);
        ids.retain(|id| inner.live[id].rec.is_helper());
        ids.iter()
            .find(|id| {
                let l = &inner.live[*id];
                **id == want
                    || l.rec.name.as_deref() == Some(want.as_str())
                    || n == Some(l.rec.number)
            })
            .cloned()
            .ok_or_else(|| {
                let names: Vec<String> = ids.iter().map(|id| inner.live[id].label()).collect();
                format!(
                    "you have no helper `{want}`. Your helpers: {}",
                    if names.is_empty() {
                        "none".into()
                    } else {
                        names.join(", ")
                    }
                )
            })
    }

    /// The `start_helper` tool. Answers with the helper's label.
    pub(super) fn on_start_helper(
        &self,
        from: &str,
        req: StartHelper,
    ) -> std::result::Result<String, String> {
        let v = self.start_helper(from, req).map_err(|e| e.to_string())?;
        let label = match &v.name {
            Some(n) => format!("#{} {n}", v.number),
            None => format!("#{}", v.number),
        };
        Ok(format!(
            "Started helper {label}. It has the task and works on its own; each reply it makes \
             reaches you as a message from it. The owner can watch and steer it from your box. \
             Use message_helper to tell it more, close_helper when you no longer need it. Once \
             it has reported back with nothing pending, it closes on its own after {} minutes.",
            CLOSE_FINISHED_AFTER_MS / 60_000
        ))
    }

    /// The `message_helper` tool.
    pub(super) fn on_message_helper(
        &self,
        from: &str,
        helper: &str,
        text: &str,
    ) -> std::result::Result<String, String> {
        let text = text.trim();
        if text.is_empty() {
            return Err("the message is empty".into());
        }
        let id = self.find_helper(from, helper)?;
        let mut inner = self.lock();
        let label = inner.live.get(from).map(Live::label).unwrap_or_default();
        self.deliver_from(&mut inner, &id, &label, &truncate(text, MAX_HELPER_TASK))
            .map_err(|e| e.to_string())?;
        Ok("Sent.".into())
    }

    /// The `close_helper` tool.
    pub(super) fn on_close_helper(
        self: &Arc<Self>,
        from: &str,
        helper: &str,
    ) -> std::result::Result<String, String> {
        let id = self.find_helper(from, helper)?;
        self.archive(&id).map_err(|e| e.to_string())?;
        Ok("Closed.".into())
    }

    /// Closes, as `close_helper` does, every helper that [`Work::closes`]
    /// says is done, and every second worker that is. From the watchdog. Each
    /// is judged and leaves the roster under one lock, so a message or
    /// approval can't reach it in between and be lost.
    pub(super) fn close_finished_helpers(&self, now: i64) {
        let mut closed = Vec::new();
        {
            let mut inner = self.lock();
            let done: Vec<String> = inner
                .live
                .values()
                .filter(|l| !l.closing && l.rec.parent.is_some())
                .filter(|l| match l.rec.second {
                    true => Self::second_done(&inner, l, now),
                    false => Work::of(&inner, l).is_ok_and(|w| w.closes(now)),
                })
                .map(|l| l.rec.id.clone())
                .collect();
            for id in done {
                match self.begin_archive(&mut inner, &id) {
                    Ok(()) => {
                        Self::audit(&inner, "helper_close", Some(&id), "finished");
                        closed.push(id);
                    }
                    Err(e) => tracing::warn!("couldn't close finished helper {id}: {e}"),
                }
            }
        }
        for id in closed {
            if let Err(e) = self.finish_archive(&id) {
                tracing::warn!("couldn't wrap up closed helper {id}: {e}");
            }
        }
    }
}

#[cfg(test)]
mod unit {
    use super::*;

    #[test]
    fn names_come_from_the_task() {
        assert_eq!(
            name_from("Fix the flaky e2e tests").as_deref(),
            Some("fix-the")
        );
        assert_eq!(name_from("  123 go").as_deref(), None);
        assert!(check_agent_type("huddle:reviewer").is_ok());
        assert!(check_agent_type("rm -rf").is_err());
    }
}
