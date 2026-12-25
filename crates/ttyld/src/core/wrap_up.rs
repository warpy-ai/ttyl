//! The wrap-up (docs/PROJECTS-PHASE-3.md, "The data shape"): before a
//! mate's session stops being current (a clear, a resume, a switch back to
//! a handoff's or an artifact's session), before the mate falls asleep, and
//! on archive, it gets one turn to file what lasts in the right memory layer
//! and to say in one line what the session did. That line is the session's
//! `outcome`.
//!
//! A wrap-up in flight is [`WrapUp`] on the mate. While it waits, the mate's
//! other deliveries wait too; it ends when the mate answers its prompt, after
//! [`WRAP_UP_MS`], or when the mate's channel goes, and then [`After`] runs.

use super::*;

/// How long a wrap-up waits for the mate's answer.
pub(super) const WRAP_UP_MS: i64 = 45_000;
/// An outcome is cut to this many characters.
const OUTCOME_CHARS: usize = 120;

/// What happens once the session is wrapped up.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum After {
    /// To that session of the mate's, or to a new one.
    Switch(sessions::To),
    Sleep,
    Archive,
}

/// A wrap-up waiting for the mate's answer.
#[derive(Debug)]
pub(super) struct WrapUp {
    after: After,
    /// The session it wraps up.
    session: String,
    /// ttyld's prompt: the mate's answer to it ends the wrap-up.
    prompt: String,
    /// When it ends without an answer (Unix ms).
    until: i64,
}

impl WrapUp {
    /// Whether the mate falls asleep once it is over.
    pub(super) fn sleeps(&self) -> bool {
        self.after == After::Sleep
    }
}

impl Core {
    /// Wraps up the mate's current session, then runs `after`. The mate
    /// gets a turn when the session has a message since its last wrap-up
    /// and the mate is connected; a helper, a mate with nothing new, and
    /// one that is asleep or not connected get none (the last one gets the
    /// fallback outcome). With a turn, `after` runs once it ends; with none,
    /// before this returns. Asked again while one is in flight, an archive
    /// replaces a switch, and a newer switch an older one.
    pub(super) fn wrap_up(&self, id: &str, after: After) -> Result<()> {
        {
            let mut inner = self.lock();
            let l = inner
                .live
                .get_mut(id)
                .ok_or_else(|| CoreError::NotFound(format!("no open mate `{id}`")))?;
            if let Some(w) = &mut l.wrap_up {
                match (&w.after, &after) {
                    (After::Archive, _) | (_, After::Sleep) => {}
                    _ => w.after = after,
                }
                return Ok(());
            }
            match self.begin(&mut inner, id, &after) {
                Ok(true) => return Ok(()),
                Ok(false) => {}
                // `after` runs all the same, so the mate isn't left half done.
                Err(e) => tracing::warn!("couldn't wrap up {id}'s session: {e}"),
            }
        }
        self.run_after(id, after)
    }

    /// Starts the wrap-up's turn, or stores the fallback outcome when the
    /// session has something new and no turn is possible. Whether a turn
    /// started.
    fn begin(&self, inner: &mut Inner, id: &str, after: &After) -> Result<bool> {
        let l = inner.live.get(id).unwrap();
        if l.rec.parent.is_some() {
            return Ok(false);
        }
        let connected = l.channel.is_some() && !inner.is_mate_budget_paused(l);
        let Some(session) = current_session(&inner.db, id)? else {
            return Ok(false);
        };
        if !new_work(&inner.db, &session)? {
            return Ok(false);
        }
        if connected {
            match self.ask(inner, id, &session, after) {
                Ok(()) => return Ok(true),
                Err(e) => tracing::info!("{id} wraps up with no turn: {e}"),
            }
        }
        self.record_outcome(inner, id, &session, None)?;
        Ok(false)
    }

