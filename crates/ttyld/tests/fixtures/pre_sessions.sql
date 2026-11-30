-- The mates, messages and handoffs tables as they were before sessions
-- (docs/PROJECTS-PHASE-2.md, 2.1): the schema an existing database has
-- when it meets the sessions migration. `db::open` creates the rest.
CREATE TABLE mates (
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
    closed_at       INTEGER,
    workspace       INTEGER NOT NULL DEFAULT 1,
    model           TEXT,
    effort          TEXT,
    permission_mode TEXT,
    parent_id       TEXT,
    agent_type      TEXT,
    later_until     INTEGER
);
CREATE INDEX mates_open ON mates(closed_at);

CREATE TABLE messages (
    id                TEXT PRIMARY KEY,
    seq               INTEGER NOT NULL,
    mate_id           TEXT NOT NULL,
    role              TEXT NOT NULL,
    kind              TEXT NOT NULL DEFAULT 'chat',
    text              TEXT NOT NULL,
    grp               TEXT,
    recipients        TEXT,
    reply_to          TEXT,
    file_id           TEXT,
    created_at        INTEGER NOT NULL,
    delivered_at      INTEGER,
    answered_at       INTEGER,
    read              INTEGER NOT NULL DEFAULT 0,
    options           TEXT,
    routine_id        TEXT,
    speak             TEXT,
    from_label        TEXT,
    run               TEXT,
    search            TEXT,
    attachments       TEXT,
    hold_until        INTEGER,
    artifact_id       TEXT,
    artifact_version  INTEGER
);
CREATE INDEX messages_mate ON messages(mate_id, seq);

CREATE TABLE handoffs (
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
CREATE INDEX handoffs_run ON handoffs(run, created_at);
