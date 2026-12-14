//! The backlog (docs/PROJECTS-PHASE-5.md, 5.0): sessions an import brought
//! in from another agent, with no mate until one picks them up. Each is a
//! `backlog` session with no `mate_id` and its history as `messages` rows
//! whose `mate_id` is `''`, which no box, unread count or inbox reads, while
//! the replay and the recall row, which read by session, find them. Its
//! `imports` row keeps the agent's own id and the transcript it came from,
//! so a second import skips it or refreshes it. `native_ids` keeps every id
//! ttyl's own workers made, so an import never takes those for the owner's.
//! The owner can also put a message there themselves, with no import (#638,
//! "The owner's own" below).

use std::collections::VecDeque;

use super::*;
use ttyl_api::api::{SessionState, SessionView};

/// The most messages a history keeps.
pub const MAX_MESSAGES: usize = 200;
/// The most text one kept message holds, so a history an import holds at
/// once (the latest messages and the first owner message) stays within
/// 32 MB.
const MAX_SAID: usize = (32 << 20) / (MAX_MESSAGES + 1);

/// A conversation an import puts in a project's backlog: what the scan
/// found and what the import read of it.
#[derive(Debug, Clone)]
pub struct Entry {
    /// The project it goes into.
    pub workspace: u32,
    /// `claude`, `codex`, or the ACP agent's id.
    pub agent: String,
    /// The agent's own id for it.
    pub native_id: String,
    /// The older ids it carries: the sessions it resumed or forked. A
    /// backlog session made from one of them becomes this one.
    pub carries: Vec<String>,
    /// The folder it resumes in.
    pub folder: String,
    /// That folder no longer exists.
    pub gone: bool,
    pub title: String,
    /// The transcript's path, or `acp`.
    pub source: String,
    /// The transcript's `size:mtime_ns:dev:ino`, or the list's `updatedAt`.
    pub stamp: String,
    /// Its last turn outside ttyl (Unix ms).
    pub last_active: i64,
}

/// What an import read of a conversation's messages.
#[derive(Debug, Clone)]
pub struct History {
    /// Oldest first.
    pub messages: Vec<Said>,
    pub state: HistoryState,
}

/// One message of a history: the owner's, or the agent's reply.
#[derive(Debug, Clone)]
pub struct Said {
    pub owner: bool,
    pub text: String,
    /// Unix ms.
    pub at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HistoryState {
    /// Every message.
    Full,
    /// Over 200: the first owner message and the latest.
    Cut,
    /// The agent couldn't load it: no messages yet, and the next import
    /// tries again.
    Pending,
}

impl HistoryState {
    fn as_str(self) -> &'static str {
        match self {
            Self::Full => "full",
            Self::Cut => "cut",
            Self::Pending => "pending",
        }
    }
}

/// Builds a [`History`] a message at a time, oldest first: every message
/// up to [`MAX_MESSAGES`], else the first owner message and the latest
/// ones. A message longer than [`MAX_SAID`] bytes is cut.
#[derive(Debug, Default)]
pub struct Keep {
    /// The first owner message, and how many came before it.
    first: Option<(usize, Said)>,
    latest: VecDeque<Said>,
    seen: usize,
}

impl Keep {
    pub fn push(&mut self, mut said: Said) {
        if said.text.len() > MAX_SAID {
            let mut end = MAX_SAID - '…'.len_utf8();
            while !said.text.is_char_boundary(end) {
                end -= 1;
            }
            said.text.truncate(end);
            said.text.push('…');
        }
        if said.owner && self.first.is_none() {
            self.first = Some((self.seen, said.clone()));
        }
        self.latest.push_back(said);
        if self.latest.len() > MAX_MESSAGES {
            self.latest.pop_front();
        }
        self.seen += 1;
    }

