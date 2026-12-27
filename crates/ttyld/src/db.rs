//! SQLite store. Synchronous (rusqlite) behind the core's mutex: one user,
//! small rows, and every write is a few microseconds.

use rusqlite::Connection;

pub(crate) const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS mates (
    id              TEXT PRIMARY KEY,
    number          INTEGER NOT NULL,
    name            TEXT,
    profile         TEXT NOT NULL,
    slot            INTEGER NOT NULL,
    secret          TEXT NOT NULL,
    window          TEXT,
    suggested_name  TEXT,
    suggested_once  INTEGER NOT NULL DEFAULT 0,
    created_at      INTEGER NOT NULL,
    closed_at       INTEGER
);
CREATE INDEX IF NOT EXISTS mates_open ON mates(closed_at);

-- Pull requests a mate linked in a reply (core/prs.rs). `settled` is 1
-- once its merge has settled the mate.
CREATE TABLE IF NOT EXISTS mate_prs (
    mate_id     TEXT NOT NULL,
    repo        TEXT NOT NULL,
    number      INTEGER NOT NULL,
    state       TEXT NOT NULL DEFAULT 'open',
    title       TEXT,
    etag        TEXT,
    checked_at  INTEGER,
    settled     INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (mate_id, repo, number)
);

-- Where GitHub-event routines left off, per repository and list
-- (core/gh_routines.rs). `cursor` is JSON.
CREATE TABLE IF NOT EXISTS gh_watch (
    repo        TEXT NOT NULL,
    list        TEXT NOT NULL,
    etag        TEXT,
    cursor      TEXT,
    checked_at  INTEGER NOT NULL,
    PRIMARY KEY (repo, list)
);

-- Branches a mate cut across its worktrees (core/set.rs): a branch with
-- a row here is the mate's to switch back to.
CREATE TABLE IF NOT EXISTS mate_branches (
    mate_id     TEXT NOT NULL,
    repo        TEXT NOT NULL,
    branch      TEXT NOT NULL,
    base        TEXT,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (mate_id, repo, branch)
);