    /// Stores and sends the wrap-up prompt, and starts the wait for its
    /// answer. A running turn stops first, as a clear always did.
    fn ask(&self, inner: &mut Inner, id: &str, session: &str, after: &After) -> Result<()> {
        if sessions::mid_turn(inner, inner.live.get(id).unwrap()) {
            self.stop_turn(inner, id, "Stopped to wrap up", true)?;
        }
        let text = self.prompt(inner, id, session)?;
        let now = now_ms();
        let msg = insert_message(
            inner,
            id,
            Role::User,
            EventKind::System,
            &text,
            None,
            None,
            None,
        )?;
        inner.db.execute(
            "UPDATE messages SET kind = 'wrap_up', delivered_at = ?2 WHERE id = ?1",
            params![msg.id, now],
        )?;
        let withdrawn = untold_withdrawals(&inner.db, id)?;
        let l = inner.live.get_mut(id).unwrap();
        let sent = l.send(DaemonFrame::Event {
            attachments: Vec::new(),
            content: with_withdrawals(&withdrawn, text),
            meta: EventMeta {
                mate_id: id.into(),
                msg_id: msg.id.clone(),
                kind: EventKind::System,
                sender: "ttyld".into(),
                group: None,
                recipients: None,
                from: None,
                run: None,
                epoch: None,
            },
        });
        if !sent {
            // Its channel is going: no turn, and nothing to show.
            inner
                .db
                .execute("DELETE FROM messages WHERE id = ?1", [&msg.id])?;
            return Err(CoreError::Conflict("its channel is closed".into()));
        }
        mark_told(&inner.db, &withdrawn, now)?;
        let l = inner.live.get_mut(id).unwrap();
        l.wrap_up = Some(WrapUp {
            after: after.clone(),
            session: session.to_owned(),
            prompt: msg.id.clone(),
            until: now + WRAP_UP_MS,
        });
        let closing = l.closing;
        Self::audit(inner, "wrap_up", Some(id), session);
        if !closing {
            self.emit(StreamEvent::Message {
                message: MessageView {
                    wrap_up: true,
                    ..msg
                },
            });
        }
        self.refresh(inner, id, true);
        Ok(())
    }