    pub fn done(self) -> History {
        let Keep {
            first,
            mut latest,
            seen,
        } = self;
        if seen <= MAX_MESSAGES {
            return History {
                messages: latest.into(),
                state: HistoryState::Full,
            };
        }
        // The first owner message, unless the latest ones hold it.
        if let Some((_, said)) = first.filter(|(at, _)| *at + MAX_MESSAGES <= seen) {
            latest.pop_front();
            latest.push_front(said);
        }
        History {
            messages: latest.into(),
            state: HistoryState::Cut,
        }
    }
}

impl Extend<Said> for Keep {
    fn extend<I: IntoIterator<Item = Said>>(&mut self, said: I) {
        for s in said {
            self.push(s);
        }
    }
}

/// What [`put`] did with a conversation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Put {
    /// A new backlog session.
    New,
    /// Its transcript changed while it was in the backlog: its title,
    /// outcome and history were replaced.
    Refreshed,
    /// Nothing changed.
    Unchanged,
    /// A mate has it, so it is the mate's and was left alone.
    Taken,
}

/// Puts `entry` in its project's backlog with `history`, in one transaction
/// of its own, so a crash between two puts leaves whole sessions only.
///
/// A new (agent, native id) makes a `backlog` session with no mate, its
/// history (delivered and answered at their own times, and read) and its
/// `imports` row. A known one with the same stamp is unchanged, unless its
/// history was pending and this one isn't. A changed one still in the
/// backlog has its title, outcome and history replaced; a load that failed
/// again leaves it as it was, stamp included, so the next import tries
/// again. One a mate has is never touched. The outcome is the first line of
/// the last agent reply, as a wrap-up's fallback is.
pub fn put(db: &Connection, entry: &Entry, history: &History) -> rusqlite::Result<Put> {
    db.execute_batch("SAVEPOINT backlog_put")?;
    match put_rows(db, entry, history, now_ms()) {
        Ok(put) => db.execute_batch("RELEASE backlog_put").map(|()| put),
        Err(e) => {
            let _ = db.execute_batch("ROLLBACK TO backlog_put; RELEASE backlog_put");
            Err(e)
        }
    }
}

impl Core {
    /// [`put`], with the session it adds or refreshes on the stream, so the
    /// project's backlog list shows it at once (app/src/lib/backlog.ts).
    pub(super) fn put_backlog(&self, entry: &Entry, history: &History) -> Result<Put> {
        let inner = self.lock();
        let done = put(&inner.db, entry, history)?;
        if matches!(done, Put::New | Put::Refreshed) {
            let id: String = inner.db.query_row(
                "SELECT session_id FROM imports WHERE agent = ?1 AND native_id = ?2",
                params![entry.agent, entry.native_id],
                |r| r.get(0),
            )?;
            self.publish_session_id(&inner, &id)?;
        }
        Ok(done)
    }
}

/// Whether [`put`] would bring anything in for `native_id` of `agent` at
/// `stamp`, before its history is read: not once a mate has it, nor when
/// it is in at that stamp with its history.
pub fn wanted(
    db: &Connection,
    agent: &str,
    native_id: &str,
    stamp: &str,
) -> rusqlite::Result<bool> {
    Ok(match known(db, agent, &[native_id])? {
        None => true,
        Some(k) => !k.taken && (k.stamp != stamp || k.pending),
    })
}

/// A backlog session an import made, as the next import finds it.
struct Known {
    session: String,
    /// The stamp its transcript had.
    stamp: String,
    /// Its history is still to come.
    pending: bool,
    /// A mate has it.
    taken: bool,
}