-- Workspace settings (docs/SPEC.md, "Workspaces"). Variables live in
-- 0600 files beside the database, never here.
CREATE TABLE IF NOT EXISTS workspaces (
    n           INTEGER PRIMARY KEY,
    name        TEXT,
    dir         TEXT,
    repos       TEXT,
    context     TEXT,
    updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
    id            TEXT PRIMARY KEY,
    seq           INTEGER NOT NULL,
    mate_id       TEXT NOT NULL,
    role          TEXT NOT NULL,
    kind          TEXT NOT NULL DEFAULT 'chat',
    text          TEXT NOT NULL,
    grp           TEXT,
    recipients    TEXT,
    reply_to      TEXT,
    file_id       TEXT,
    created_at    INTEGER NOT NULL,
    delivered_at  INTEGER,
    answered_at   INTEGER,
    read          INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS messages_mate ON messages(mate_id, seq);

CREATE TABLE IF NOT EXISTS approvals (
    id             TEXT PRIMARY KEY,
    mate_id        TEXT NOT NULL,
    request_id     TEXT NOT NULL,
    tool_name      TEXT NOT NULL,
    description    TEXT NOT NULL,
    input_preview  TEXT NOT NULL,
    created_at     INTEGER NOT NULL,
    resolved_at    INTEGER,
    behavior       TEXT
);

CREATE TABLE IF NOT EXISTS files (
    id          TEXT PRIMARY KEY,
    mate_id     TEXT NOT NULL,
    name        TEXT NOT NULL,
    size        INTEGER NOT NULL,
    path        TEXT NOT NULL,
    created_at  INTEGER NOT NULL
);

-- Files mates publish to look at again (core/artifacts.rs). A version's
-- bytes are a copy at `path`, under `data_dir/artifacts/<id>/`.
CREATE TABLE IF NOT EXISTS artifacts (
    id            TEXT PRIMARY KEY,
    mate_id       TEXT NOT NULL,
    workspace_id  INTEGER NOT NULL,
    title         TEXT NOT NULL,
    kind          TEXT NOT NULL,
    source_path   TEXT NOT NULL,
    latest        INTEGER NOT NULL,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    UNIQUE (mate_id, source_path)
);

CREATE TABLE IF NOT EXISTS artifact_versions (
    artifact_id  TEXT NOT NULL,
    n            INTEGER NOT NULL,
    path         TEXT NOT NULL,
    size         INTEGER NOT NULL,
    sha256       TEXT NOT NULL,
    msg_id       TEXT NOT NULL,
    created_at   INTEGER NOT NULL,
    PRIMARY KEY (artifact_id, n)
);

-- Daily spend in US dollars (core/budget.rs, #825): per mate per UTC day,
-- and the limits: a default per profile, a total per workspace, an
-- override per mate.
CREATE TABLE IF NOT EXISTS spend (
    day       INTEGER NOT NULL,
    mate_id   TEXT NOT NULL,
    workspace INTEGER NOT NULL,
    usd       REAL NOT NULL,
    PRIMARY KEY (day, mate_id)
);
CREATE TABLE IF NOT EXISTS budgets (
    scope      TEXT NOT NULL,
    key        TEXT NOT NULL,
    budget_usd REAL NOT NULL,
    PRIMARY KEY (scope, key)
);

-- Memory caps in MB (core/mem_caps.rs, #825): a default per profile, a
-- total per workspace, an override per mate. Soft puts the idlest mates to
-- sleep; hard refuses new helpers.
CREATE TABLE IF NOT EXISTS mem_caps (
    scope    TEXT NOT NULL,
    key      TEXT NOT NULL,
    soft_mb  INTEGER,
    hard_mb  INTEGER,
    PRIMARY KEY (scope, key)
);

CREATE TABLE IF NOT EXISTS routines (
    id            TEXT PRIMARY KEY,
    mate          TEXT NOT NULL,
    profile       TEXT NOT NULL,
    workspace     INTEGER NOT NULL,
    schedule      TEXT NOT NULL,
    prompt        TEXT NOT NULL,
    enabled       INTEGER NOT NULL DEFAULT 1,
    created_at    INTEGER NOT NULL,
    next_run_at   INTEGER,
    last_run_at   INTEGER,
    last_result   TEXT,
    title         TEXT
);

CREATE TABLE IF NOT EXISTS routine_runs (
    id          TEXT PRIMARY KEY,
    routine_id  TEXT NOT NULL,
    profile     TEXT NOT NULL,
    at          INTEGER NOT NULL,
    mate_id     TEXT,
    msg_id      TEXT,
    outcome     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS routine_runs_profile ON routine_runs(profile, at);

CREATE TABLE IF NOT EXISTS meta (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS handoffs (
    id          TEXT PRIMARY KEY,
    run         TEXT NOT NULL,
    from_id     TEXT NOT NULL,
    from_label  TEXT NOT NULL,
    to_id       TEXT NOT NULL,
    to_label    TEXT NOT NULL,
    task        TEXT NOT NULL,
    msg_id      TEXT NOT NULL,
    created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS handoffs_run ON handoffs(run, created_at);

-- Each piece of a mate's work (core/sessions.rs). `state` is a
-- `SessionState`. `native_id` is the agent's own session or thread id, and
-- `cwd` the folder it ran in, which a resume needs. A `backlog` session
-- (core/backlog.rs) has no `mate_id` until a mate picks it up.
CREATE TABLE IF NOT EXISTS sessions (
    id          TEXT PRIMARY KEY,
    workspace   INTEGER NOT NULL,
    mate_id     TEXT,
    run_id      TEXT,
    title       TEXT NOT NULL,
    state       TEXT NOT NULL,
    agent       TEXT NOT NULL,
    native_id   TEXT,
    cwd         TEXT,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_mate ON sessions(mate_id, updated_at);
CREATE INDEX IF NOT EXISTS sessions_workspace ON sessions(workspace, updated_at);
-- A mate has at most one session in a run: the one handoffs in it land in.
CREATE UNIQUE INDEX IF NOT EXISTS sessions_mate_run ON sessions(mate_id, run_id)
    WHERE run_id IS NOT NULL;

-- One piece of work across mates: a chain of handoffs. Its id is the
-- `run` its handoffs and messages carry.
CREATE TABLE IF NOT EXISTS runs (
    id          TEXT PRIMARY KEY,
    workspace   INTEGER NOT NULL,
    title       TEXT NOT NULL,
    state       TEXT NOT NULL,
    created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS merges (
    id           TEXT PRIMARY KEY,
    mate_id      TEXT NOT NULL,
    run          TEXT,
    repo         TEXT NOT NULL,
    number       INTEGER NOT NULL,
    summary      TEXT NOT NULL,
    state        TEXT NOT NULL,
    note         TEXT,
    created_at   INTEGER NOT NULL,
    resolved_at  INTEGER
);

-- The Crew event log (core/crew_events.rs, #559): one ordered log per
-- workspace, written only while `crew` is on. `seq` counts per workspace and
-- never goes back (`crew_event_seq` keeps the last one, so pruning can't
-- reuse a number). A reader's place is a cursor per (workspace, mate).
CREATE TABLE IF NOT EXISTS crew_events (
    workspace  INTEGER NOT NULL,
    seq        INTEGER NOT NULL,
    at         INTEGER NOT NULL,
    kind       TEXT NOT NULL,
    mate_id    TEXT,
    run        TEXT,
    detail     TEXT NOT NULL,
    PRIMARY KEY (workspace, seq)
);
CREATE INDEX IF NOT EXISTS crew_events_at ON crew_events(at);
CREATE TABLE IF NOT EXISTS crew_event_seq (
    workspace  INTEGER PRIMARY KEY,
    last       INTEGER NOT NULL
);
-- One cursor per mate and session; '' is the mate's default session, which
-- is where a read that names no session lands (#658).
CREATE TABLE IF NOT EXISTS crew_cursors (
    workspace   INTEGER NOT NULL,
    mate_id     TEXT NOT NULL,
    session     TEXT NOT NULL DEFAULT '',
    seq         INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    PRIMARY KEY (workspace, mate_id, session)
);

-- What each session touched (core/crew_touches.rs, #564): the files and
-- branches its tool steps named, written only while `crew` is on.
CREATE TABLE IF NOT EXISTS session_touches (
    workspace   INTEGER NOT NULL,
    session_id  TEXT NOT NULL,
    mate_id     TEXT NOT NULL,
    kind        TEXT NOT NULL,
    name        TEXT NOT NULL,
    first_at    INTEGER NOT NULL,
    last_at     INTEGER NOT NULL,
    n           INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (session_id, kind, name)
);
CREATE INDEX IF NOT EXISTS session_touches_name ON session_touches(workspace, kind, name);
CREATE INDEX IF NOT EXISTS session_touches_at ON session_touches(last_at);

-- The Crew Feed (core/crew_feed.rs): what each crew event is worth to each
-- mate. `state` is `scored` (tier comes from `score` and the digest's
-- slots), `filtered` (the free filter dropped it) or `folded` into the row
-- `folded_into`. `delivered_at` is when an urgent reached the mate or a
-- digest went out with its turn. `crew_feed_cursor` is the last event seq
-- scored for a mate.
CREATE TABLE IF NOT EXISTS crew_feed (
    workspace    INTEGER NOT NULL,
    mate_id      TEXT NOT NULL,
    seq          INTEGER NOT NULL,
    at           INTEGER NOT NULL,
    score        REAL NOT NULL,
    reason       TEXT NOT NULL,
    state        TEXT NOT NULL,
    folded_into  INTEGER,
    delivered_at INTEGER,
    PRIMARY KEY (workspace, mate_id, seq)
);
CREATE INDEX IF NOT EXISTS crew_feed_at ON crew_feed(at);
CREATE TABLE IF NOT EXISTS crew_feed_cursor (
    workspace  INTEGER NOT NULL,
    mate_id    TEXT NOT NULL,
    seq        INTEGER NOT NULL,
    PRIMARY KEY (workspace, mate_id)
);
-- The last crew feed text that reached each mate (an urgent message or a
-- digest), as sent, for the Board's For You (H7, B4).
CREATE TABLE IF NOT EXISTS crew_feed_sent (
    workspace  INTEGER NOT NULL,
    mate_id    TEXT NOT NULL,
    at         INTEGER NOT NULL,
    text       TEXT NOT NULL,
    PRIMARY KEY (workspace, mate_id)
);

-- The 0 to 1 grade of a finished run by the workspace's rubrics (core/
-- crew_run_scores.rs, #592). One row per run the scorer has looked at:
-- `scored` has `body` (the JSON of `CrewRunScore`), `skipped` was left out
-- by sampling, `failed` could not be graded (the judge did not answer; tried
-- again a few times). The row's `ordinal` is what sampling counts.
CREATE TABLE IF NOT EXISTS crew_run_scores (
    workspace  INTEGER NOT NULL,
    run        TEXT NOT NULL,
    ordinal    INTEGER NOT NULL,
    state      TEXT NOT NULL,
    tries      INTEGER NOT NULL DEFAULT 0,
    at         INTEGER NOT NULL,
    body       TEXT,
    PRIMARY KEY (workspace, run)
);

-- Evals scores (core/crew_scores.rs): one 1 to 5 grade and a reason per
-- (workspace, subject, scorer), e.g. subject `pr:643` by scorer `evals`.
-- A new grade of the same subject by the same scorer replaces the old one.
-- Written by the evals mate over the API, not gated on `crew`, so scores
-- can be loaded before the flag goes on; the Crew Feed reads them.
CREATE TABLE IF NOT EXISTS crew_scores (
    workspace  INTEGER NOT NULL,
    subject    TEXT NOT NULL,
    scorer     TEXT NOT NULL,
    mate_id    TEXT,
    score      INTEGER NOT NULL CHECK (score BETWEEN 1 AND 5),
    reason     TEXT NOT NULL,
    at         INTEGER NOT NULL,
    PRIMARY KEY (workspace, subject, scorer)
);
CREATE INDEX IF NOT EXISTS crew_scores_at ON crew_scores(workspace, at);

-- Uses of consult, read_box and recall (core/talks.rs), for the talk
-- icons on mate panels. Pruned to the newest few hundred per workspace.
CREATE TABLE IF NOT EXISTS talks (
    id          TEXT PRIMARY KEY,
    workspace   INTEGER,
    kind        TEXT NOT NULL,
    from_id     TEXT NOT NULL,
    from_label  TEXT NOT NULL,
    to_id       TEXT,
    to_label    TEXT,
    summary     TEXT NOT NULL,
    run         TEXT,
    ok          INTEGER NOT NULL,
    at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS talks_at ON talks(workspace, at);

-- Work waiting in a Crew stage's queue (core/crew_queue.rs, #560) until a
-- free mate of the stage's role pulls it. `priority` is 2 rework, 1 needs,
-- 0 new; `prefer_id` is the mate that last held the run, offered it until
-- `prefer_until`.
CREATE TABLE IF NOT EXISTS crew_queue (
    id           TEXT PRIMARY KEY,
    workspace    INTEGER NOT NULL,
    stage        TEXT NOT NULL,
    role         TEXT NOT NULL,
    run          TEXT NOT NULL,
    from_id      TEXT NOT NULL,
    from_label   TEXT NOT NULL,
    task         TEXT NOT NULL,
    context      TEXT,
    priority     INTEGER NOT NULL,
    prefer_id    TEXT,
    prefer_until INTEGER NOT NULL,
    enqueued_at  INTEGER NOT NULL,
    handed_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    at         INTEGER NOT NULL,
    kind       TEXT NOT NULL,
    mate_id    TEXT,
    detail     TEXT NOT NULL
);

-- What the owner let an artifact's page do (core/grants.rs). `grant` is
-- an `ArtifactGrant`: `message` or `state`. No row means not allowed.
CREATE TABLE IF NOT EXISTS artifact_grants (
    artifact_id  TEXT NOT NULL,
    grant        TEXT NOT NULL,
    created_at   INTEGER NOT NULL,
    PRIMARY KEY (artifact_id, grant)
);

-- What a page with the `state` grant keeps: one JSON object per artifact.
CREATE TABLE IF NOT EXISTS artifact_state (
    artifact_id  TEXT PRIMARY KEY,
    state        TEXT NOT NULL,
    updated_at   INTEGER NOT NULL
);

-- Global mates the owner invited into a workspace's roster
-- (core/roster.rs). A mate's own workspace needs no row.
CREATE TABLE IF NOT EXISTS roster_invites (
    workspace   INTEGER NOT NULL,
    mate_id     TEXT NOT NULL,
    invited_at  INTEGER NOT NULL,
    PRIMARY KEY (workspace, mate_id)
);
"#;

pub fn open(path: &std::path::Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    init(&conn)?;
    let _ = crate::util::restrict_to_owner(path, 0o600);
    Ok(conn)
}

pub fn open_memory() -> rusqlite::Result<Connection> {
    let conn = Connection::open_in_memory()?;
    init(&conn)?;
    Ok(conn)
}

/// The owner's comments on doc versions (core/artifact_edits.rs). `msg_id`
/// is the message that told the mate, NULL while its batch is open;
/// `resolved_by` the mate's version that changed the line. They go with
/// their artifact.
const ARTIFACT_COMMENTS: &str = r#"
CREATE TABLE IF NOT EXISTS artifact_comments (
    id           TEXT PRIMARY KEY,
    artifact_id  TEXT NOT NULL,
    n            INTEGER NOT NULL,
    line         INTEGER NOT NULL,
    body         TEXT NOT NULL,
    author       TEXT NOT NULL,
    created_at   INTEGER NOT NULL,
    msg_id       TEXT,
    sent_at      INTEGER,
    resolved_by  INTEGER
);
CREATE INDEX IF NOT EXISTS artifact_comments_by_artifact
    ON artifact_comments (artifact_id, created_at);
CREATE TRIGGER IF NOT EXISTS artifact_comments_go_with_artifact
    AFTER DELETE ON artifacts
BEGIN
    DELETE FROM artifact_comments WHERE artifact_id = OLD.id;
END;
"#;

/// The recall index (core/recall.rs): one row per memory subject file and
/// per session, derived from the memory folders and `sessions`, and the
/// "See also" lines the wrap-ups found. `kind` is
/// `memory` or `journal`. A project's memory has no `mate_id`, a mate's
/// memory no `workspace`. `source` is a memory file's path under
/// `memory_dir`, or a session's id. `uses` and `last_used` count the
/// recalls that returned it. `recall_fts` indexes `title` and `body`, kept
/// in step by the triggers.
const RECALL: &str = r#"
CREATE TABLE IF NOT EXISTS recall_docs (
    id          INTEGER PRIMARY KEY,
    kind        TEXT NOT NULL,
    mate_id     TEXT,
    workspace   INTEGER,
    source      TEXT NOT NULL UNIQUE,
    title       TEXT NOT NULL,
    body        TEXT NOT NULL,
    updated_at  INTEGER NOT NULL,
    uses        INTEGER NOT NULL DEFAULT 0,
    last_used   INTEGER
);
-- What a sync reads of the memory rows, without reading the sessions'.
CREATE INDEX IF NOT EXISTS recall_docs_memory ON recall_docs (source, updated_at)
    WHERE kind = 'memory';
CREATE VIRTUAL TABLE IF NOT EXISTS recall_fts USING fts5(
    title, body, content = 'recall_docs', content_rowid = 'id',
    tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS recall_docs_insert AFTER INSERT ON recall_docs BEGIN
    INSERT INTO recall_fts (rowid, title, body) VALUES (new.id, new.title, new.body);
END;
CREATE TRIGGER IF NOT EXISTS recall_docs_delete AFTER DELETE ON recall_docs BEGIN
    INSERT INTO recall_fts (recall_fts, rowid, title, body)
        VALUES ('delete', old.id, old.title, old.body);
END;
CREATE TRIGGER IF NOT EXISTS recall_docs_update AFTER UPDATE OF title, body ON recall_docs BEGIN
    INSERT INTO recall_fts (recall_fts, rowid, title, body)
        VALUES ('delete', old.id, old.title, old.body);
    INSERT INTO recall_fts (rowid, title, body) VALUES (new.id, new.title, new.body);
END;
-- A mate's subject and another mate's that matches it, found at the
-- wrap-up that changed the subject: a "See also" line in its index. Both
-- are `source` paths under `memory_dir`.
CREATE TABLE IF NOT EXISTS recall_see_also (
    mate_id     TEXT NOT NULL,
    subject     TEXT NOT NULL,
    other_mate  TEXT NOT NULL,
    other       TEXT NOT NULL,
    PRIMARY KEY (mate_id, subject)
);
"#;

/// The sessions whose recall row may be out of date (core/recall.rs): every
/// write that can change a session's row adds the session, and the next
/// sync refreshes those rows and empties the table. A row reads the
/// session, its owner messages and whether its mate is a helper. Created
/// after the migrations, which add some of those columns.
const RECALL_STALE: &str = r#"
CREATE TABLE IF NOT EXISTS recall_stale (
    session_id  TEXT NOT NULL PRIMARY KEY
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS recall_stale_session_insert AFTER INSERT ON sessions BEGIN
    INSERT OR IGNORE INTO recall_stale VALUES (new.id);
END;
CREATE TRIGGER IF NOT EXISTS recall_stale_session_update
    AFTER UPDATE OF id, mate_id, workspace, title, outcome, wrapped_at, updated_at ON sessions
BEGIN
    INSERT OR IGNORE INTO recall_stale VALUES (old.id), (new.id);
END;
-- A session with no mate has a row only while it is in the backlog.
CREATE TRIGGER IF NOT EXISTS recall_stale_backlog_state AFTER UPDATE OF state ON sessions
    WHEN new.mate_id IS NULL
BEGIN
    INSERT OR IGNORE INTO recall_stale VALUES (new.id);
END;
CREATE TRIGGER IF NOT EXISTS recall_stale_session_delete AFTER DELETE ON sessions BEGIN
    INSERT OR IGNORE INTO recall_stale VALUES (old.id);
END;
CREATE TRIGGER IF NOT EXISTS recall_stale_message_insert AFTER INSERT ON messages
    WHEN new.role = 'user' AND new.session_id IS NOT NULL
BEGIN
    INSERT OR IGNORE INTO recall_stale VALUES (new.session_id);
END;
CREATE TRIGGER IF NOT EXISTS recall_stale_message_update
    AFTER UPDATE OF session_id, seq, role, kind, text, created_at ON messages
    WHEN old.role = 'user' OR new.role = 'user'
BEGIN
    INSERT OR IGNORE INTO recall_stale
        SELECT old.session_id WHERE old.session_id IS NOT NULL
        UNION SELECT new.session_id WHERE new.session_id IS NOT NULL;
END;
CREATE TRIGGER IF NOT EXISTS recall_stale_message_delete AFTER DELETE ON messages
    WHEN old.role = 'user' AND old.session_id IS NOT NULL
BEGIN
    INSERT OR IGNORE INTO recall_stale VALUES (old.session_id);
END;
CREATE TRIGGER IF NOT EXISTS recall_stale_mate_insert AFTER INSERT ON mates BEGIN
    INSERT OR IGNORE INTO recall_stale SELECT id FROM sessions WHERE mate_id = new.id;
END;
CREATE TRIGGER IF NOT EXISTS recall_stale_mate_update AFTER UPDATE OF id, parent_id ON mates BEGIN
    INSERT OR IGNORE INTO recall_stale SELECT id FROM sessions WHERE mate_id IN (old.id, new.id);
END;
CREATE TRIGGER IF NOT EXISTS recall_stale_mate_delete AFTER DELETE ON mates BEGIN
    INSERT OR IGNORE INTO recall_stale SELECT id FROM sessions WHERE mate_id = old.id;
END;
"#;

/// Consolidation passes of a project's memory (core/consolidate.rs): its
/// lead merges subjects in a copy, and nothing changes until the owner
/// accepts. `state` is a `MemoryPassState`. `base` is the project's
/// subject files as the lead got them, `{file: text}` in JSON, kept only
/// while the turn runs; `changes` what the turn changed in the copy, a
/// JSON list of `{file, kind, diff, before, after}` with `before` or
/// `after` null for a file added or dropped. `digest` is the memory as
/// the pass left it, so a pass with nothing new is skipped. `msg_id` is
/// ttyld's prompt in the lead's box.
const MEMORY_PASSES: &str = r#"
CREATE TABLE IF NOT EXISTS memory_passes (
    id           TEXT PRIMARY KEY,
    workspace    INTEGER NOT NULL,
    mate_id      TEXT NOT NULL,
    msg_id       TEXT,
    state        TEXT NOT NULL,
    base         TEXT,
    changes      TEXT,
    digest       TEXT NOT NULL,
    created_at   INTEGER NOT NULL,
    resolved_at  INTEGER
);
CREATE INDEX IF NOT EXISTS memory_passes_workspace ON memory_passes (workspace, created_at);
CREATE INDEX IF NOT EXISTS memory_passes_msg ON memory_passes (msg_id);
"#;

/// Columns and tables added after the first release, applied to older
/// databases.
const MIGRATIONS: &[&str] = &[
    "ALTER TABLE messages ADD COLUMN options TEXT",
    // The Crew Feed's reason as a code and JSON arguments (core/crew_feed.rs).
    "ALTER TABLE crew_feed ADD COLUMN reason_code TEXT",
    "ALTER TABLE crew_feed ADD COLUMN reason_args TEXT",
    // The fast-model score (core/crew_feed_model.rs): when it was tried, and
    // the static score it replaced.
    "ALTER TABLE crew_feed ADD COLUMN model_at INTEGER",
    "ALTER TABLE crew_feed ADD COLUMN static_score REAL",
    "ALTER TABLE messages ADD COLUMN routine_id TEXT",
    "ALTER TABLE messages ADD COLUMN speak TEXT",
    "ALTER TABLE messages ADD COLUMN from_label TEXT",
    "ALTER TABLE messages ADD COLUMN run TEXT",
    "ALTER TABLE messages ADD COLUMN search TEXT",
    "ALTER TABLE messages ADD COLUMN attachments TEXT",
    "ALTER TABLE messages ADD COLUMN hold_until INTEGER",
    "ALTER TABLE mates ADD COLUMN workspace INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE routines ADD COLUMN target TEXT NOT NULL DEFAULT 'mate'",
    "ALTER TABLE routines ADD COLUMN stage TEXT",
    "ALTER TABLE mates ADD COLUMN model TEXT",
    "ALTER TABLE mates ADD COLUMN effort TEXT",
    "ALTER TABLE mates ADD COLUMN permission_mode TEXT",
    // Helpers: mates another mate started (core/helpers.rs).
    "ALTER TABLE mates ADD COLUMN parent_id TEXT",
    "ALTER TABLE mates ADD COLUMN agent_type TEXT",
    // The inbox's Later (core/attention.rs): Unix ms, or 0 until it changes.
    "ALTER TABLE mates ADD COLUMN later_until INTEGER",
    // Watching a mate's pull request (core/prs.rs): what was seen last, as
    // JSON, and when.
    "ALTER TABLE mate_prs ADD COLUMN watch TEXT",
    "ALTER TABLE mate_prs ADD COLUMN watched_at INTEGER",
    // Where a workspace's repositories come from (core/sources.rs), as JSON.
    "ALTER TABLE workspaces ADD COLUMN sources TEXT",
    // A merge card waiting for every pull request in its set to go green
    // (core/pr_sets.rs).
    "ALTER TABLE merges ADD COLUMN wait_green INTEGER NOT NULL DEFAULT 0",
    // The coding team belongs to a workspace (core/factory.rs): whether
    // it's set up there, and which workspace a routine's mate lives in.
    "ALTER TABLE workspaces ADD COLUMN team INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE routines ADD COLUMN workspace INTEGER",
    // Where a workspace's coding team takes its issues from (`linear`,
    // `jira`, `github`…); Linear when unset.
    "ALTER TABLE workspaces ADD COLUMN team_issues TEXT",
    // A workspace's directories, in order (JSON), replacing `dir` and
    // `repos`; and whether each mate gets its own worktree instead (NULL
    // until saved: on for a coding team).
    "ALTER TABLE workspaces ADD COLUMN dirs TEXT",
    "ALTER TABLE workspaces ADD COLUMN worktrees INTEGER",
    // Crew rollout flag (#603): off (NULL or 0) until the owner turns it on.
    "ALTER TABLE workspaces ADD COLUMN crew INTEGER",
    // When the flag last went on and, if it did, off again (ms): the baseline
    // compares the time before with the time on.
    "ALTER TABLE workspaces ADD COLUMN crew_on_at INTEGER",
    "ALTER TABLE workspaces ADD COLUMN crew_off_at INTEGER",
    // The artifact version a mate's message announced (core/artifacts.rs).
    "ALTER TABLE messages ADD COLUMN artifact_id TEXT",
    "ALTER TABLE messages ADD COLUMN artifact_version INTEGER",
    // Sessions (core/sessions.rs): the one each message was said in, and
    // each mate's current one.
    "ALTER TABLE messages ADD COLUMN session_id TEXT",
    "ALTER TABLE mates ADD COLUMN session_id TEXT",
    // Who wrote an artifact version: `owner` for an edit
    // (core/artifact_edits.rs), the mate when NULL.
    "ALTER TABLE artifact_versions ADD COLUMN author TEXT",
    // The wrap-up (core/wrap_up.rs): the session's one-line outcome, and
    // the `seq` of the newest message the last wrap-up covered.
    "ALTER TABLE sessions ADD COLUMN outcome TEXT",
    "ALTER TABLE sessions ADD COLUMN wrapped_at INTEGER",
    // A global mate can be invited into any workspace (core/roster.rs).
    "ALTER TABLE mates ADD COLUMN global INTEGER NOT NULL DEFAULT 0",
    // How each owner message found its mate (core/routes.rs): one row per
    // mate it reached. `rule` is a `RouteRule`, `decision` JSON, `state`
    // where the route stands, `text` and `attachments` what the owner sent.
    "CREATE TABLE IF NOT EXISTS routes (
        id           TEXT PRIMARY KEY,
        workspace    INTEGER NOT NULL,
        rule         TEXT NOT NULL,
        decision     TEXT NOT NULL,
        state        TEXT NOT NULL,
        text         TEXT NOT NULL,
        attachments  TEXT,
        msg_id       TEXT,
        why          TEXT,
        call_ms      INTEGER,
        replaced_by  TEXT,
        created_at   INTEGER NOT NULL,
        resolved_at  INTEGER
    )",
    "ALTER TABLE messages ADD COLUMN route_id TEXT",
    // A project's lead and each mate's role (core/roster.rs): the mate the
    // owner picked, NULL for the project's first mate; and what a mate
    // covers, NULL for its default.
    "ALTER TABLE workspaces ADD COLUMN lead TEXT",
    "ALTER TABLE mates ADD COLUMN role TEXT",
    // The router (core/router.rs): the agent and model whose call decided a
    // route, and each project's deciding routes, its queue, oldest first.
    "ALTER TABLE routes ADD COLUMN agent TEXT",
    "ALTER TABLE routes ADD COLUMN model TEXT",
    "CREATE INDEX IF NOT EXISTS routes_deciding ON routes(workspace) WHERE state = 'deciding'",
    // Undo and reassign (core/routes.rs): when the owner took back a message
    // its mate's turn had taken, when the agent was told so (core.rs,
    // `flush`), and a reassign's route found from the one it replaced.
    "ALTER TABLE messages ADD COLUMN withdrawn_at INTEGER",
    "ALTER TABLE messages ADD COLUMN withdrawn_told_at INTEGER",
    "CREATE INDEX IF NOT EXISTS routes_replaced ON routes(replaced_by) WHERE replaced_by IS NOT NULL",
    // Proposed mates (core/routes.rs, 4.6): each project's proposals, and a
    // handoff to a name nobody has, which waits as one: its sender, its run
    // and its context (`text` is its task).
    "CREATE INDEX IF NOT EXISTS routes_proposed ON routes(workspace) WHERE state = 'proposed'",
    "ALTER TABLE routes ADD COLUMN from_id TEXT",
    "ALTER TABLE routes ADD COLUMN run TEXT",
    "ALTER TABLE routes ADD COLUMN context TEXT",
    "CREATE INDEX IF NOT EXISTS routes_handoffs ON routes(from_id) WHERE from_id IS NOT NULL",
    // Owner reassign of a session (core/sessions.rs, `reassign_session`):
    // the mate the owner gave it to, until it moves there once its mate has
    // left it; and the mate whose worker last held its conversation, while
    // that isn't its own mate.
    "ALTER TABLE sessions ADD COLUMN reassign_to TEXT",
    "ALTER TABLE sessions ADD COLUMN ran_by TEXT",
    "CREATE INDEX IF NOT EXISTS sessions_reassign ON sessions(reassign_to) WHERE reassign_to IS NOT NULL",
    // The backlog (core/backlog.rs): the
    // session each imported conversation became, by its agent's own id.
    // `source` is the transcript's path, or `acp`; `stamp` tells a changed
    // transcript from an unchanged one; `history` is `full`, `cut` (over 200
    // messages) or `pending` (a load failed); `folder` is where it resumes,
    // `gone` once that folder no longer exists; `last_active` its last turn
    // outside ttyl (Unix ms).
    "CREATE TABLE IF NOT EXISTS imports (
        session_id   TEXT PRIMARY KEY,
        agent        TEXT NOT NULL,
        native_id    TEXT NOT NULL,
        source       TEXT NOT NULL,
        stamp        TEXT NOT NULL,
        history      TEXT NOT NULL,
        folder       TEXT NOT NULL,
        gone         INTEGER NOT NULL,
        last_active  INTEGER NOT NULL,
        imported_at  INTEGER NOT NULL,
        UNIQUE (agent, native_id)
    )",
    // Every agent id ttyl's own workers made or took up (a `native_id`
    // frame), which an import never brings in as the owner's.
    "CREATE TABLE IF NOT EXISTS native_ids (
        agent      TEXT NOT NULL,
        native_id  TEXT NOT NULL,
        PRIMARY KEY (agent, native_id)
    ) WITHOUT ROWID",
    // The owner's tab order (core/workspaces.rs, `order_workspaces`): a
    // workspace's place from 1, NULL until placed.
    "ALTER TABLE workspaces ADD COLUMN pos INTEGER",
    // How a merge card that waits for green merges when it does (core/pr_sets.rs).
    "ALTER TABLE merges ADD COLUMN merge_method TEXT",
    // What GitHub says of a merge card's pull request (core/merge_facts.rs, #733); NULL until it answers.
    "ALTER TABLE merges ADD COLUMN title TEXT",
    "ALTER TABLE merges ADD COLUMN additions INTEGER",
    "ALTER TABLE merges ADD COLUMN deletions INTEGER",
    "ALTER TABLE merges ADD COLUMN files INTEGER",
    "ALTER TABLE merges ADD COLUMN review_state TEXT",
    "ALTER TABLE merges ADD COLUMN ci_state TEXT",
    // The issues the pull request closes, comma-separated (#920): tasks that
    // name only them end with the pull request.
    "ALTER TABLE merges ADD COLUMN closes TEXT",
    // Where a mate's box left a session (core/sessions.rs, `arrive`): what
    // lands in it after this `seq` waits to show until the mate moves back
    // in. 0 for one it hasn't been in; NULL for its current one, and ones
    // from before this mark.
    "ALTER TABLE sessions ADD COLUMN left_seq INTEGER",
    // The tone of the call an owner message was sent in (core/call.rs,
    // `tone_note`): its agent reads the tone's note ahead of the text.
    "ALTER TABLE messages ADD COLUMN tone TEXT",
    // How the owner rated a mate's reply: `up`, `down`, or NULL.
    "ALTER TABLE messages ADD COLUMN rating TEXT",
    // A routine's name in Settings → Routines; NULL shows its prompt's
    // first line.
    "ALTER TABLE routines ADD COLUMN title TEXT",
    // On a peer, the hub's workspace this one stands for, `{hub}:{n}`
    // (core/placed.rs); NULL for the owner's own.
    "ALTER TABLE workspaces ADD COLUMN placed_for TEXT",
    // The ask's working directory, for its Folder row (iPhone issue #433).
    "ALTER TABLE approvals ADD COLUMN folder TEXT",
    // The file the ask's call would write, and the path it reaches past
    // its folder, for the Changes and Reaches rows (iPhone issue #433).
    "ALTER TABLE approvals ADD COLUMN changes TEXT",
    "ALTER TABLE approvals ADD COLUMN reaches TEXT",
    // Leased claims (core/crew_claims.rs, #561): who holds a run's stage.
    // `state` is claimed, completed or canceled (ready, waiting and blocked
    // are the queue's side). `epoch` only goes up per run, kept in
    // `crew_epoch` so pruning can't reuse one. The task is kept so a lapsed
    // claim can go back to the queue.
    "CREATE TABLE IF NOT EXISTS crew_claims (
        id           TEXT PRIMARY KEY,
        workspace    INTEGER NOT NULL,
        run          TEXT NOT NULL,
        stage        TEXT NOT NULL,
        role         TEXT NOT NULL,
        session_id   TEXT,
        mate_id      TEXT NOT NULL,
        state        TEXT NOT NULL,
        epoch        INTEGER NOT NULL,
        lease_until  INTEGER NOT NULL,
        claimed_at   INTEGER NOT NULL,
        renewed_at   INTEGER NOT NULL,
        ended_at     INTEGER,
        reason       TEXT,
        from_id      TEXT NOT NULL,
        from_label   TEXT NOT NULL,
        task         TEXT NOT NULL,
        context      TEXT,
        handed_at    INTEGER NOT NULL
    )",
    "CREATE INDEX IF NOT EXISTS crew_claims_mate ON crew_claims(mate_id, state)",
    // Held stages (#948): the owner paused a stage, so nothing is handed out
    // of it. A row means held; releasing deletes it.
    "CREATE TABLE IF NOT EXISTS crew_holds (
        workspace  INTEGER NOT NULL,
        stage      TEXT NOT NULL,
        held_by    TEXT NOT NULL,
        held_at    INTEGER NOT NULL,
        PRIMARY KEY (workspace, stage)
    )",
    "CREATE TABLE IF NOT EXISTS crew_epoch (
        workspace  INTEGER NOT NULL,
        run        TEXT NOT NULL,
        last       INTEGER NOT NULL,
        PRIMARY KEY (workspace, run)
    )",
    // The mate whose claim lapsed: not offered the requeued work again.
    "ALTER TABLE crew_queue ADD COLUMN avoid_id TEXT",
    // Tasks (core/crew_tasks.rs, #562): one per handoff to a stage, so work
    // can `need` other work. `state` is waiting (on `needs`, a JSON array of
    // task ids), ready (in the queue), claimed, completed, failed, blocked
    // or canceled. A waiting task has no queue row until its needs are
    // done; the payload is kept so it can be queued then, or again on retry.
    "CREATE TABLE IF NOT EXISTS crew_tasks (
        id           TEXT PRIMARY KEY,
        workspace    INTEGER NOT NULL,
        run          TEXT NOT NULL,
        stage        TEXT NOT NULL,
        role         TEXT NOT NULL,
        state        TEXT NOT NULL,
        needs        TEXT NOT NULL DEFAULT '[]',
        block_kind   TEXT,
        block_reason TEXT,
        from_id      TEXT NOT NULL,
        from_label   TEXT NOT NULL,
        task         TEXT NOT NULL,
        context      TEXT,
        handed_at    INTEGER NOT NULL,
        created_at   INTEGER NOT NULL,
        ended_at     INTEGER
    )",
    "CREATE INDEX IF NOT EXISTS crew_tasks_run ON crew_tasks(workspace, run, state)",
    // A staged review handoff stays on its source claim until required CI passes.
    // Keep the destination task ID as a receipt for replayed handoffs.
    "CREATE TABLE IF NOT EXISTS crew_review_ci (
        claim_id    TEXT PRIMARY KEY REFERENCES crew_claims(id) ON DELETE CASCADE,
        intent      TEXT NOT NULL,
        report      TEXT NOT NULL DEFAULT '',
        next_check  INTEGER NOT NULL,
        review_task TEXT
    )",
    "CREATE INDEX IF NOT EXISTS crew_review_ci_due ON crew_review_ci(next_check)
       WHERE review_task IS NULL",

    "ALTER TABLE crew_queue ADD COLUMN task_id TEXT",
    "ALTER TABLE crew_queue ADD COLUMN delegate_draft TEXT",
    "ALTER TABLE crew_claims ADD COLUMN task_id TEXT",
    // Slices of one run can work the same stage side by side: a live claim
    // is unique per task, not per stage.
    "DROP INDEX IF EXISTS crew_claims_live",
    // One run can hand work straight to several mates (#919): a live direct
    // claim is unique per mate, not per run.
    "DROP INDEX IF EXISTS crew_claims_live_task",
    "CREATE UNIQUE INDEX IF NOT EXISTS crew_claims_live_slice
        ON crew_claims(workspace, run, stage,
                       COALESCE(task_id, CASE WHEN stage = 'direct' THEN mate_id ELSE '' END))
        WHERE state = 'claimed'",
    // "Always allow" rules a mate's ask wrote (core.rs, `answer`): a later
    // ask for the same mate, tool and folder resolves as allow with no
    // card, for every backend (issue #608). Only `Core::always_allow_folder`
    // writes a row here, and only for a known, specific-enough tool name
    // (Edit, Write, ...) with a real folder and no `reaches`.
    "CREATE TABLE IF NOT EXISTS permission_rules (
        mate_id     TEXT NOT NULL,
        tool_name   TEXT NOT NULL,
        folder      TEXT NOT NULL,
        created_at  INTEGER NOT NULL,
        PRIMARY KEY (mate_id, tool_name, folder)
    )",
    // The router chat (core/router_chat.rs, #574): one chat per workspace
    // between the owner and the router. `tasks` is a JSON array of the
    // tasks a router message queued.
    "CREATE TABLE IF NOT EXISTS router_chat (
        id          TEXT PRIMARY KEY,
        workspace   INTEGER NOT NULL,
        role        TEXT NOT NULL,
        text        TEXT NOT NULL,
        tasks       TEXT NOT NULL DEFAULT '[]',
        created_at  INTEGER NOT NULL
    )",
    "CREATE INDEX IF NOT EXISTS router_chat_ws ON router_chat(workspace, created_at)",
    "CREATE TABLE IF NOT EXISTS captain_coders (
        workspace INTEGER NOT NULL,
        mate_id   TEXT NOT NULL PRIMARY KEY,
        session   TEXT NOT NULL,
        repos     TEXT NOT NULL
    )",
    "CREATE TABLE IF NOT EXISTS captain_turns (
        turn      TEXT PRIMARY KEY,
        workspace INTEGER NOT NULL,
        mate_id   TEXT NOT NULL,
        card      TEXT NOT NULL UNIQUE
    )",
    "CREATE INDEX IF NOT EXISTS captain_turns_workspace ON captain_turns(workspace)",
    "ALTER TABLE router_chat ADD COLUMN kind TEXT NOT NULL DEFAULT 'text'",
    "ALTER TABLE router_chat ADD COLUMN run TEXT",
    "ALTER TABLE router_chat ADD COLUMN task_id TEXT",
    "ALTER TABLE router_chat ADD COLUMN state TEXT",
    "ALTER TABLE router_chat ADD COLUMN from_label TEXT",
    "ALTER TABLE router_chat ADD COLUMN to_label TEXT",
    "ALTER TABLE router_chat ADD COLUMN emitted INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE router_chat ADD COLUMN state_at INTEGER",
    "ALTER TABLE router_chat ADD COLUMN talk_id TEXT",
    // A relayed ask (#717): the asking mate, its options (JSON) and the
    // owner's answer.
    "ALTER TABLE router_chat ADD COLUMN ask_mate TEXT",
    "ALTER TABLE router_chat ADD COLUMN options TEXT",
    "ALTER TABLE router_chat ADD COLUMN answer TEXT",
    // A blocked-fanout card (#719): the waits last sent (JSON), to tell
    // when they changed.
    "ALTER TABLE router_chat ADD COLUMN waits TEXT",
    // What the owner attached to a say (#914): the resolved list (JSON).
    "ALTER TABLE router_chat ADD COLUMN attachments TEXT",
    // The same list on a task the router queued from that say; the mate
    // that takes the task gets it on the delivered message.
    "ALTER TABLE crew_tasks ADD COLUMN attachments TEXT",
    "CREATE INDEX IF NOT EXISTS router_chat_unsent ON router_chat(created_at) WHERE emitted = 0",
    // The model an ask (core/router.rs) picked for the mate it starts: a
    // routed message waiting for the router keeps it until it lands,
    // carried only to a mate the route creates; one it lands on instead
    // keeps its own model.
    "ALTER TABLE routes ADD COLUMN requested_model TEXT",
    // How the owner talks to a workspace (`ChatWith`, brief #644 R6):
    // `mates` or `router`; NULL reads as `mates`.
    "ALTER TABLE workspaces ADD COLUMN chat_with TEXT",
    // Crew map mode, pinned lines and scan triggers (#783): `map_mode` is
    // `auto`, `propose` or `manual` (NULL reads as `propose`); `map_pins` a
    // JSON list of line keys; `map_undo` the map text before the last auto
    // apply ('' when there was no file); `map_fp` the roster and repos the
    // last scan saw, `map_fp_new`/`map_fp_at` a change waiting to settle.
    "ALTER TABLE workspaces ADD COLUMN map_mode TEXT",
    "ALTER TABLE workspaces ADD COLUMN map_pins TEXT",
    "ALTER TABLE workspaces ADD COLUMN map_undo TEXT",
    "ALTER TABLE workspaces ADD COLUMN map_fp TEXT",
    "ALTER TABLE workspaces ADD COLUMN map_fp_new TEXT",
    "ALTER TABLE workspaces ADD COLUMN map_fp_at INTEGER",
    "ALTER TABLE workspaces ADD COLUMN map_scanned_at INTEGER",
    // The last weekly drift pass (core/crew_drift.rs, #786).
    "ALTER TABLE workspaces ADD COLUMN drift_at INTEGER",
    // The map a proposal card shows, kept until the owner answers it.
    "CREATE TABLE IF NOT EXISTS crew_map_proposals (
        card        TEXT PRIMARY KEY,
        workspace   INTEGER NOT NULL,
        text        TEXT NOT NULL,
        created_at  INTEGER NOT NULL
    )",
    // A bounce line's facts (`RouterBounce`, JSON): the stage the run left,
    // its rounds, the map's limit and what the sender said sending it back.
    "ALTER TABLE router_chat ADD COLUMN bounce TEXT",
    // Held runs: the owner paused one run from its bounce card. A held run
    // is handed to no mate, from its queue or by a handoff, until released.
    "CREATE TABLE IF NOT EXISTS crew_run_holds (
        workspace  INTEGER NOT NULL,
        run        TEXT NOT NULL,
        held_at    INTEGER NOT NULL,
        PRIMARY KEY (workspace, run)
    )",
    // Who last steered a mate's model, effort or mode (`owner` or `captain`),
    // when, and whether the owner pinned it (docs/CREW-STEERING.md).
    "ALTER TABLE mates ADD COLUMN steer_by TEXT",
    "ALTER TABLE mates ADD COLUMN steer_at INTEGER",
    "ALTER TABLE mates ADD COLUMN steer_pinned INTEGER NOT NULL DEFAULT 0",
    // A workspace's crew bounds (core/bounds.rs), as JSON (`Bounds`); NULL
    // is none. `previous` is what an undo puts back, `set_line` the router
    // chat line of the last set.
    "CREATE TABLE IF NOT EXISTS crew_bounds (
        workspace  INTEGER PRIMARY KEY,
        bounds     TEXT,
        previous   TEXT,
        can_undo   INTEGER NOT NULL DEFAULT 0,
        set_line   TEXT
    )",
    // A `bounds` card's or line's bounds, and a `steer` line's change (JSON).
    "ALTER TABLE router_chat ADD COLUMN bounds TEXT",
    "ALTER TABLE router_chat ADD COLUMN steer TEXT",
    // What a Captain rule already acted on (core/steer_rules.rs), such as a
    // bounce line it raised effort for, so it acts once.
    "CREATE TABLE IF NOT EXISTS captain_steers (
        cause    TEXT PRIMARY KEY,
        mate_id  TEXT NOT NULL,
        at       INTEGER NOT NULL
    )",
    // A mate's Captain changes and asks, read when its turn starts.
    "CREATE INDEX IF NOT EXISTS router_chat_mate ON router_chat(ask_mate, kind)
     WHERE ask_mate IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS router_chat_run ON router_chat(run, kind) WHERE run IS NOT NULL",
    // What a Captain reply points at (JSON `RouterRef`s): the attachments it
    // names. The mates that took its tasks are read from the claims.
    "ALTER TABLE router_chat ADD COLUMN refs TEXT",
    // A route change the owner asked Captain for (core/crew_map_route.rs):
    // the typed edit (JSON) and the map and pin revisions it was drafted
    // against, rechecked when the owner accepts the card.
    "ALTER TABLE crew_map_proposals ADD COLUMN route TEXT",
    "ALTER TABLE crew_map_proposals ADD COLUMN map_rev TEXT",
    "ALTER TABLE crew_map_proposals ADD COLUMN pins_rev TEXT",
    "ALTER TABLE crew_map_proposals ADD COLUMN base TEXT",
    // The before-image of an accepted route change, for its guarded undo.
    // `before_text` NULL is the default map (no file). `state` is
    // `applying`, `applied` or `undoing`, so a restart mid-write finishes
    // or rolls back from what is on disk.
    "CREATE TABLE IF NOT EXISTS crew_map_route_undo (
        workspace    INTEGER PRIMARY KEY,
        card         TEXT NOT NULL,
        state        TEXT NOT NULL,
        stage        TEXT NOT NULL,
        route        TEXT NOT NULL,
        before_text  TEXT,
        before_pins  TEXT NOT NULL,
        after_rev    TEXT NOT NULL,
        after_pins   TEXT NOT NULL,
        at           INTEGER NOT NULL
    )",
    // While a route change is `applying`, the applied row it replaces, as a
    // JSON object, so a failed or interrupted write keeps that one undoable.
    "ALTER TABLE crew_map_route_undo ADD COLUMN prev TEXT",
    // A claim that waits on something outside the mate (core/crew_waits.rs):
    // `owner`, `merge`, `ci`, `tasks` or `time`. It stays claimed, epoch and
    // session included, but no longer holds its mate. NULL is being worked on.
    "ALTER TABLE crew_claims ADD COLUMN wait_kind TEXT",
    "ALTER TABLE crew_claims ADD COLUMN wait_note TEXT",
    "ALTER TABLE crew_claims ADD COLUMN wait_since INTEGER",
    "ALTER TABLE crew_claims ADD COLUMN wait_until INTEGER",
    "ALTER TABLE crew_claims ADD COLUMN wait_needs TEXT",
    // The Captain as an agent (core/captain.rs): whether the map in use is
    // one it shaped, when it last tried to look by itself and last did, what
    // it was called in for, and the signals it was already told about.
    "ALTER TABLE workspaces ADD COLUMN map_by TEXT",
    "ALTER TABLE workspaces ADD COLUMN captain_at INTEGER",
    "ALTER TABLE workspaces ADD COLUMN captain_ok_at INTEGER",
    "ALTER TABLE workspaces ADD COLUMN captain_map_at INTEGER",
    "ALTER TABLE workspaces ADD COLUMN captain_due TEXT",
    "ALTER TABLE workspaces ADD COLUMN captain_seen TEXT",
    // Its map changes: the map each makes, whether the owner's message led
    // to it, and the chat card that tells what became of it.
    "CREATE TABLE IF NOT EXISTS captain_changes (
        id         TEXT PRIMARY KEY,
        workspace  INTEGER NOT NULL,
        at         INTEGER NOT NULL,
        asked      INTEGER NOT NULL,
        why        TEXT NOT NULL,
        after      TEXT NOT NULL,
        card       TEXT
    )",
    "CREATE INDEX IF NOT EXISTS captain_changes_at ON captain_changes(workspace, at)",
    // The mates it started (`started` 1) and closed (0), whether the owner's
    // message led to it, and the chat line that tells (core/captain_crew.rs).
    "CREATE TABLE IF NOT EXISTS captain_crew (
        id         TEXT PRIMARY KEY,
        workspace  INTEGER NOT NULL,
        at         INTEGER NOT NULL,
        asked      INTEGER NOT NULL,
        started    INTEGER NOT NULL,
        mate_id    TEXT NOT NULL,
        role       TEXT NOT NULL,
        line       TEXT NOT NULL
    )",
    "CREATE INDEX IF NOT EXISTS captain_crew_mate ON captain_crew(mate_id)",
    // What a claim's holder has actually done (core/crew_progress.rs): its
    // own tool steps rolled up, one row per claim, written only while `crew`
    // is on. `first_at` is when its first step landed, which is later than
    // the claim itself. The checks are the test, lint and build commands it
    // ran and how they exited.
    "CREATE TABLE IF NOT EXISTS crew_progress (
        claim          TEXT PRIMARY KEY,
        workspace      INTEGER NOT NULL,
        run            TEXT NOT NULL,
        mate_id        TEXT NOT NULL,
        first_at       INTEGER NOT NULL,
        last_at        INTEGER NOT NULL,
        steps          INTEGER NOT NULL DEFAULT 0,
        commands       INTEGER NOT NULL DEFAULT 0,
        edits          INTEGER NOT NULL DEFAULT 0,
        subagents      INTEGER NOT NULL DEFAULT 0,
        checks_passed  INTEGER NOT NULL DEFAULT 0,
        checks_failed  INTEGER NOT NULL DEFAULT 0,
        checks_ran     INTEGER NOT NULL DEFAULT 0,
        last_check     TEXT,
        last_check_at  INTEGER,
        last_line      TEXT
    )",
    "CREATE INDEX IF NOT EXISTS crew_progress_run ON crew_progress(run)",
    // How many tasks each mate may work on at once (core/second.rs); NULL is
    // one. A mate with `second` set works its `parent`'s stages beside it.
    "ALTER TABLE workspaces ADD COLUMN mate_tasks INTEGER",
    "ALTER TABLE mates ADD COLUMN second INTEGER NOT NULL DEFAULT 0",
    // The Prototypes board (core/prototypes.rs).
    "CREATE TABLE IF NOT EXISTS prototypes (
        id            TEXT PRIMARY KEY,
        workspace_id  INTEGER NOT NULL,
        title         TEXT NOT NULL,
        artifact_id   TEXT,
        x             REAL NOT NULL,
        y             REAL NOT NULL,
        w             INTEGER NOT NULL,
        h             INTEGER NOT NULL,
        created_at    INTEGER NOT NULL
    )",
    "CREATE TABLE IF NOT EXISTS prototype_runs (
        id            TEXT PRIMARY KEY,
        prototype_id  TEXT NOT NULL,
        model         TEXT NOT NULL,
        prompt        TEXT NOT NULL,
        base          INTEGER,
        state         TEXT NOT NULL,
        error         TEXT,
        version       INTEGER,
        created_at    INTEGER NOT NULL,
        ended_at      INTEGER
    )",
    "CREATE INDEX IF NOT EXISTS prototype_runs_by_prototype
        ON prototype_runs (prototype_id, created_at)",
    "CREATE TRIGGER IF NOT EXISTS prototype_runs_go_with_prototype
        AFTER DELETE ON prototypes
     BEGIN
        DELETE FROM prototype_runs WHERE prototype_id = OLD.id;
     END",
];

