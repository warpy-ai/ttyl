//! The backlog: sessions an import made,
//! with no mate. Their history reaches no box, unread count, inbox or
//! search, recall finds them from `project` scope up, a put converges, and
//! a worker's ids land in the ledger.

use super::*;
use crate::core::backlog::{put, Entry, History, HistoryState, Put, Said};
use ttyl_api::api::{ImportedFrom, ResumeHistoryReason, ResumeOutlook, SessionView};
use ttyl_api::channel::RecallScope;

const DAY: i64 = 86_400_000;
const LAST: i64 = 1_763_000_000_000;

fn entry(native_id: &str, stamp: &str) -> Entry {
    Entry {
        workspace: 2,
        agent: "codex".into(),
        native_id: native_id.into(),
        carries: Vec::new(),
        folder: "/src/shop".into(),
        gone: false,
        title: "Login redirect loop".into(),
        source: format!("/home/me/.codex/sessions/rollout-{native_id}.jsonl"),
        stamp: stamp.into(),
        last_active: LAST,
    }
}

fn owner(text: &str, at: i64) -> Said {
    Said {
        owner: true,
        text: text.into(),
        at,
    }
}

fn agent(text: &str, at: i64) -> Said {
    Said {
        owner: false,
        text: text.into(),
        at,
    }
}

fn full(messages: Vec<Said>) -> History {
    History {
        messages,
        state: HistoryState::Full,
    }
}

/// The login conversation: two owner messages, two replies.
fn login() -> History {
    full(vec![
        owner(
            "the login redirect loops after the oauth callback",
            LAST - 3 * DAY,
        ),
        agent(
            "Found it.\nThe callback sets the cookie twice.",
            LAST - 3 * DAY + 1,
        ),
        owner("also check the logout path", LAST - DAY),
        agent("Fixed both paths in auth.ts\n\nTests pass.", LAST),
    ])
}

fn put_in(f: &Fixture, e: &Entry, h: &History) -> Put {
    put(&f.core.lock().db, e, h).unwrap()
}

fn session_of(f: &Fixture, native_id: &str) -> Option<String> {
    f.core
        .lock()
        .db
        .query_row(
            "SELECT session_id FROM imports WHERE agent = 'codex' AND native_id = ?1",
            [native_id],
            |r| r.get(0),
        )
        .optional()
        .unwrap()
}

fn backlog_view(f: &Fixture, id: &str) -> SessionView {
    f.core
        .workspace_sessions(2, None, 100)
        .unwrap()
        .into_iter()
        .find(|s| s.id == id)
        .unwrap()
}

