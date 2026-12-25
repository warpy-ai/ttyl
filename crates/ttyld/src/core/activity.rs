//! A mate's turn, live (docs/DESIGN.md, "Live turns"): the SDK worker
//! streams what the model writes and each tool it runs as `activity`
//! frames, and ttyld keeps the running turn plus the last [`KEPT`] finished
//! ones in memory, so a box that opens halfway through still shows the
//! steps, and a reply's "Worked for" line can unfold them. Nothing here is
//! written to disk: it is a view of the session, not the conversation.

use super::*;
use std::collections::HashSet;
use ttyl_api::api::{
    DraftAppend, EditPair, PlanItem, PlanState, StepEdit, StepUpdate, SubagentEntry,
    SubagentEntryKind, ToolKind, TurnDraft, TurnMarks, TurnView,
};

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
/// Characters kept of a command step's command line, from its start.
const MAX_INPUT: usize = 2000;
/// Characters kept of what a command step printed, from its end.
const MAX_OUTPUT: usize = 4000;
/// Characters of one old or new string of an edit step, and of all of a step's.
const MAX_EDIT_SIDE: usize = 6000;
const MAX_EDIT_TOTAL: usize = 16000;
/// Edits kept of one step.
const MAX_EDITS: usize = 8;

/// An edit step's change within the caps, whatever the worker sent.
pub(super) fn capped_edit(e: StepEdit) -> StepEdit {
    let mut cut = e.cut || e.edits.len() > MAX_EDITS;
    let mut room = MAX_EDIT_TOTAL;
    let mut edits = Vec::new();
    for p in e.edits.into_iter().take(MAX_EDITS) {
        if room == 0 {
            cut = true;
            break;
        }
        let old = truncate_chars(&p.old, MAX_EDIT_SIDE.min(room));
        room -= old.chars().count();
        let new = truncate_chars(&p.new, MAX_EDIT_SIDE.min(room));
        room -= new.chars().count();
        cut |= old.len() < p.old.len() || new.len() < p.new.len();
        edits.push(EditPair { old, new });
    }
    StepEdit {
        write: e.write,
        edits,
        cut,
    }
}