fn init(conn: &Connection) -> rusqlite::Result<()> {
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.execute_batch(SCHEMA)?;
    conn.execute_batch(ARTIFACT_COMMENTS)?;
    conn.execute_batch(RECALL)?;
    conn.execute_batch(MEMORY_PASSES)?;
    for m in MIGRATIONS {
        // "duplicate column" means it is already there.
        if let Err(e) = conn.execute(m, []) {
            if !e.to_string().contains("duplicate column") {
                return Err(e);
            }
        }
    }
    migrate_routines_workspace(conn)?;
    migrate_crew_cursors_session(conn)?;
    migrate_crew_default_on(conn)?;
    migrate_captain_coders(conn)?;
    conn.execute_batch(RECALL_STALE)?;
    crate::core::sessions::backfill(conn)
}

/// Keep the session and worktree binding of archived coders for historical
/// turns. A workspace can now provision a new coder after archiving one.
fn migrate_captain_coders(conn: &Connection) -> rusqlite::Result<()> {
    let legacy: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('captain_coders')
                       WHERE name = 'workspace' AND pk = 1)",
        [],
        |row| row.get(0),
    )?;
    if legacy {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(
            "ALTER TABLE captain_coders RENAME TO captain_coders_legacy;
             CREATE TABLE captain_coders (
                workspace INTEGER NOT NULL,
                mate_id TEXT NOT NULL PRIMARY KEY,
                session TEXT NOT NULL,
                repos TEXT NOT NULL
             );
             INSERT INTO captain_coders (workspace, mate_id, session, repos)
                SELECT workspace, mate_id, session, repos FROM captain_coders_legacy;
             DROP TABLE captain_coders_legacy;",
        )?;
        tx.commit()?;
    }
    conn.execute(
        "CREATE INDEX IF NOT EXISTS captain_coders_workspace ON captain_coders(workspace)",
        [],
    )?;
    Ok(())
}

