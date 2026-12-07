//! Background commands that outlive their turn (warpy-ai/ttyl#455, item 3):
//! a build, a test run or a server the mate's agent left running when its
//! turn ended. The worker (channel/src/background.ts) says which with
//! `background` frames, and when each ends with `background_done`.
//!
//! While any runs the mate isn't idle: it neither sleeps (core/sleep.rs) nor
//! settles to make room (core/attention.rs), and the owner's stop reaches
//! the worker, which stops them. Any other stop of a turn (send now, a
//! wrap-up out of time) leaves them running. An ending is a system event,
//! which the worker's own turn takes up and answers.

use super::*;
use ttyl_api::channel::BackgroundCommand;

/// The most commands kept per mate.
const MAX_COMMANDS: usize = 32;
/// Characters kept of a command line.
const MAX_COMMAND: usize = 200;
/// Characters kept of an ending's text.
const MAX_TEXT: usize = 4000;

/// An id the agent gave or the worker made: short, letters, digits, `_-.:`.
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 100
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_-.:".contains(c))
}

/// A `background_done` event's id. The worker makes it in a namespace of
/// its own, so it can never take one of ttyld's message ids.
fn event_id(id: &str) -> bool {
    id.starts_with("bg_") && id.len() <= 64 && valid_id(id)
}

/// A command line on one line, for the box.
fn shown(command: &str) -> String {
    let line = command.split_whitespace().collect::<Vec<_>>().join(" ");
    truncate(&line.replace('`', "'"), 60)
}

/// The box's line for commands left running.
pub(super) fn waiting_line(running: &[BackgroundCommand]) -> String {
    let n = running.len();
    let what = if n == 1 {
        "1 background command".to_string()
    } else {
        format!("{n} background commands")
    };
    let names: Vec<String> = running
        .iter()
        .take(3)
        .map(|c| format!("`{}`", shown(&c.command)))
        .collect();
    let more = if n > 3 {
        format!(" and {} more", n - 3)
    } else {
        String::new()
    };
    format!("Waiting on {what}: {}{more}", names.join(", "))
}

impl Core {
    /// A worker's `background` frame: the commands left running, as a whole,
    /// and the endings its turns took up. New commands put a line in the box.
    pub(super) fn on_background(
        &self,
        inner: &mut Inner,
        mate_id: &str,
        running: Vec<BackgroundCommand>,
        answered: Vec<String>,
    ) -> Result<(), String> {
        let now = now_ms();
        for id in answered.iter().filter(|m| event_id(m)).take(MAX_COMMANDS) {
            inner
                .db
                .execute(
                    "UPDATE messages SET answered_at = ?3
                     WHERE id = ?1 AND mate_id = ?2 AND role = 'user' AND kind = 'system'
                       AND answered_at IS NULL",
                    params![id, mate_id, now],
                )
                .map_err(|e| e.to_string())?;
        }
        let running: Vec<BackgroundCommand> = running
            .into_iter()
            .filter(|c| valid_id(&c.id))
            .take(MAX_COMMANDS)
            .map(|c| BackgroundCommand {
                command: truncate(c.command.trim(), MAX_COMMAND),
                ..c
            })
            .collect();
        let l = inner.live.get_mut(mate_id).unwrap();
        let new = running.iter().any(|c| !l.background_shown.contains(&c.id));
        l.background_shown = running.iter().map(|c| c.id.clone()).collect();
        l.background = running;
        if new {
            let line = waiting_line(&l.background);
            // Shown in the box like a time stamp; never sent to the session.
            let msg = insert_message(
                inner,
                mate_id,
                Role::System,
                EventKind::Chat,
                &line,
                None,
                None,
                None,
            )
            .map_err(|e| e.to_string())?;
            self.emit(StreamEvent::Message { message: msg });
        }
        Ok(())
    }

    /// A worker's `background_done` frame: command `id` ended. Its first line
    /// goes in the box; the whole text is a system event under the worker's
    /// `msg_id`, delivered, since the worker holds it and runs its turn. The
    /// same frame again (after a reconnect) changes nothing.
    pub(super) fn on_background_done(
        &self,
        inner: &mut Inner,
        mate_id: &str,
        msg_id: String,
        id: String,
        text: String,
    ) -> Result<(), String> {
        if !event_id(&msg_id) {
            return Err(
                "msg_id must start with `bg_` and hold only letters, digits and `_-.:`".into(),
            );
        }
        let owner: Option<String> = inner
            .db
            .query_row(
                "SELECT mate_id FROM messages WHERE id = ?1",
                [&msg_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if owner.as_deref().is_some_and(|m| m != mate_id) {
            return Err(format!("`{msg_id}` is taken"));
        }
        inner
            .live
            .get_mut(mate_id)
            .unwrap()
            .background
            .retain(|c| c.id != id);
        if owner.is_some() {
            return Ok(());
        }
        let text = truncate(text.trim(), MAX_TEXT);
        let Some(first) = text.lines().next().filter(|l| !l.trim().is_empty()) else {
            return Err("text is empty".into());
        };
        let line = insert_message(
            inner,
            mate_id,
            Role::System,
            EventKind::Chat,
            &truncate(first.trim(), 300),
            None,
            None,
            None,
        )
        .map_err(|e| e.to_string())?;
        let event = insert_message(
            inner,
            mate_id,
            Role::User,
            EventKind::System,
            &text,
            None,
            None,
            None,
        )
        .map_err(|e| e.to_string())?;
        inner
            .db
            .execute(
                "UPDATE messages SET id = ?2, delivered_at = ?3 WHERE id = ?1",
                params![event.id, msg_id, now_ms()],
            )
            .map_err(|e| e.to_string())?;
        self.emit(StreamEvent::Message { message: line });
        Ok(())
    }
}
