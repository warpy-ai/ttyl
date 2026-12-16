//! Subagents (docs/DESIGN.md, "Helpers and side panels"): the subagents a
//! mate's turns start with Claude Code's Agent tool. The SDK worker reports
//! each one with `agent` frames; ttyld keeps the last [`MAX_SUBAGENTS`] per
//! mate in memory, with up to [`MAX_SUBAGENT_ENTRIES`] transcript lines each,
//! and publishes every change so the mate's box can show them.
//!
//! The owner can stop one, or leave it a note: the note goes to the mate as
//! a steered message, and the mate passes it on with SendMessage, because
//! Claude Code takes no messages into a subagent from outside.

use super::*;
use ttyl_api::api::{
    SubagentDetail, SubagentEntry, SubagentStatus, SubagentUpdate, SubagentView, Targets, Via,
};
use ttyl_api::{MAX_SUBAGENTS, MAX_SUBAGENT_ENTRIES};

/// Characters kept per text field.
const MAX_TEXT: usize = 4000;
const MAX_SHORT: usize = 300;
/// The longest note for a subagent.
pub const MAX_NOTE: usize = 4000;

fn clean(s: String, max: usize) -> String {
    truncate(s.trim(), max)
}

impl Core {
    /// Applies a worker's `agent` frame to the mate's list and publishes it.
    pub(super) fn on_subagent(
        &self,
        inner: &mut Inner,
        mate_id: &str,
        u: SubagentUpdate,
    ) -> std::result::Result<(), String> {
        let id = u.id.trim();
        if id.is_empty() || id.len() > 128 {
            return Err("agent id is missing or too long".into());
        }
        let l = inner.live.get_mut(mate_id).unwrap();
        let now = now_ms();
        let pos = match l.subagents.iter().position(|a| a.agent.id == id) {
            Some(p) => p,
            None => {
                l.subagents.push(SubagentDetail {
                    agent: SubagentView {
                        id: id.to_owned(),
                        status: SubagentStatus::Running,
                        description: "Subagent".into(),
                        agent_type: None,
                        name: None,
                        prompt: None,
                        background: false,
                        parent: None,
                        tokens: 0,
                        tool_uses: 0,
                        duration_ms: 0,
                        last_tool: None,
                        summary: None,
                        result: None,
                        started_at: u.started_at.unwrap_or(now),
                        ended_at: None,
                    },
                    entries: Vec::new(),
                });
                // Forget the oldest finished ones first.
                while l.subagents.len() > MAX_SUBAGENTS {
                    let i = l
                        .subagents
                        .iter()
                        .position(|a| a.agent.status != SubagentStatus::Running)
                        .unwrap_or(0);
                    l.subagents.remove(i);
                }
                l.subagents.len() - 1
            }
        };
        let d = &mut l.subagents[pos];
        let a = &mut d.agent;
        if let Some(s) = u.status {
            a.status = s;
        }
        if let Some(v) = u.description {
            a.description = clean(v, 200);
        }
        if let Some(v) = u.agent_type {
            a.agent_type = Some(clean(v, 80));
        }
        if let Some(v) = u.name {
            a.name = Some(clean(v, 80));
        }
        if let Some(v) = u.prompt {
            a.prompt = Some(clean(v, MAX_TEXT));
        }
        if let Some(v) = u.background {
            a.background = v;
        }
        if let Some(v) = u.parent {
            a.parent = Some(clean(v, 128));
        }
        if let Some(v) = u.tokens {
            a.tokens = v;
        }
        if let Some(v) = u.tool_uses {
            a.tool_uses = v;
        }
        if let Some(v) = u.duration_ms {
            a.duration_ms = v;
        }
        if let Some(v) = u.last_tool {
            a.last_tool = Some(clean(v, 80));
        }
        if let Some(v) = u.summary {
            a.summary = Some(clean(v, MAX_SHORT));
        }
        if let Some(v) = u.result {
            a.result = Some(clean(v, MAX_TEXT));
        }
        if let Some(v) = u.ended_at {
            a.ended_at = Some(v);
        }
        if a.status != SubagentStatus::Running && a.ended_at.is_none() {
            a.ended_at = Some(now);
        }
        let entries: Vec<SubagentEntry> = u
            .entries
            .into_iter()
            .take(MAX_SUBAGENT_ENTRIES)
            .map(|e| SubagentEntry {
                text: clean(e.text, MAX_TEXT),
                id: e
                    .id
                    .filter(|id| !id.is_empty() && id.len() <= super::activity::MAX_ID),
                input: e.input.as_deref().and_then(super::activity::command_line),
                output: e.output.as_deref().and_then(super::activity::printed),
                edit: e.edit.map(super::activity::capped_edit),
                ..e
            })
            .filter(|e| !e.text.is_empty())
            .collect();
        // What the subagent's steps touched counts for the mate (#564).
        let touched: Vec<_> = entries
            .iter()
            .filter(|e| e.kind == ttyl_api::api::SubagentEntryKind::Tool)
            .flat_map(|e| super::crew_touches::touches_of(&e.text, e.input.as_deref(), e.tool_kind))
            .collect();
        super::crew_touches::record(&inner.db, mate_id, &touched);
        d.entries.extend(entries.iter().cloned());
        let over = d.entries.len().saturating_sub(MAX_SUBAGENT_ENTRIES);
        d.entries.drain(..over);
        let subagent = d.agent.clone();
        self.emit(StreamEvent::Subagent {
            mate_id: mate_id.into(),
            subagent,
            entries,
        });
        Ok(())
    }