/// Crew is on by default (#868). Once, every workspace whose flag was never
/// set, or was saved off without the owner ever switching it off (no
/// `crew_off_at`), goes on. An explicit off keeps its `crew_off_at` and stays.
pub(crate) fn migrate_crew_default_on(conn: &Connection) -> rusqlite::Result<()> {
    let done: bool = conn
        .query_row(
            "SELECT 1 FROM meta WHERE key = 'crew_default_on'",
            [],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if done {
        return Ok(());
    }
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "UPDATE workspaces SET crew = 1, crew_on_at = COALESCE(crew_on_at, strftime('%s','now') * 1000)
         WHERE crew IS NULL OR (crew = 0 AND crew_off_at IS NULL)",
        [],
    )?;
    tx.execute(
        "INSERT OR IGNORE INTO meta (key, value) VALUES ('crew_default_on', '1')",
        [],
    )?;
    tx.commit()
}

/// Cursors from before they were per session (#658) are keyed by (workspace,
/// mate) alone: the table is rebuilt with `session`, and each old row becomes
/// that mate's cursor in its default session (`''`). A table that already has
/// the column is left alone.
pub(crate) fn migrate_crew_cursors_session(conn: &Connection) -> rusqlite::Result<()> {
    let has = conn
        .prepare("PRAGMA table_info(crew_cursors)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|r| r.ok())
        .any(|name| name == "session");
    if has {
        return Ok(());
    }
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch(
        "CREATE TABLE crew_cursors_new (
             workspace   INTEGER NOT NULL,
             mate_id     TEXT NOT NULL,
             session     TEXT NOT NULL DEFAULT '',
             seq         INTEGER NOT NULL,
             updated_at  INTEGER NOT NULL,
             PRIMARY KEY (workspace, mate_id, session)
         );
         INSERT INTO crew_cursors_new (workspace, mate_id, session, seq, updated_at)
         SELECT workspace, mate_id, '', seq, updated_at FROM crew_cursors;
         DROP TABLE crew_cursors;
         ALTER TABLE crew_cursors_new RENAME TO crew_cursors;",
    )?;
    tx.commit()
}