/// The backlog session an import made of the first of `ids` it knows.
fn known(db: &Connection, agent: &str, ids: &[&str]) -> rusqlite::Result<Option<Known>> {
    let mut stmt = db.prepare_cached(
        "SELECT i.session_id, i.stamp, i.history, s.mate_id IS NOT NULL
         FROM imports i JOIN sessions s ON s.id = i.session_id
         WHERE i.agent = ?1 AND i.native_id = ?2",
    )?;
    for id in ids {
        let row = stmt
            .query_row(params![agent, id], |r| {
                Ok(Known {
                    session: r.get(0)?,
                    stamp: r.get(1)?,
                    pending: r.get::<_, String>(2)? == HistoryState::Pending.as_str(),
                    taken: r.get(3)?,
                })
            })
            .optional()?;
        if row.is_some() {
            return Ok(row);
        }
    }
    Ok(None)
}

fn put_rows(db: &Connection, entry: &Entry, history: &History, now: i64) -> rusqlite::Result<Put> {
    let ids: Vec<&str> = std::iter::once(entry.native_id.as_str())
        .chain(entry.carries.iter().map(String::as_str))
        .collect();
    let known = known(db, &entry.agent, &ids)?;
    let title = sessions::title_of(&entry.title).unwrap_or_else(|| sessions::UNTITLED.into());
    let outcome = history
        .messages
        .iter()
        .rev()
        .find(|m| !m.owner)
        .and_then(|m| wrap_up::first_line(&m.text));
    let (id, put) = match known {
        Some(k) if k.taken => return Ok(Put::Taken),
        Some(k)
            if history.state == HistoryState::Pending || k.stamp == entry.stamp && !k.pending =>
        {
            return Ok(Put::Unchanged)
        }
        // Known by an id this conversation carries, it takes this one's.
        Some(Known { session: id, .. }) => {
            db.execute("DELETE FROM messages WHERE session_id = ?1", [&id])?;
            db.execute(
                "UPDATE sessions SET title = ?2, outcome = ?3, cwd = ?4, updated_at = ?5,
                                     native_id = ?6
                 WHERE id = ?1",
                params![
                    id,
                    title,
                    outcome,
                    entry.folder,
                    entry.last_active,
                    entry.native_id
                ],
            )?;
            db.execute(
                "UPDATE imports SET source = ?2, stamp = ?3, history = ?4, folder = ?5, gone = ?6,
                                    last_active = ?7, native_id = ?8
                 WHERE session_id = ?1",
                params![
                    id,
                    entry.source,
                    entry.stamp,
                    history.state.as_str(),
                    entry.folder,
                    entry.gone,
                    entry.last_active,
                    entry.native_id
                ],
            )?;
            (id, Put::Refreshed)
        }
        None => {
            let id = new_id("se");
            let began = history.messages.first().map_or(entry.last_active, |m| m.at);
            db.execute(
                "INSERT INTO sessions (id, workspace, mate_id, title, state, agent, native_id, cwd,
                                       outcome, created_at, updated_at)
                 VALUES (?1, ?2, NULL, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    id,
                    entry.workspace,
                    title,
                    SessionState::Backlog.as_str(),
                    entry.agent,
                    entry.native_id,
                    entry.folder,
                    outcome,
                    began,
                    entry.last_active
                ],
            )?;
            db.execute(
                "INSERT INTO imports (session_id, agent, native_id, source, stamp, history, folder,
                                      gone, last_active, imported_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    id,
                    entry.agent,
                    entry.native_id,
                    entry.source,
                    entry.stamp,
                    history.state.as_str(),
                    entry.folder,
                    entry.gone,
                    entry.last_active,
                    now
                ],
            )?;
            (id, Put::New)
        }
    };
    // Numbered within the session: no box shows them, and a pickup
    // renumbers them after the mate's own (core/sessions.rs, `move_rows`).
    let mut said = db.prepare_cached(
        "INSERT INTO messages (id, seq, mate_id, role, kind, text, created_at, delivered_at,
                               answered_at, read, session_id)
         VALUES (?1, ?2, '', ?3, 'chat', ?4, ?5, ?6, ?6, 1, ?7)",
    )?;
    for (n, m) in history.messages.iter().enumerate() {
        let (role, done) = match m.owner {
            true => ("user", Some(m.at)),
            false => ("mate", None),
        };
        said.execute(params![new_id("m"), n + 1, role, m.text, m.at, done, id])?;
    }
    Ok(put)
}