/// A session's history: who said it, its `seq` and its text, in order.
fn history(f: &Fixture, id: &str) -> Vec<(String, String, i64, String)> {
    f.core
        .lock()
        .db
        .prepare("SELECT mate_id, role, seq, text FROM messages WHERE session_id = ?1 ORDER BY seq")
        .unwrap()
        .query_map([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn texts(f: &Fixture, id: &str) -> Vec<String> {
    history(f, id).into_iter().map(|h| h.3).collect()
}

fn count(f: &Fixture, sql: &str) -> i64 {
    f.core.lock().db.query_row(sql, [], |r| r.get(0)).unwrap()
}

fn recall(f: &Fixture, mate: &str, conn: u64, query: &str, scope: RecallScope) -> String {
    match f.core.channel_frame(
        mate,
        conn,
        ChannelFrame::Recall {
            req: 3,
            query: query.into(),
            scope,
        },
    ) {
        Some(DaemonFrame::Answer { text, .. }) => text,
        other => panic!("no answer: {other:?}"),
    }
}

/// Every mate's box, unread count and inbox group, and the inbox's Settled
/// sessions.
fn what_the_owner_sees(f: &Fixture) -> String {
    let mut out = String::new();
    for m in f.core.list() {
        let said: Vec<String> = f
            .core
            .messages(&m.id, None, 500)
            .unwrap()
            .into_iter()
            .map(|m| m.text)
            .collect();
        let sessions: Vec<String> = f
            .core
            .mate_sessions(&m.id)
            .unwrap()
            .into_iter()
            .map(|s| s.id)
            .collect();
        out += &format!(
            "{} unread {} {:?} {said:?} {sessions:?}\n",
            m.id, m.unread, m.attention
        );
    }
    let settled: Vec<String> = f
        .core
        .settled_sessions()
        .unwrap()
        .into_iter()
        .map(|s| s.id)
        .collect();
    out + &format!("settled {settled:?}")
}

#[tokio::test]
async fn a_backlog_session_has_no_mate_and_its_history_reaches_no_box() {
    let f = fixture();
    let pm = in_ws(&f.core, "pm", None, 2);
    let (pc, _prx) = connect(&f.core, &pm.id);
    f.core
        .send(to(&[&pm.id], "draft the release notes"))
        .unwrap();
    reply(&f.core, &pm.id, pc, "Drafted.");
    let before = what_the_owner_sees(&f);

    assert_eq!(put_in(&f, &entry("th_1", "10:1:2:3"), &login()), Put::New);
    let id = session_of(&f, "th_1").unwrap();

    // Nobody's box, unread count, inbox group or session list changed.
    assert_eq!(what_the_owner_sees(&f), before);
    // Nor what a mate searches as its own.
    let mine = recall(&f, &pm.id, pc, "oauth callback", RecallScope::Mine);
    assert!(mine.starts_with("Nothing in"), "{mine}");

    // The project lists it, with where it came from.
    let s = backlog_view(&f, &id);
    assert_eq!(s.state, SessionState::Backlog);
    assert_eq!(s.mate_id, None);
    assert_eq!(s.agent, "codex");
    assert_eq!(s.title, "Login redirect loop");
    assert_eq!(s.updated_at, LAST);
    assert_eq!(
        s.outcome.as_deref(),
        Some("Fixed both paths in auth.ts"),
        "the first line of the last agent reply"
    );
    assert_eq!(
        s.last_message.as_deref(),
        Some("Fixed both paths in auth.ts\n\nTests pass.")
    );
    assert_eq!(
        s.imported,
        Some(ImportedFrom {
            agent: "codex".into(),
            folder: "/src/shop".into(),
            last_active: LAST,
            gone: false,
            kept: true,
            untouched: true,
            resume: ResumeOutlook::Native,
        })
    );
    // ttyl's own sessions carry no `imported`.
    let own = f.core.mate_sessions(&pm.id).unwrap();
    assert!(own.iter().all(|s| s.imported.is_none()));

    // The history is nobody's, numbered within the session, and stored
    // delivered, answered and read, so nothing takes it for new work.
    assert_eq!(
        history(&f, &id),
        vec![
            (
                "".into(),
                "user".into(),
                1,
                "the login redirect loops after the oauth callback".into()
            ),
            (
                "".into(),
                "mate".into(),
                2,
                "Found it.\nThe callback sets the cookie twice.".into()
            ),
            (
                "".into(),
                "user".into(),
                3,
                "also check the logout path".into()
            ),
            (
                "".into(),
                "mate".into(),
                4,
                "Fixed both paths in auth.ts\n\nTests pass.".into()
            ),
        ]
    );
    assert_eq!(
        count(
            &f,
            "SELECT count(*) FROM messages WHERE mate_id = '' AND (read = 0
                 OR role = 'user' AND (delivered_at IS NOT created_at OR answered_at IS NOT created_at))"
        ),
        0
    );
    let row: (Option<String>, String, Option<String>) = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT native_id, cwd, run_id FROM sessions WHERE id = ?1",
            [&id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(row, (Some("th_1".into()), "/src/shop".into(), None));
    // Nobody has it to reassign: picking it up is another step.
    assert!(matches!(
        f.core.reassign_session(&id, &pm.id),
        Err(CoreError::Conflict(why)) if why.contains("backlog")
    ));
}

#[tokio::test]
async fn a_put_converges_and_a_mate_keeps_what_it_took() {
    let f = fixture();
    let eng = in_ws(&f.core, "eng", None, 2);
    let e = entry("th_2", "10:1:2:3");
    assert_eq!(put_in(&f, &e, &login()), Put::New);
    let id = session_of(&f, "th_2").unwrap();
    let rows = |f: &Fixture| {
        f.core
            .lock()
            .db
            .query_row(
                "SELECT (SELECT count(*) FROM sessions), (SELECT count(*) FROM messages),
                        (SELECT count(*) FROM imports),
                        (SELECT group_concat(id) FROM messages WHERE session_id = ?1)",
                [&id],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                },
            )
            .unwrap()
    };
    let first = rows(&f);

    // The same stamp changes nothing, even with another history in hand.
    assert_eq!(put_in(&f, &e, &login()), Put::Unchanged);
    assert_eq!(
        put_in(&f, &e, &full(vec![owner("something else", LAST)])),
        Put::Unchanged
    );
    assert_eq!(rows(&f), first);

    // A changed transcript replaces the title, outcome and history.
    let mut changed = entry("th_2", "20:5:2:3");
    changed.title = "Login and logout redirects".into();
    changed.last_active = LAST + DAY;
    let mut longer = login().messages;
    longer.push(owner("and the remember-me cookie", LAST + DAY - 1));
    longer.push(agent("Done: it now expires in 30 days.", LAST + DAY));
    assert_eq!(put_in(&f, &changed, &full(longer)), Put::Refreshed);
    let s = backlog_view(&f, &id);
    assert_eq!(s.title, "Login and logout redirects");
    assert_eq!(
        s.outcome.as_deref(),
        Some("Done: it now expires in 30 days.")
    );
    assert_eq!(s.updated_at, LAST + DAY);
    assert_eq!(s.imported.unwrap().last_active, LAST + DAY);
    assert_eq!(texts(&f, &id).len(), 6);
    assert_eq!(
        count(&f, "SELECT count(*) FROM sessions"),
        first.0,
        "still one session"
    );

    // Once a mate has it, nothing changes it again.
    f.core
        .lock()
        .db
        .execute(
            "UPDATE sessions SET mate_id = ?2, state = 'waiting' WHERE id = ?1",
            params![id, eng.id],
        )
        .unwrap();
    let kept = texts(&f, &id);
    let mut later = entry("th_2", "30:9:2:3");
    later.title = "Something new".into();
    assert_eq!(
        put_in(&f, &later, &full(vec![owner("start over", LAST + 2 * DAY)])),
        Put::Taken
    );
    assert_eq!(texts(&f, &id), kept);
    let taken: (String, String) = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT s.title, i.stamp FROM sessions s JOIN imports i ON i.session_id = s.id
             WHERE s.id = ?1",
            [&id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        taken,
        ("Login and logout redirects".into(), "20:5:2:3".into())
    );
}

#[tokio::test]
async fn the_import_outlook_reports_a_removed_folder_and_a_carried_conversation() {
    let f = fixture();
    let mut gone = entry("gone", "1");
    gone.gone = true;
    put_in(&f, &gone, &login());
    let id = session_of(&f, "gone").unwrap();
    let imported = backlog_view(&f, &id).imported.unwrap();
    assert!(imported.gone && imported.kept && imported.untouched);
    assert_eq!(
        imported.resume,
        ResumeOutlook::History {
            why: ResumeHistoryReason::FolderGone
        }
    );

    put_in(&f, &entry("original", "1"), &login());
    let id = session_of(&f, "original").unwrap();
    f.core
        .lock()
        .db
        .execute(
            "UPDATE sessions SET native_id = 'carried' WHERE id = ?1",
            [&id],
        )
        .unwrap();
    let imported = backlog_view(&f, &id).imported.unwrap();
    assert!(!imported.gone && imported.kept && !imported.untouched);
    assert_eq!(
        imported.resume,
        ResumeOutlook::History {
            why: ResumeHistoryReason::CarriedOn
        }
    );
}

#[tokio::test]
async fn a_pending_history_is_filled_by_the_next_load_and_never_wipes_one() {
    let f = fixture();
    let mut e = entry("ses_acp", "1764000000000");
    e.agent = "antigravity".into();
    e.source = "acp".into();
    let pending = History {
        messages: vec![],
        state: HistoryState::Pending,
    };
    assert_eq!(put(&f.core.lock().db, &e, &pending).unwrap(), Put::New);
    // Loaded at the next import, with the same stamp.
    assert_eq!(
        put(&f.core.lock().db, &e, &login()).unwrap(),
        Put::Refreshed
    );
    // A load that fails again, on a changed stamp, keeps what was loaded.
    let mut moved = e.clone();
    moved.stamp = "1764000099999".into();
    assert_eq!(
        put(&f.core.lock().db, &moved, &pending).unwrap(),
        Put::Unchanged
    );
    let (stamp, state, messages): (String, String, i64) = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT i.stamp, i.history, (SELECT count(*) FROM messages m
                                         WHERE m.session_id = i.session_id)
             FROM imports i WHERE i.native_id = 'ses_acp'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(
        (stamp.as_str(), state.as_str(), messages),
        ("1764000000000", "full", 4)
    );
}

#[tokio::test]
async fn a_crash_between_two_puts_leaves_whole_sessions_only() {
    let f = fixture();
    assert_eq!(put_in(&f, &entry("th_a", "1:1:1:1"), &login()), Put::New);
    // The process dies while it writes the second session's history.
    let mut doomed = login().messages;
    doomed.insert(2, owner("crash here", LAST - 2 * DAY));
    f.core
        .lock()
        .db
        .execute_batch(
            "CREATE TEMP TRIGGER crash BEFORE INSERT ON messages WHEN new.text = 'crash here'
             BEGIN SELECT RAISE(ABORT, 'crashed'); END",
        )
        .unwrap();
    let crashed = put(&f.core.lock().db, &entry("th_b", "2:2:2:2"), &full(doomed));
    assert!(crashed.is_err());
    f.core
        .lock()
        .db
        .execute_batch("DROP TRIGGER crash")
        .unwrap();
    // The first is whole, and the second left nothing behind.
    let a = session_of(&f, "th_a").unwrap();
    assert_eq!(texts(&f, &a).len(), 4);
    assert_eq!(session_of(&f, "th_b"), None);
    assert_eq!(count(&f, "SELECT count(*) FROM sessions"), 1);
    assert_eq!(count(&f, "SELECT count(*) FROM messages"), 4);
    // The next import puts it in whole.
    assert_eq!(put_in(&f, &entry("th_b", "2:2:2:2"), &login()), Put::New);
    let b = session_of(&f, "th_b").unwrap();
    assert_eq!(texts(&f, &b).len(), 4);
}

#[tokio::test]
async fn recall_finds_a_backlog_session_from_project_scope_up() {
    use crate::core::recall::{backlog_hits, project_hits, BacklogHit};
    let f = fixture();
    let pm = in_ws(&f.core, "pm", None, 2);
    let eng = in_ws(&f.core, "eng", None, 2);
    let away = in_ws(&f.core, "ops", None, 3);
    let (pc, _p) = connect(&f.core, &pm.id);
    let (ac, _a) = connect(&f.core, &away.id);
    put_in(&f, &entry("th_r", "1:1:1:1"), &login());
    let id = session_of(&f, "th_r").unwrap();
    // A conversation with no owner message gets no row.
    let mut quiet = entry("th_quiet", "1:1:1:1");
    quiet.title = "oauth notes".into();
    put_in(
        &f,
        &quiet,
        &History {
            messages: vec![],
            state: HistoryState::Pending,
        },
    );

    let date = chrono::DateTime::from_timestamp_millis(LAST - DAY)
        .unwrap()
        .with_timezone(&chrono::Local)
        .format("%Y-%m-%d");
    let line = format!("- backlog session (from Codex): “Login redirect loop” ({date}, {id})");
    for scope in [RecallScope::Project, RecallScope::Team] {
        let found = recall(&f, &pm.id, pc, "oauth", scope);
        assert!(found.contains(&line), "{scope:?}: {found}");
        assert!(
            found.contains("oauth callback"),
            "the first request: {found}"
        );
        assert!(!found.contains("oauth notes"), "{found}");
    }
    let mine = recall(&f, &pm.id, pc, "oauth", RecallScope::Mine);
    assert!(mine.starts_with("Nothing in"), "{mine}");
    // Another project's mate never sees it.
    let elsewhere = recall(&f, &away.id, ac, "oauth", RecallScope::Team);
    assert!(elsewhere.starts_with("Nothing in"), "{elsewhere}");

    // The router reads it as a backlog session, not as the project's memory.
    let roster = [pm.id.clone(), eng.id.clone()];
    assert_eq!(
        backlog_hits(&f.core.lock().db, 2, "callback", 3).unwrap(),
        vec![BacklogHit {
            session: id.clone(),
            title: "Login redirect loop".into(),
            agent: "codex".into(),
            last_active: LAST,
        }]
    );
    assert!(project_hits(&f.core.lock().db, 2, &roster, "callback", 5)
        .unwrap()
        .is_empty());
    assert!(backlog_hits(&f.core.lock().db, 3, "callback", 3)
        .unwrap()
        .is_empty());
    // Its later owner messages wait for a mate: title, outcome and first
    // request name it.
    let later = recall(&f, &pm.id, pc, "logout", RecallScope::Team);
    assert!(later.starts_with("Nothing in"), "{later}");

    // Once a mate has it, its row is the mate's, later messages and all.
    f.core
        .lock()
        .db
        .execute(
            "UPDATE sessions SET mate_id = ?2, state = 'waiting' WHERE id = ?1",
            params![id, eng.id],
        )
        .unwrap();
    let found = recall(&f, &pm.id, pc, "logout", RecallScope::Team);
    assert!(
        found.contains("- eng's session “Login redirect loop”"),
        "{found}"
    );
}

#[tokio::test]
async fn a_session_with_no_mate_outside_the_backlog_has_no_row() {
    let f = fixture();
    let pm = in_ws(&f.core, "pm", None, 2);
    let (pc, _p) = connect(&f.core, &pm.id);
    put_in(&f, &entry("th_x", "1:1:1:1"), &login());
    let id = session_of(&f, "th_x").unwrap();
    assert!(recall(&f, &pm.id, pc, "oauth", RecallScope::Project).contains(&id));
    f.core
        .lock()
        .db
        .execute(
            "UPDATE sessions SET state = 'archived' WHERE id = ?1",
            [&id],
        )
        .unwrap();
    assert!(!recall(&f, &pm.id, pc, "oauth", RecallScope::Team).contains(&id));
}

#[tokio::test]
async fn a_workers_ids_land_in_the_ledger_once() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let frame = |agent: &str, id: &str| ChannelFrame::NativeId {
        req: 5,
        agent: agent.into(),
        id: id.into(),
    };
    for (agent, id) in [
        ("claude", "6f1c2a7e-4d1b-4c55-9a7a-1f2e3d4c5b6a"),
        ("claude", "6f1c2a7e-4d1b-4c55-9a7a-1f2e3d4c5b6a"),
        ("codex", "th_9"),
    ] {
        assert!(matches!(
            f.core.channel_frame(&a.id, conn, frame(agent, id)),
            Some(DaemonFrame::Ack { ok: true, .. })
        ));
    }
    assert_eq!(
        table(
            &f.core.lock().db,
            "SELECT agent || ' ' || native_id FROM native_ids ORDER BY agent"
        ),
        vec![
            "claude 6f1c2a7e-4d1b-4c55-9a7a-1f2e3d4c5b6a".to_owned(),
            "codex th_9".to_owned()
        ]
    );
    for (agent, id) in [("", "x"), ("codex", ""), ("codex", "a\nb")] {
        assert!(matches!(
            f.core.channel_frame(&a.id, conn, frame(agent, id)),
            Some(DaemonFrame::Ack { ok: false, .. })
        ));
    }
    assert_eq!(count(&f, "SELECT count(*) FROM native_ids"), 2);
}