fn truncate_chars(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

/// A command line as clients get it: its first [`MAX_INPUT`] characters,
/// `…` after them when cut. None when blank.
pub(super) fn command_line(s: &str) -> Option<String> {
    let s = s.trim();
    if s.is_empty() {
        return None;
    }
    Some(match s.char_indices().nth(MAX_INPUT) {
        Some((i, _)) => format!("{}…", &s[..i]),
        None => s.to_owned(),
    })
}

/// What a command printed as clients get it: plain text (see [`plain`]),
/// its last [`MAX_OUTPUT`] characters, `…` before them when cut. None when
/// blank.
pub(super) fn printed(s: &str) -> Option<String> {
    let s = plain(s);
    let s = s.trim_end();
    if s.is_empty() {
        return None;
    }
    Some(match s.char_indices().nth_back(MAX_OUTPUT - 1) {
        Some((i, _)) if i > 0 => format!("…{}", &s[i..]),
        _ => s.to_owned(),
    })
}

/// Terminal output as text: colour and other escape sequences (CSI, OSC
/// and two-byte ones) and control characters go, except newlines and tabs.
/// A carriage return goes too, so progress lines run together rather than
/// overwrite each other.
fn plain(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\u{1b}' => match chars.next() {
                // CSI: parameters and intermediates, then one final byte.
                Some('[') => {
                    for c in chars.by_ref() {
                        if ('@'..='~').contains(&c) {
                            break;
                        }
                    }
                }
                // OSC: up to BEL or ESC \.
                Some(']') => {
                    while let Some(c) = chars.next() {
                        if c == '\u{7}' || (c == '\u{1b}' && chars.next_if_eq(&'\\').is_some()) {
                            break;
                        }
                    }
                }
                _ => {}
            },
            '\n' | '\t' => out.push(c),
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

/// A worker's plan as clients get it: trimmed, capped, each text once (so a
/// client can key its rows by text), and each item stamped with when it
/// entered its state: kept from `last` while the state holds, else `now`.
/// The helper on an item and its sub-steps are ttyld's, kept from `last`.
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
            let was = last.iter().find(|l| l.text == p.text);
            let held = was.filter(|l| l.state == p.state);
            PlanItem {
                since: Some(held.and_then(|l| l.since).unwrap_or(now)),
                mate: was.and_then(|l| l.mate.clone()),
                steps: was.map(|l| l.steps.clone()).unwrap_or_default(),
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
        queued_at: Option<i64>,
    ) -> std::result::Result<(), String> {
        let turn = turn.trim().to_owned();
        if turn.is_empty() || turn.len() > 128 {
            return Err("turn id is missing or too long".into());
        }
        let now = now_ms();
        let l = inner.live.get_mut(mate_id).unwrap();
        // A frame for a turn we don't know starts it; any turn still open
        // before it ended without saying so.
        let started = l.turns.last().map(|a| a.turn.as_str()) != Some(turn.as_str());
        if started {
            if done {
                return Ok(());
            }
            self.end_turn(l, mate_id, now);
            // The turn's id is the owner message it answers.
            let (sent_at, delivered_at) = inner
                .db
                .query_row(
                    "SELECT created_at, delivered_at FROM messages WHERE id = ?1 AND mate_id = ?2",
                    params![turn, mate_id],
                    |r| Ok((Some(r.get(0)?), r.get(1)?)),
                )
                .optional()
                .ok()
                .flatten()
                .unwrap_or_default();
            l.turns.push(TurnView {
                turn: turn.clone(),
                started_at: now,
                entries: Vec::new(),
                draft: None,
                plan: Vec::new(),
                ended_at: None,
                marks: TurnMarks {
                    sent_at,
                    delivered_at,
                    ..TurnMarks::default()
                },
            });
            let over = l.turns.len().saturating_sub(KEPT + 1);
            l.turns.drain(..over);
            self.snapshot_turn_start(l, mate_id, &turn);
        }
        let a = l.turns.last_mut().unwrap();
        if a.ended_at.is_some() {
            return Ok(());
        }
        let marked = if started {
            TurnMarks::default()
        } else {
            a.marks
        };
        let entries: Vec<SubagentEntry> = entries
            .into_iter()
            .take(MAX_ENTRIES)
            .map(|e| SubagentEntry {
                text: truncate(e.text.trim(), MAX_TEXT),
                id: e.id.filter(|id| !id.is_empty() && id.len() <= MAX_ID),
                input: e.input.as_deref().and_then(command_line),
                output: e.output.as_deref().and_then(printed),
                edit: e.edit.map(capped_edit),
                ..e
            })
            .filter(|e| !e.text.is_empty())
            .collect();
        // What the steps touched (#564): files edited, branches named.
        let mut touched: Vec<_> = entries
            .iter()
            .filter(|e| e.kind == SubagentEntryKind::Tool)
            .flat_map(|e| crew_touches::touches_of(&e.text, e.input.as_deref(), e.tool_kind))
            .collect();
        // What the claim's holder has done (core/crew_progress.rs): the same
        // steps, counted, so the Captain can read a live run's progress.
        // Claude Code sends a command's exit code only when it fails, so a
        // step it calls done exited 0; another agent calling a tool call
        // complete says nothing about the command (`crew_progress::verdict`).
        let done_means_zero = crate::agents::agent_of(l.rec.model.as_deref()).id == "claude";
        let mut progress = crew_progress::observe(&entries, &[], done_means_zero);
        let added = entries.len();
        a.entries.extend(entries);
        let over = a.entries.len().saturating_sub(MAX_ENTRIES);
        a.entries.drain(..over);
        // Commands the frame closed, for the checks among them.
        let mut ended: Vec<crew_progress::Ended> = Vec::new();
        // An update names a step by id; one for a step we no longer keep,
        // or never had, is dropped rather than passed on.
        let updates: Vec<StepUpdate> = updates
            .into_iter()
            .take(MAX_ENTRIES)
            .map(|u| StepUpdate {
                output: u.output.as_deref().and_then(printed),
                text: u
                    .text
                    .as_deref()
                    .map(|t| truncate(t.trim(), MAX_TEXT))
                    .filter(|t| !t.is_empty()),
                input: u.input.as_deref().and_then(command_line),
                edit: u.edit.map(capped_edit),
                ..u
            })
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
                step.output = u.output.clone().or(step.output.take());
                if let Some(t) = &u.text {
                    step.text = t.clone();
                }
                step.input = u.input.clone().or(step.input.take());
                step.edit = u.edit.clone().or(step.edit.take());
                if step.kind == SubagentEntryKind::Tool {
                    touched.extend(crew_touches::touches_of(
                        &step.text,
                        step.input.as_deref(),
                        step.tool_kind,
                    ));
                }
                // A command that just ended may have been a check: its
                // result is this update's, its line and output the step's.
                if step.tool_kind == Some(ToolKind::Run) {
                    ended.push((
                        step.input.clone(),
                        u.status,
                        u.exit_code,
                        step.output.clone(),
                    ));
                }
                true
            })
            .collect();
        crew_touches::record(&inner.db, mate_id, &touched);
        progress.checks = crew_progress::observe(&[], &ended, done_means_zero).checks;
        crew_progress::record(&inner.db, mate_id, &mut l.progress, &progress);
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
        let mut first_output = false;
        if a.marks.first_output_at.is_none() && (added > 0 || a.draft.is_some() || plan.is_some()) {
            a.marks.first_output_at = Some(now);
            first_output = true;
        }
        if done {
            a.draft = None;
            a.ended_at = Some(now);
        }
        let replanned = plan.is_some();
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
            marks: if a.marks != marked {
                a.marks
            } else {
                TurnMarks::default()
            },
            queued_at,
        });
        if done {
            // The tail of the turn is the claim's last word on itself: the
            // handoff and the checks before it are in here, and nothing
            // else would come to flush them (core/crew_progress.rs).
            crew_progress::flush(&inner.db, &mut l.progress);
            l.turn_ended = Some(super::artifacts::EndedTurn {
                id: turn.clone(),
                delivered_at: a.marks.delivered_at,
            });
            self.snapshot_turn_end(l, mate_id, &turn);
        }
        if done {
            self.settle_replied(inner, mate_id, &turn, now);
        }
        if first_output {
            // Content, not just activity: the same moment the turn's own
            // `first_output_at` mark takes.
            self.mark_step(inner, mate_id, super::stats::Step::FirstOutput);
        }
        if replanned {
            self.helper_plan_to_parent(inner, mate_id);
        }
        Ok(())
    }

    /// Hands the step a mate just started a helper for to that helper: the
    /// running item of its open turn, unless a helper has it already.
    pub(super) fn step_to_helper(&self, inner: &mut Inner, parent_id: &str, helper_id: &str) {
        let Some(a) = inner
            .live
            .get_mut(parent_id)
            .and_then(|l| l.turns.last_mut())
            .filter(|a| a.ended_at.is_none())
        else {
            return;
        };
        let Some(item) = a
            .plan
            .iter_mut()
            .find(|p| p.state == PlanState::Running && p.mate.is_none())
        else {
            return;
        };
        item.mate = Some(helper_id.into());
        self.emit_plan(parent_id, a);
    }

    /// A helper's plan, as the sub-steps of the step its parent handed it.
    fn helper_plan_to_parent(&self, inner: &mut Inner, helper_id: &str) {
        let Some(h) = inner.live.get(helper_id) else {
            return;
        };
        let Some(parent) = h.rec.parent.clone() else {
            return;
        };
        let steps: Vec<PlanItem> = h
            .turns
            .iter()
            .rev()
            .find(|t| !t.plan.is_empty())
            .map(|t| {
                t.plan
                    .iter()
                    .map(|p| PlanItem::new(p.text.clone(), p.state))
                    .collect()
            })
            .unwrap_or_default();
        let Some(p) = inner.live.get_mut(&parent) else {
            return;
        };
        let mine = |p: &PlanItem| p.mate.as_deref() == Some(helper_id);
        let Some(a) = p.turns.iter_mut().rev().find(|a| a.plan.iter().any(mine)) else {
            return;
        };
        let item = a.plan.iter_mut().find(|p| mine(p)).unwrap();
        if item.steps == steps {
            return;
        }
        item.steps = steps;
        self.emit_plan(&parent, a);
    }

    fn emit_plan(&self, mate_id: &str, a: &TurnView) {
        self.emit(StreamEvent::Turn {
            mate_id: mate_id.into(),
            turn: a.turn.clone(),
            started_at: a.started_at,
            entries: Vec::new(),
            updates: Vec::new(),
            draft: None,
            draft_append: None,
            plan: Some(a.plan.clone()),
            ended_at: a.ended_at,
            marks: TurnMarks::default(),
            queued_at: None,
        });
    }

    /// Marks the reply ttyld just stored on the turn it belongs to: the
    /// open turn, or, from a worker that replies once its turn ended
    /// (Codex, ACP), the turn for the message it answers.
    pub(super) fn turn_replied(
        &self,
        inner: &mut Inner,
        mate_id: &str,
        answered: Option<&str>,
        now: i64,
    ) {
        let Some(a) = inner.live.get_mut(mate_id).and_then(|l| {
            l.turns.iter_mut().rev().find(|a| {
                a.ended_at.is_none()
                    || (a.marks.replied_at.is_none() && answered == Some(a.turn.as_str()))
            })
        }) else {
            return;
        };
        a.marks.replied_at = Some(now);
        self.emit(StreamEvent::Turn {
            mate_id: mate_id.into(),
            turn: a.turn.clone(),
            started_at: a.started_at,
            entries: Vec::new(),
            updates: Vec::new(),
            draft: None,
            draft_append: None,
            plan: None,
            ended_at: a.ended_at,
            marks: a.marks,
            queued_at: None,
        });
    }

    /// A turn that ended with a reply is done with its message, whichever
    /// message the reply named. A mate back in an earlier session may send
    /// again the reply that the switch cut off, under that session's message:
    /// its worker counts the turn as answered and sends nothing more, so the
    /// turn's own message would stay open, and the mate would show as running
    /// and get no work.
    fn settle_replied(&self, inner: &mut Inner, mate_id: &str, turn: &str, now: i64) {
        let replied = inner.live.get(mate_id).is_some_and(|l| {
            l.turns
                .last()
                .is_some_and(|a| a.turn == turn && a.marks.replied_at.is_some())
        });
        if !replied {
            return;
        }
        // A wrap-up has an end of its own (core/wrap_up.rs).
        let settled = inner.db.execute(
            "UPDATE messages SET answered_at = ?3
             WHERE id = ?1 AND mate_id = ?2 AND role = 'user' AND kind != 'wrap_up'
               AND delivered_at IS NOT NULL AND answered_at IS NULL",
            params![turn, mate_id, now],
        );
        match settled {
            Ok(0) => {}
            Ok(_) => self.refresh(inner, mate_id, false),
            Err(e) => tracing::warn!("couldn't settle {mate_id}'s turn: {e}"),
        }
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
        let turn = a.turn.clone();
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
            marks: TurnMarks::default(),
            queued_at: None,
        });
        l.turn_ended = Some(super::artifacts::EndedTurn {
            id: turn.clone(),
            delivered_at: a.marks.delivered_at,
        });
        self.snapshot_turn_end(l, mate_id, &turn);
    }

    /// The mate's recent turns, oldest first; the last may still be running.
    pub fn turns(&self, mate_id: &str) -> Result<Vec<TurnView>> {
        let inner = self.lock();
        Ok(open_live(&inner, mate_id)?.turns.clone())
    }
}

#[cfg(test)]
mod plain_tests {
    use super::printed;

    #[test]
    fn output_loses_colour_and_control_characters() {
        let raw = "\u{1b}[1;32m✓\u{1b}[0m pass\r\n\u{1b}]8;;https://x\u{7}link\u{1b}]8;;\u{1b}\\\tdone\u{8}\n";
        assert_eq!(printed(raw).as_deref(), Some("✓ pass\nlink\tdone"));
        assert_eq!(printed("\u{1b}[2K\r").as_deref(), None);
    }
}