// ---- the owner's own (#638) ---------------------------------------------
//
// The owner can put a message straight in a project's backlog, for whichever
// mate picks it up: a `backlog` session with no mate and no `imports` row,
// on agent [`OWNERS`], holding the message as the owner sent it, not yet
// delivered. Nothing ran on it, so a pickup has no conversation to resume
// and no folder to run in: the mate moves in and gets the message as it
// would one the router gave it.

/// The agent of a backlog session the owner wrote: no agent has run it, it
/// came from ttyl itself. A pickup puts the mate's agent there.
pub(super) const OWNERS: &str = "ttyl";

/// Whether backlog session `id` is one the owner wrote, not an import's.
fn owners(db: &Connection, id: &str) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT agent = ?2 AND native_id IS NULL FROM sessions WHERE id = ?1",
        params![id, OWNERS],
        |r| r.get(0),
    )
}

impl Core {
    /// `POST /v1/messages` with `backlog`: puts the owner's message in
    /// project `n`'s backlog, titled from it, and tells the app, so the
    /// project's backlog list shows it at once. Returns the session.
    pub(super) fn put_owners(
        &self,
        n: u32,
        text: &str,
        attachments: &[Attachment],
    ) -> Result<String> {
        workspaces::check_n(n)?;
        let inner = self.lock();
        let id = new_id("se");
        let now = now_ms();
        let title = sessions::title_of(text)
            .or_else(|| {
                attachments
                    .first()
                    .and_then(|a| sessions::title_of(&a.name))
            })
            .unwrap_or_else(|| sessions::UNTITLED.into());
        let files = (!attachments.is_empty())
            .then(|| serde_json::to_string(attachments).unwrap_or_default());
        let tx = inner.db.unchecked_transaction()?;
        workspaces::ensure(&tx, n)?;
        tx.execute(
            "INSERT INTO sessions (id, workspace, mate_id, title, state, agent, created_at,
                                   updated_at)
             VALUES (?1, ?2, NULL, ?3, ?4, ?5, ?6, ?6)",
            params![id, n, title, SessionState::Backlog.as_str(), OWNERS, now],
        )?;
        // Numbered within the session, as an import's history is, and not
        // delivered: the mate that picks it up gets it then.
        tx.execute(
            "INSERT INTO messages (id, seq, mate_id, role, kind, text, attachments, created_at,
                                   read, session_id)
             VALUES (?1, 1, '', 'user', 'chat', ?2, ?3, ?4, 1, ?5)",
            params![new_id("m"), text, files, now, id],
        )?;
        tx.commit()?;
        self.publish_session_id(&inner, &id)?;
        Self::audit(
            &inner,
            "backlog_put",
            None,
            &format!("{id} in {n} ({} chars)", text.len()),
        );
        Ok(id)
    }
}

/// Keeps an id one of ttyl's own workers made or took up (a `native_id`
/// frame), which the scan never imports.
pub(super) fn note_native_id(db: &Connection, agent: &str, id: &str) -> Result<(), String> {
    let fits = |s: &str, max: usize| {
        !s.trim().is_empty() && s.len() <= max && !s.chars().any(char::is_control)
    };
    if !fits(agent, 64) || !fits(id, 256) {
        return Err("that isn't an agent's own session id".into());
    }
    db.execute(
        "INSERT OR IGNORE INTO native_ids (agent, native_id) VALUES (?1, ?2)",
        params![agent, id],
    )
    .map_err(|e| format!("couldn't keep that id: {e}"))?;
    Ok(())
}