/// Migrates unscoped routines (from before `routines.workspace` was NOT NULL):
/// each row with `workspace IS NULL` moves to the workspace of the
/// lowest-numbered open mate with its name, or workspace 1 when none is open.
/// The table is then rebuilt with `workspace INTEGER NOT NULL`. Idempotent: a
/// table whose `workspace` column is already `NOT NULL` is left alone.
pub(crate) fn migrate_routines_workspace(conn: &Connection) -> rusqlite::Result<()> {
    let not_null = conn
        .prepare("PRAGMA table_info(routines)")?
        .query_map([], |r| Ok((r.get::<_, String>(1)?, r.get::<_, i64>(3)?)))?
        .filter_map(|r| r.ok())
        .find(|(name, _)| name == "workspace")
        .is_some_and(|(_, nn)| nn != 0);
    if not_null {
        return Ok(());
    }
    let titled = conn
        .prepare("PRAGMA table_info(routines)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|r| r.ok())
        .any(|name| name == "title");
    if !titled {
        conn.execute("ALTER TABLE routines ADD COLUMN title TEXT", [])?;
    }
    for add in [
        "ALTER TABLE routines ADD COLUMN target TEXT NOT NULL DEFAULT 'mate'",
        "ALTER TABLE routines ADD COLUMN stage TEXT",
    ] {
        if let Err(e) = conn.execute(add, []) {
            if !e.to_string().contains("duplicate column") {
                return Err(e);
            }
        }
    }
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch(
        "UPDATE routines
         SET workspace = COALESCE(
             (SELECT workspace FROM mates
              WHERE closed_at IS NULL AND name = routines.mate
              ORDER BY number ASC
              LIMIT 1),
             1
         )
         WHERE workspace IS NULL;
         CREATE TABLE routines_new (
             id            TEXT PRIMARY KEY,
             mate          TEXT NOT NULL,
             profile       TEXT NOT NULL,
             workspace     INTEGER NOT NULL,
             schedule      TEXT NOT NULL,
             prompt        TEXT NOT NULL,
             enabled       INTEGER NOT NULL DEFAULT 1,
             created_at    INTEGER NOT NULL,
             next_run_at   INTEGER,
             last_run_at   INTEGER,
             last_result   TEXT,
             title         TEXT,
             target        TEXT NOT NULL DEFAULT 'mate',
             stage         TEXT
         );
         INSERT INTO routines_new (
             id, mate, profile, workspace, schedule, prompt, enabled,
             created_at, next_run_at, last_run_at, last_result, title, target, stage
         )
         SELECT
             id, mate, profile, workspace, schedule, prompt, enabled,
             created_at, next_run_at, last_run_at, last_result, title, target, stage
         FROM routines;
         DROP TABLE routines;
         ALTER TABLE routines_new RENAME TO routines;",
    )?;
    tx.commit()
}

#[cfg(test)]
mod claims_index_tests {
    use super::*;

    #[test]
    fn init_twice_keeps_two_live_claims_on_one_stage() {
        let conn = open_memory().unwrap();
        for task in ["t1", "t2"] {
            conn.execute(
                "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                    lease_until, claimed_at, renewed_at, from_id, from_label, task, handed_at, task_id)
                 VALUES (?1, 1, 'r', 'review', 'review', 'm', 'claimed', 1, 0, 0, 0, 'f', 'f', 'x', 0, ?1)",
                [task],
            )
            .unwrap();
        }
        // A second boot re-runs every migration over those rows.
        init(&conn).unwrap();
    }
}

#[cfg(test)]
mod captain_coder_tests {
    use super::*;

    #[test]
    fn legacy_workspace_binding_survives_migration_and_can_be_replaced() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE captain_coders (
                workspace INTEGER PRIMARY KEY,
                mate_id TEXT NOT NULL UNIQUE,
                session TEXT NOT NULL,
                repos TEXT NOT NULL
             );
             INSERT INTO captain_coders VALUES (1, 'old', 'old_session', '[]');",
        )
        .unwrap();

        init(&conn).unwrap();
        conn.execute(
            "INSERT INTO captain_coders VALUES (1, 'new', 'new_session', '[]')",
            [],
        )
        .unwrap();
        init(&conn).unwrap();
        let sessions: Vec<String> = conn
            .prepare("SELECT session FROM captain_coders WHERE workspace = 1 ORDER BY mate_id")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(sessions, ["new_session", "old_session"]);
    }
}
