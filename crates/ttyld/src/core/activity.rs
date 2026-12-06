//! A mate's turn, live (docs/DESIGN.md, "Live turns"): the SDK worker
//! streams what the model writes and each tool it runs as `activity`
//! frames, and ttyld keeps the running turn plus the last [`KEPT`] finished
//! ones in memory, so a box that opens halfway through still shows the
//! steps, and a reply's "Worked for" line can unfold them. Nothing here is
//! written to disk: it is a view of the session, not the conversation.

use super::*;
use std::collections::HashSet;
use ttyl_api::api::{DraftAppend, PlanItem, StepUpdate, SubagentEntry, TurnDraft, TurnView};

/// Finished turns kept per mate.
const KEPT: usize = 8;
/// Steps kept per turn.
const MAX_ENTRIES: usize = 300;
/// Characters kept per step.
const MAX_TEXT: usize = 4000;
/// Longest step id kept: tool call ids are short.
pub(super) const MAX_ID: usize = 128;
/// Plan items kept per turn.
const MAX_PLAN: usize = 100;
/// Characters kept per plan item.
const MAX_PLAN_TEXT: usize = 500;

/// A worker's plan as clients get it: trimmed, capped, each text once (so a
/// client can key its rows by text), and each item stamped with when it
/// entered its state: kept from `last` while the state holds, else `now`.
fn clean_plan(plan: Vec<PlanItem>, last: &[PlanItem], now: i64) -> Vec<PlanItem> {
    let mut seen = HashSet::new();
    plan.into_iter()
        .map(|p| PlanItem {
            text: truncate(p.text.trim(), MAX_PLAN_TEXT),
            ..p
        })
        .filter(|p| !p.text.is_empty() && seen.insert(p.text.clone()))
        .take(MAX_PLAN)
        .map(|p| {
            let held = last.iter().find(|l| l.text == p.text && l.state == p.state);
            PlanItem {
                since: Some(held.and_then(|l| l.since).unwrap_or(now)),
                ..p
            }
        })
        .collect()
}

impl Core {
    /// Applies a worker's `activity` frame and publishes the change.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn on_activity(
        &self,
        inner: &mut Inner,
        mate_id: &str,
        turn: String,
        entries: Vec<SubagentEntry>,
        updates: Vec<StepUpdate>,
        draft: Option<Option<TurnDraft>>,
        plan: Option<Vec<PlanItem>>,
        done: bool,
    ) -> std::result::Result<(), String> {
        let turn = turn.trim().to_owned();
        if turn.is_empty() || turn.len() > 128 {
            return Err("turn id is missing or too long".into());
        }
        let now = now_ms();
        let l = inner.live.get_mut(mate_id).unwrap();
        // A frame for a turn we don't know starts it; any turn still open
        // before it ended without saying so.
        if l.turns.last().map(|a| a.turn.as_str()) != Some(turn.as_str()) {
            if done {
                return Ok(());
            }
            self.end_turn(l, mate_id, now);
            l.turns.push(TurnView {
                turn: turn.clone(),
                started_at: now,
                entries: Vec::new(),
                draft: None,
                plan: Vec::new(),
                ended_at: None,
            });
            let over = l.turns.len().saturating_sub(KEPT + 1);
            l.turns.drain(..over);
        }
        let a = l.turns.last_mut().unwrap();
        if a.ended_at.is_some() {
            return Ok(());
        }
        let entries: Vec<SubagentEntry> = entries
            .into_iter()
            .take(MAX_ENTRIES)
            .map(|e| SubagentEntry {
                text: truncate(e.text.trim(), MAX_TEXT),
                id: e.id.filter(|id| !id.is_empty() && id.len() <= MAX_ID),
                ..e
            })
            .filter(|e| !e.text.is_empty())
            .collect();
        let added = entries.len();
        a.entries.extend(entries);
        let over = a.entries.len().saturating_sub(MAX_ENTRIES);
        a.entries.drain(..over);
        // An update names a step by id; one for a step we no longer keep,
        // or never had, is dropped rather than passed on.
        let updates: Vec<StepUpdate> = updates
            .into_iter()
            .take(MAX_ENTRIES)
            .filter(|u| {
                let Some(step) = a
                    .entries
                    .iter_mut()
                    .rev()
                    .find(|e| e.id.as_deref() == Some(u.id.as_str()))
                else {
                    return false;
                };
                step.status = u.status.or(step.status);
                step.exit_code = u.exit_code.or(step.exit_code);
                step.ended_at = u.ended_at.or(step.ended_at);
                true
            })
            .collect();
        // The new steps go out as they stand now, so a step that started and
        // finished within this frame doesn't reach clients still running.
        let entries = a.entries[a.entries.len().saturating_sub(added)..].to_vec();
        // While the draft only grows, clients get the words added, so the
        // journal and the wire carry each word once. The whole draft goes
        // again each time it doubles: a client that missed an append (or
        // predates them) catches up, and the journal holds at most about
        // three times the draft.
        let (mut whole, mut draft_append) = (None, None);
        if let Some(d) = draft {
            match d.filter(|d| !d.text.trim().is_empty()) {
                None => {
                    a.draft = None;
                    whole = Some(None);
                }
                Some(d) => {
                    let rev = a.draft.as_ref().map_or(1, |p| p.rev.wrapping_add(1));
                    let grown = a
                        .draft
                        .as_ref()
                        .filter(|p| p.kind == d.kind && d.text.len() < 2 * l.draft_whole)
                        .and_then(|p| d.text.strip_prefix(p.text.as_str()));
                    match grown {
                        Some(text) => {
                            draft_append = Some(DraftAppend {
                                rev,
                                text: text.to_owned(),
                            })
                        }
                        None => l.draft_whole = d.text.len(),
                    }
                    let next = TurnDraft { rev, ..d };
                    if draft_append.is_none() {
                        whole = Some(Some(next.clone()));
                    }
                    a.draft = Some(next);
                }
            }
        }
        let plan = plan
            .map(|p| clean_plan(p, &a.plan, now))
            .filter(|p| *p != a.plan);
        if let Some(p) = &plan {
            a.plan = p.clone();
        }
        if done {
            a.draft = None;
            a.ended_at = Some(now);
        }
        let (draft, draft_append) = if done {
            (Some(None), None)
        } else {
            (whole, draft_append)
        };
        self.emit(StreamEvent::Turn {
            mate_id: mate_id.into(),
            turn: a.turn.clone(),
            started_at: a.started_at,
            entries,
            updates,
            draft,
            draft_append,
            plan,
            ended_at: a.ended_at,
        });
        l.turn_ended |= done;
        Ok(())
    }

    /// Ends the mate's open turn, if any: its worker went away or moved on.
    pub(super) fn end_turn(&self, l: &mut Live, mate_id: &str, now: i64) {
        let Some(a) = l.turns.last_mut() else {
            return;
        };
        if a.ended_at.is_some() {
            return;
        }
        a.ended_at = Some(now);
        a.draft = None;
        self.emit(StreamEvent::Turn {
            mate_id: mate_id.into(),
            turn: a.turn.clone(),
            started_at: a.started_at,
            entries: Vec::new(),
            updates: Vec::new(),
            draft: Some(None),
            draft_append: None,
            plan: None,
            ended_at: Some(now),
        });
        l.turn_ended = true;
    }

    /// The mate's recent turns, oldest first; the last may still be running.
    pub fn turns(&self, mate_id: &str) -> Result<Vec<TurnView>> {
        let inner = self.lock();
        Ok(open_live(&inner, mate_id)?.turns.clone())
    }
}