// ---- pick up (docs/PROJECTS-PHASE-5.md, 5.4) ----------------------------
//
// A mate picks a backlog session up: 4.7's move from nobody
// (core/sessions.rs, `move_to`). One transaction gives the mate the session
// and its history, with a line in its box and a waiting note;
// [`Core::switch_due`] moves the mate in once it is idle, and `swap`
// continues the agent's own conversation when [`Imported::resumes`] says it
// can, else replays the history with the brief. While the session is the
// mate's current one, it runs in its own folder ([`Imported::launch_folder`]).

/// How long the owner's own transcript has to be still before a mate
/// continues it, so two writers never share one (Question 3).
const QUIET_MS: i64 = 10 * 60_000;
/// How long an ACP agent has to say whether it still lists a session.
const LIST_DEADLINE: std::time::Duration = std::time::Duration::from_secs(10);

/// An imported session's life outside ttyl, as a pickup, a launch and a
/// switch read it.
#[derive(Debug, Clone)]
pub(super) struct Imported {
    /// The agent it ran on.
    pub agent: String,
    /// That agent's id for it.
    pub native_id: String,
    /// The folder it ran in, as the agent recorded it: `/tmp/…` from one,
    /// `/private/tmp/…` from another, so compared by real path.
    pub folder: PathBuf,
    /// Its transcript's path, or `acp`.
    pub source: String,
    /// Its folder was gone at the import: never a native resume.
    pub gone: bool,
    /// Its last turn outside ttyl (Unix ms).
    pub last_active: i64,
    /// Its conversation is still the one the import found: no mate has
    /// carried it on in one of its own.
    pub untouched: bool,
    /// The import read its messages: its history isn't `pending`.
    pub kept: bool,
}

/// Session `id`'s import, or `None` for ttyl's own.
pub(super) fn imported(db: &Connection, id: &str) -> rusqlite::Result<Option<Imported>> {
    db.query_row(
        "SELECT i.agent, i.native_id, i.folder, i.source, i.gone, i.last_active,
                s.agent = i.agent AND s.native_id IS i.native_id, i.history != 'pending'
         FROM imports i JOIN sessions s ON s.id = i.session_id
         WHERE i.session_id = ?1",
        [id],
        |r| {
            Ok(Imported {
                agent: r.get(0)?,
                native_id: r.get(1)?,
                folder: PathBuf::from(r.get::<_, String>(2)?),
                source: r.get(3)?,
                gone: r.get(4)?,
                last_active: r.get(5)?,
                untouched: r.get(6)?,
                kept: r.get(7)?,
            })
        },
    )
    .optional()
}

/// An agent's name as the box and the brief give it: `Codex`, `Gemini CLI`.
pub(super) fn agent_label(id: &str) -> String {
    crate::agents::by_id(id).map_or_else(|| id.to_owned(), |a| a.label.into())
}

impl Imported {
    /// Where its mate runs while it is the mate's current session: the
    /// folder it ran in, when that still exists and belongs to the project
    /// whose `layout` the mate has: inside one of its folders or checkouts,
    /// or a linked worktree of one. With `worktrees` on only a linked
    /// worktree does, so a mate never works in the owner's main checkout
    /// (Question 4).
    pub(super) fn launch_folder(
        &self,
        layout: &workspaces::Layout,
        worktrees: bool,
    ) -> Option<PathBuf> {
        let real = scan::real_path(&self.folder).filter(|p| p.is_dir())?;
        // The main checkout, when the folder is in a linked worktree.
        let main = real
            .ancestors()
            .find_map(scan::git_root)
            .and_then(|(root, _, linked)| linked.and(scan::real_path(&root)));
        let reals = |dirs: &[&PathBuf]| -> Vec<PathBuf> {
            dirs.iter().filter_map(|d| scan::real_path(d)).collect()
        };
        let belongs = if worktrees {
            let repos = reals(&layout.repos.iter().collect::<Vec<_>>());
            main.is_some_and(|m| repos.contains(&m))
        } else {
            let dirs = reals(
                &std::iter::once(&layout.cwd)
                    .chain(&layout.add_dirs)
                    .collect::<Vec<_>>(),
            );
            let inside = |p: &Path| dirs.iter().any(|d| p.starts_with(d));
            inside(&real) || main.is_some_and(|m| inside(&m))
        };
        belongs.then(|| self.folder.clone())
    }