    /// The worker went away: its subagents went with it.
    pub(super) fn subagents_lost(&self, inner: &mut Inner, mate_id: &str) {
        let Some(l) = inner.live.get_mut(mate_id) else {
            return;
        };
        let now = now_ms();
        for d in l
            .subagents
            .iter_mut()
            .filter(|d| d.agent.status == SubagentStatus::Running)
        {
            d.agent.status = SubagentStatus::Stopped;
            d.agent.ended_at = Some(now);
            d.agent
                .result
                .get_or_insert_with(|| "Stopped when the mate's session restarted.".into());
            self.emit(StreamEvent::Subagent {
                mate_id: mate_id.into(),
                subagent: d.agent.clone(),
                entries: Vec::new(),
            });
        }
    }

    /// The mate's subagents, oldest first, with their transcripts.
    pub fn subagents(&self, mate_id: &str) -> Result<Vec<SubagentDetail>> {
        let inner = self.lock();
        Ok(open_live(&inner, mate_id)?.subagents.clone())
    }

    /// Asks the worker to stop one subagent.
    pub fn stop_subagent(&self, mate_id: &str, task_id: &str) -> Result<()> {
        let inner = self.lock();
        let l = open_live(&inner, mate_id)?;
        let a = l
            .subagents
            .iter()
            .find(|a| a.agent.id == task_id)
            .ok_or_else(|| CoreError::NotFound("subagent".into()))?;
        if a.agent.status != SubagentStatus::Running {
            return Err(CoreError::Conflict("it has already finished".into()));
        }
        l.send(DaemonFrame::StopSubagent {
            task_id: task_id.into(),
        });
        Self::audit(&inner, "stop_subagent", Some(mate_id), task_id);
        Ok(())
    }

    /// Leaves a running subagent a note: the mate gets it as a steered
    /// message and passes it on.
    pub fn note_subagent(&self, mate_id: &str, task_id: &str, text: &str) -> Result<SendResult> {
        let text = text.trim();
        if text.is_empty() {
            return Err(CoreError::BadRequest("the note is empty".into()));
        }
        if text.chars().count() > MAX_NOTE {
            return Err(CoreError::BadRequest(format!(
                "a note is at most {MAX_NOTE} characters"
            )));
        }
        let message = {
            let inner = self.lock();
            let l = open_live(&inner, mate_id)?;
            let a = l
                .subagents
                .iter()
                .find(|a| a.agent.id == task_id)
                .ok_or_else(|| CoreError::NotFound("subagent".into()))?;
            note_text(&a.agent, text)
        };
        self.send(SendMessage {
            targets: Targets {
                all: false,
                ids: vec![mate_id.into()],
                names: vec![],
            },
            text: message,
            new_name: None,
            new_workspace: None,
            new_model: None,
            attachments: vec![],
            steer: true,
            at_reset: false,
            // The note comes from the subagent panel in the mate's box.
            via: Some(Via::Box),
            route: None,
            backlog: None,
            idempotency_key: None,
            tone: None,
        })
    }
}

/// What the mate reads when the owner leaves one of its subagents a note.
pub(super) fn note_text(a: &SubagentView, note: &str) -> String {
    let to = a.name.as_deref().unwrap_or(&a.id);
    if a.status == SubagentStatus::Running {
        format!(
            "For your subagent \"{}\": please pass this on with SendMessage to \"{to}\" right away, as it is, then carry on.\n\n{note}",
            a.description
        )
    } else {
        format!(
            "About your subagent \"{}\", which has finished:\n\n{note}",
            a.description
        )
    }
}