    /// What the mate is asked: the session's title and the three memory
    /// folders it files into.
    fn prompt(&self, inner: &Inner, id: &str, session: &str) -> Result<String> {
        let rec = &inner.live.get(id).unwrap().rec;
        let (title, workspace): (String, u32) = inner.db.query_row(
            "SELECT title, workspace FROM sessions WHERE id = ?1",
            [session],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let folders = self.memory_of(inner, rec, workspace)?;
        let profile = self.cfg.profiles_dir.join(&rec.profile).join("memory");
        let mate = folders
            .mate
            .as_ref()
            .map(|m| format!("; about doing your role, {}/memory/", m.display()))
            .unwrap_or_default();
        let merge: String = folders
            .over_cap
            .iter()
            .map(|d| {
                format!(
                    "The index in {}/CLAUDE.md is over its 4 KB cap: merge related subjects \
                     there into fewer files. ",
                    d.display()
                )
            })
            .collect();
        Ok(format!(
            "Wrap up this session, “{title}”: it is ending for now. In this one turn, save \
             what will matter later in the memory layer it belongs to (about the person, {}/; \
             about this project, {}/memory/{mate}), one file per subject with its first line \
             as a summary, updating a file before adding another. {merge}Then reply with one \
             line of at most 100 characters saying what this session did and where it ended, \
             like “fixed the redirect loop, opened #57”. That line goes in your journal.",
            profile.display(),
            folders.project.display(),
        ))
    }

    /// The mate's memory folders for a session in `workspace`, with its
    /// `JOURNAL.md` rewritten from its sessions and both indexes rebuilt
    /// (core/memory.rs), the mate's with the "See also" lines its wrap-ups
    /// found (core/recall.rs).
    pub(super) fn memory_of(
        &self,
        inner: &Inner,
        rec: &Record,
        workspace: u32,
    ) -> Result<memory::Folders> {
        let (journal, see_also) = match rec.parent {
            Some(_) => Default::default(),
            None => (
                journal_of(&inner.db, &rec.id)?,
                recall::see_also(&inner.db, &self.cfg.memory_dir, &rec.id)?,
            ),
        };
        Ok(memory::prepare(
            &self.cfg.memory_dir,
            workspace,
            rec,
            &journal,
            &see_also,
        )?)
    }

    /// Whether the reply just stored answers the mate's wrap-up.
    pub(super) fn answers_wrap_up(inner: &Inner, id: &str) -> bool {
        inner
            .live
            .get(id)
            .and_then(|l| l.wrap_up.as_ref())
            .is_some_and(|w| answered(&inner.db, &w.prompt))
    }

    /// Ends the mate's wrap-up once its prompt is answered, its time is up
    /// or its channel is gone, and runs what comes after.
    pub(super) fn settle_wrap_up(&self, id: &str, now: i64) {
        self.end_wrap_up(id, now, false);
    }

    /// [`Core::settle_wrap_up`] for every mate, from the watchdog.
    pub(super) fn settle_wrap_ups(&self, now: i64) {
        let ids: Vec<String> = {
            let inner = self.lock();
            inner
                .live
                .values()
                .filter(|l| l.wrap_up.is_some())
                .map(|l| l.rec.id.clone())
                .collect()
        };
        for id in ids {
            self.settle_wrap_up(&id, now);
        }
    }

    /// Ends the mate's wrap-up when it is over, or at once with `force`:
    /// stores the outcome, closes the prompt, and runs `after`.
    pub(super) fn end_wrap_up(&self, id: &str, now: i64, force: bool) {
        let w = {
            let mut inner = self.lock();
            let Some(l) = inner.live.get(id) else {
                return;
            };
            let Some(w) = &l.wrap_up else {
                return;
            };
            let answered = answered(&inner.db, &w.prompt);
            let connected = l.channel.is_some();
            let timed_out = !force && !answered && connected && now >= w.until;
            if !(force || answered || !connected || timed_out) {
                return;
            }
            let w = inner.live.get_mut(id).unwrap().wrap_up.take().unwrap();
            if timed_out {
                // Its turn stops, so nothing is left waiting on it, such as
                // an approval for a memory write the owner never answered.
                if let Err(e) =
                    self.stop_turn(&mut inner, id, "Wrap-up stopped after 45 seconds", true)
                {
                    tracing::warn!("couldn't stop {id}'s wrap-up: {e}");
                }
            }
            let answer: Option<String> = inner
                .db
                .query_row(
                    "SELECT text FROM messages
                     WHERE session_id = ?1 AND role = 'mate' AND kind = 'wrap_up'
                       AND seq > (SELECT seq FROM messages WHERE id = ?2)
                     ORDER BY seq DESC LIMIT 1",
                    params![w.session, w.prompt],
                    |r| r.get(0),
                )
                .optional()
                .ok()
                .flatten();
            let _ = inner.db.execute(
                "UPDATE messages SET answered_at = COALESCE(answered_at, ?2) WHERE id = ?1",
                params![w.prompt, now_ms()],
            );
            if let Err(e) = self.record_outcome(&inner, id, &w.session, answer.as_deref()) {
                tracing::warn!("couldn't store {id}'s wrap-up: {e}");
            }
            self.refresh(&mut inner, id, true);
            w
        };
        if let Err(e) = self.run_after(id, w.after) {
            tracing::warn!("after {id}'s wrap-up: {e}");
        }
    }

    /// Stores the session's outcome, `answer`'s first line or else the
    /// mate's last reply since the last wrap-up, and moves `wrapped_at` up
    /// to the session's newest message. With neither, the outcome it had
    /// stays.
    pub(super) fn record_outcome(
        &self,
        inner: &Inner,
        id: &str,
        session: &str,
        answer: Option<&str>,
    ) -> Result<()> {
        let fallback = || -> rusqlite::Result<Option<String>> {
            inner
                .db
                .query_row(
                    "SELECT m.text FROM messages m JOIN sessions s ON s.id = m.session_id
                     WHERE m.session_id = ?1 AND m.role = 'mate' AND m.kind = 'chat'
                       AND m.artifact_id IS NULL AND m.file_id IS NULL
                       AND m.seq > COALESCE(s.wrapped_at, 0)
                     ORDER BY m.seq DESC LIMIT 1",
                    [session],
                    |r| r.get(0),
                )
                .optional()
        };
        let outcome = match answer.and_then(first_line) {
            Some(line) => Some(line),
            None => fallback()?.as_deref().and_then(first_line),
        };
        inner.db.execute(
            "UPDATE sessions SET outcome = COALESCE(?2, outcome),
                    wrapped_at = (SELECT MAX(seq) FROM messages WHERE session_id = ?1)
             WHERE id = ?1",
            params![session, outcome],
        )?;
        self.publish_session_id(inner, session)?;
        // The recall index takes in what the session filed, the journal
        // gets the line, and both indexes are rebuilt.
        if let Some(l) = inner.live.get(id) {
            let workspace: u32 = inner.db.query_row(
                "SELECT workspace FROM sessions WHERE id = ?1",
                [session],
                |r| r.get(0),
            )?;
            self.note_see_also(inner, &l.rec, session);
            if let Err(e) = self.memory_of(inner, &l.rec, workspace) {
                tracing::warn!("couldn't write {id}'s journal: {e}");
            }
        }
        Ok(())
    }

    /// The fallback outcome, with no turn, for a mate that falls asleep to
    /// make room for another session.
    pub(super) fn wrap_up_without_a_turn(&self, inner: &Inner, id: &str) {
        if !inner.live.contains_key(id) {
            return;
        }
        let stored = (|| -> Result<()> {
            if let Some(session) = current_session(&inner.db, id)? {
                self.wrap_up_session_if_new(inner, id, &session)?;
            }
            Ok(())
        })();
        if let Err(e) = stored {
            tracing::warn!("couldn't store {id}'s outcome: {e}");
        }
    }

    /// Records `session`'s outcome and refreshes the mate's memory from its
    /// transcript, if anything happened there since its last wrap-up.
    /// Helpers have no wrap-up or journal of their own, so they are skipped
    /// by both `wrap_up_without_a_turn` and `wrap_up_lane`.
    fn wrap_up_session_if_new(&self, inner: &Inner, id: &str, session: &str) -> Result<()> {
        if is_helper(inner, id) {
            return Ok(());
        }
        if new_work(&inner.db, session)? {
            self.record_outcome(inner, id, session, None)?;
        }
        Ok(())
    }

    /// Wraps up a lane's session once it parks on its own (#586): with no
    /// turn, the same fallback a mate's own session gets when it sleeps
    /// mid-turn, since a lane has no message routing yet (#585) to ask it
    /// anything. Memory stays the mate's, written once from whichever of
    /// its sessions last filed it; the outcome and transcript stay this
    /// session's alone. Several lanes finishing together each get their
    /// own call, so none of their outcomes is lost to the others'.
    pub(super) fn wrap_up_lane(&self, inner: &Inner, mate_id: &str, session: &str) {
        if let Err(e) = self.wrap_up_session_if_new(inner, mate_id, session) {
            tracing::warn!("couldn't wrap up {mate_id}'s lane {session}: {e}");
        }
    }

    fn run_after(&self, id: &str, after: After) -> Result<()> {
        match after {
            After::Switch(to) => {
                if let sessions::To::Session(s) = &to {
                    let inner = self.lock();
                    if Some(s) == current_session(&inner.db, id)?.as_ref() {
                        return Ok(());
                    }
                    // The owner undid the pickup or reassigned the session
                    // while the mate wrapped up (core/routes.rs): it stays,
                    // and its worker runs on. `swap` looks again once the
                    // worker has stopped.
                    if !sessions::holds(&inner.db, id, s)? {
                        return Ok(());
                    }
                }
                // An imported session's own transcript is looked at first,
                // outside the lock: an ACP agent is asked (core/backlog.rs).
                let quiet = match &to {
                    sessions::To::Session(s) => self.transcript_quiet(id, s),
                    sessions::To::New(_) => false,
                };
                self.restart_with(id, |inner, spec| self.swap(inner, id, &to, quiet, spec))?;
                // A session the owner reassigned moves once its mate has
                // left it (core/sessions.rs).
                self.reassign_due();
                Ok(())
            }
            After::Sleep => {
                self.sleep_now(id);
                Ok(())
            }
            After::Archive => {
                self.finish_close(id);
                Ok(())
            }
        }
    }
}

/// The mate's wrapped-up sessions for its journal, newest first.
fn journal_of(db: &Connection, id: &str) -> rusqlite::Result<memory::Journal> {
    let total: i64 = db.query_row(
        "SELECT COUNT(*) FROM sessions WHERE mate_id = ?1 AND wrapped_at IS NOT NULL",
        [id],
        |r| r.get(0),
    )?;
    let entries = db
        .prepare(
            "SELECT updated_at, title, state, outcome FROM sessions
             WHERE mate_id = ?1 AND wrapped_at IS NOT NULL
             ORDER BY updated_at DESC, id LIMIT ?2",
        )?
        .query_map(params![id, memory::JOURNAL_SESSIONS as i64], |r| {
            Ok(memory::Entry {
                at: r.get(0)?,
                title: r.get(1)?,
                state: r.get(2)?,
                outcome: r.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(memory::Journal {
        entries,
        total: total as usize,
    })
}

/// Whether `id` is a helper (which has no journal or wrap-up of its own).
fn is_helper(inner: &Inner, id: &str) -> bool {
    match inner.live.get(id) {
        Some(l) => l.rec.parent.is_some(),
        None => inner
            .db
            .query_row(
                "SELECT parent_id IS NOT NULL FROM mates WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .unwrap_or(false),
    }
}

/// The mate's current session.
pub(super) fn current_session(db: &Connection, id: &str) -> rusqlite::Result<Option<String>> {
    Ok(db
        .query_row("SELECT session_id FROM mates WHERE id = ?1", [id], |r| {
            r.get(0)
        })
        .optional()?
        .flatten())
}

/// Whether `msg` asked `mate` for a wrap-up that has ended.
pub(super) fn over(db: &Connection, mate: &str, msg: &str) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT EXISTS (SELECT 1 FROM messages WHERE id = ?1 AND mate_id = ?2
             AND role = 'user' AND kind = 'wrap_up' AND answered_at IS NOT NULL)",
        params![msg, mate],
        |r| r.get(0),
    )
}

/// Whether anything was said in the session since its last wrap-up: an
/// owner, routine or handoff message, or a reply. ttyld's own notes and the
/// wrap-ups don't count.
fn new_work(db: &Connection, session: &str) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT EXISTS (SELECT 1 FROM messages m JOIN sessions s ON s.id = m.session_id
                        WHERE m.session_id = ?1 AND m.seq > COALESCE(s.wrapped_at, 0)
                          AND m.role != 'system' AND m.kind NOT IN ('system', 'wrap_up'))",
        [session],
        |r| r.get(0),
    )
}

fn answered(db: &Connection, msg: &str) -> bool {
    db.query_row(
        "SELECT answered_at IS NOT NULL FROM messages WHERE id = ?1",
        [msg],
        |r| r.get(0),
    )
    .unwrap_or(false)
}

/// The first line that has text, trimmed and cut to [`OUTCOME_CHARS`].
pub(super) fn first_line(text: &str) -> Option<String> {
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .map(|l| truncate(l, OUTCOME_CHARS))
}