    /// Whether a mate on `agent` that launches in `cwd` continues the
    /// agent's own conversation instead of getting its history and a
    /// brief: it runs on that agent, the session's folder is still there
    /// and it launches there, the conversation is reachable (`shares`: for
    /// Claude, the mate's profile is on the owner's plan, and the
    /// transcript sits under that folder's slug), and its transcript is
    /// `quiet` ([`Core::transcript_quiet`]).
    pub(super) fn resumes(&self, agent: &str, cwd: &Path, shares: bool, quiet: bool) -> bool {
        let real = |p: &Path| scan::real_path(p);
        let here = real(&self.folder).is_some_and(|f| Some(f) == real(cwd));
        let under_slug = || {
            let under = Path::new(&self.source).parent().and_then(Path::file_name);
            [Some(cwd.to_path_buf()), real(cwd)]
                .into_iter()
                .flatten()
                .any(|c| under == Some(scan::claude_slug(&c).as_ref()))
        };
        self.agent == agent
            && !self.gone
            && here
            && shares
            && (agent != "claude" || under_slug())
            && quiet
    }
}

/// When a file last changed (Unix ms).
fn changed_at(path: &Path) -> Option<i64> {
    let at = std::fs::metadata(path).and_then(|m| m.modified()).ok()?;
    let ms = at.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis();
    i64::try_from(ms).ok()
}

/// Runs `work` to its end from code that may be on a runtime's thread or
/// not: on a thread of its own, with a runtime of its own. On a
/// multi-threaded runtime's worker, the runtime moves its other tasks to
/// another thread for the wait.
fn block_on<T: Send>(work: impl std::future::Future<Output = T> + Send) -> Option<T> {
    let wait = || {
        std::thread::scope(|s| {
            s.spawn(|| {
                let rt = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .ok()?;
                Some(rt.block_on(work))
            })
            .join()
            .ok()
            .flatten()
        })
    };
    match tokio::runtime::Handle::try_current().map(|h| h.runtime_flavor()) {
        Ok(tokio::runtime::RuntimeFlavor::MultiThread) => tokio::task::block_in_place(wait),
        _ => wait(),
    }
}

impl Core {
    /// `POST /v1/sessions/{id}/pickup`: mate `mate` picks backlog session
    /// `id` up. Refused unless the session is in the backlog and the mate
    /// is an open mate in its project's roster, not a helper. One
    /// transaction gives it the session and its history, a line in its box
    /// and a waiting note; [`Core::switch_due`] moves it in once it is
    /// idle, wrapping up the session it leaves. Returns the session as it
    /// stands.
    pub fn pick_up(&self, id: &str, mate: &str) -> Result<SessionView> {
        self.take_up(&mut self.lock(), id, mate)?;
        self.switch_due(Some(mate));
        let inner = self.lock();
        Ok(inner.db.query_row(
            &format!("{} WHERE s.id = ?1", sessions::SELECT_SESSIONS),
            [id],
            sessions::row_to_session,
        )?)
    }

    /// [`Core::pick_up`]'s refusals and move, under the lock. The caller
    /// moves the mate in.
    pub(super) fn take_up(&self, inner: &mut Inner, id: &str, mate: &str) -> Result<()> {
        let s = sessions::reassigned(&inner.db, id)?
            .ok_or_else(|| CoreError::NotFound(format!("no session `{id}`")))?;
        if s.state != SessionState::Backlog || !s.mate.is_empty() {
            let has = match s.mate.as_str() {
                "" => String::new(),
                m => format!(": {} has it", sessions::holder(&inner.db, m)?.label),
            };
            return Err(CoreError::Conflict(format!(
                "“{}” isn't in the backlog{has}",
                s.title
            )));
        }
        sessions::check_target(inner, &s, mate)?;
        let found = imported(&inner.db, id)?;
        let from = match &found {
            Some(i) => sessions::Source::Backlog(i),
            // The owner wrote it there: it never had an import.
            None if owners(&inner.db, id)? => sessions::Source::Owner,
            None => {
                return Err(CoreError::Internal(anyhow::anyhow!(
                    "backlog session {id} has no import"
                )))
            }
        };
        self.move_to(inner, &s, from, mate)
    }

    /// Puts backlog session `id`, which `mate` picked up and hasn't moved
    /// into, back in the backlog as the import left it (5.6): the pickup's
    /// line and note go, the history is nobody's again, and the mate's box
    /// no longer shows it. Its route's message is the caller's.
    pub(super) fn shelve(&self, inner: &mut Inner, id: &str, mate: &str) -> Result<()> {
        let left: Vec<String> = inner
            .db
            .prepare("SELECT id FROM messages WHERE session_id = ?1 AND mate_id = ?2")?
            .query_map(params![id, mate], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let tx = inner.db.unchecked_transaction()?;
        // The import's history is the owner's and the agent's chat; the
        // pickup added a line and a note.
        tx.execute(
            "DELETE FROM messages WHERE session_id = ?1 AND (role = 'system' OR kind != 'chat')",
            [id],
        )?;
        tx.execute(
            "UPDATE messages SET mate_id = '' WHERE session_id = ?1",
            [id],
        )?;
        tx.execute(
            "UPDATE sessions SET mate_id = NULL, state = ?2, reassign_to = NULL, wrapped_at = NULL,
                    left_seq = NULL,
                    updated_at = (SELECT last_active FROM imports WHERE session_id = ?1)
             WHERE id = ?1",
            params![id, SessionState::Backlog.as_str()],
        )?;
        tx.commit()?;
        for message in left {
            self.emit(StreamEvent::MessageDeleted {
                id: message,
                mate_id: mate.into(),
            });
        }
        self.publish_session_id(inner, id)?;
        Self::audit(inner, "session_shelve", Some(mate), id);
        if let Some(l) = inner.live.get(mate) {
            if let Err(e) = self.memory_of(inner, &l.rec, sessions::runs_in(&inner.db, &l.rec)) {
                tracing::warn!("couldn't write {mate}'s journal: {e}");
            }
        }
        self.refresh(inner, mate, true);
        Ok(())
    }

    /// Whether the transcript of the imported conversation that session `s`
    /// would continue on mate `mate`'s agent can be continued now
    /// ([`Imported::resumes`]): it is still where the import found it, and
    /// nobody has written to it for ten minutes (Question 3). An ACP agent
    /// is asked whether it still lists it, and when it last changed; with
    /// no time it may be in use. So this runs before the switch takes the
    /// lock, and asks only when the mate runs on that agent.
    pub(super) fn transcript_quiet(&self, mate: &str, s: &str) -> bool {
        let found = {
            let inner = self.lock();
            let agent = inner
                .live
                .get(mate)
                .map(|l| crate::agents::agent_of(l.rec.model.as_deref()).id);
            imported(&inner.db, s)
                .ok()
                .flatten()
                .filter(|i| i.untouched && !i.gone && Some(i.agent.as_str()) == agent)
        };
        let Some(i) = found else {
            return false;
        };
        let changed = match i.source.as_str() {
            "acp" => block_on(self.acp_listed(&i.agent, &i.native_id, LIST_DEADLINE))
                .and_then(|listed| listed.map_err(|e| tracing::info!("{e}")).ok())
                .flatten()
                .and_then(|l| l.updated_at),
            path => changed_at(Path::new(path)),
        };
        changed.is_some_and(|at| now_ms() - at >= QUIET_MS)
    }
}
