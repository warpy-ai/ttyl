//! The Crew event log and its cursors (#559).

use super::*;

fn team_on(f: &Fixture, crew: bool) {
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO workspaces (n, context, updated_at, team, crew) VALUES (1, '', 0, 1, ?1)
             ON CONFLICT(n) DO UPDATE SET team = 1, crew = ?1",
            [crew],
        )
        .unwrap();
}

fn put(f: &Fixture, n: u32, kind: &str, at: i64) {
    let inner = f.core.lock();
    crate::core::crew_events::record(&inner.db, n, kind, None, None, "x");
    inner
        .db
        .execute(
            "UPDATE crew_events SET at = ?2 WHERE workspace = ?1
               AND seq = (SELECT last FROM crew_event_seq WHERE workspace = ?1)",
            params![n, at],
        )
        .unwrap();
}

fn kinds(f: &Fixture, mate: Option<&str>, after: Option<i64>) -> Vec<String> {
    f.core
        .crew_events(1, mate, after, 100)
        .unwrap()
        .events
        .into_iter()
        .map(|e| e.kind)
        .collect()
}

#[tokio::test]
async fn nothing_is_logged_while_crew_is_off() {
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let _eng = named(&f.core, "eng", None);
    let (pc, _rx) = connect(&f.core, &pm.id);
    team_on(&f, false);
    handoff(&f.core, &pm.id, pc, "eng", "LIN-1: one").unwrap();
    assert!(kinds(&f, None, None).is_empty());

    team_on(&f, true);
    handoff(&f.core, &pm.id, pc, "eng", "LIN-2: two").unwrap();
    let ev = f.core.crew_events(1, None, None, 100).unwrap();
    let h: Vec<_> = ev.events.iter().filter(|e| e.kind == "handoff").collect();
    assert_eq!(h.len(), 1, "{ev:?}");
    assert!(h[0].detail.contains("LIN-2"));
    assert_eq!(h[0].mate_id.as_deref(), Some(pm.id.as_str()));
    assert!(h[0].run.is_some());
    // Another workspace's log is its own.
    assert!(f
        .core
        .crew_events(2, None, None, 100)
        .unwrap()
        .events
        .is_empty());
}

#[tokio::test]
async fn a_cursor_belongs_to_the_mate_and_only_moves_forward() {
    let f = fixture();
    team_on(&f, true);
    for k in ["handoff", "reply", "merge"] {
        put(&f, 1, k, now_ms());
    }
    // Reading as a mate moves its cursor; a second read finds nothing new.
    assert_eq!(kinds(&f, Some("a"), None), ["handoff", "reply", "merge"]);
    assert!(kinds(&f, Some("a"), None).is_empty());
    // Another mate has its own place; a peek moves nobody.
    assert_eq!(kinds(&f, Some("b"), Some(1)), ["reply", "merge"]);
    assert_eq!(kinds(&f, Some("b"), None).len(), 3);
    put(&f, 1, "ask", now_ms());
    assert_eq!(kinds(&f, Some("a"), None), ["ask"]);
    // A page that is cut says so and resumes where it stopped.
    for _ in 0..5 {
        put(&f, 1, "status", now_ms());
    }
    let p = f.core.crew_events(1, Some("c"), None, 4).unwrap();
    assert!(p.more && p.events.len() == 4 && p.cursor == 4);
    let p = f.core.crew_events(1, Some("c"), None, 100).unwrap();
    assert!(!p.more && p.events.len() == 5);
}

#[tokio::test]
async fn retention_keeps_what_a_cursor_has_not_passed() {
    let f = fixture();
    team_on(&f, true);
    let now = now_ms();
    let old = now - crate::core::crew_events::KEEP_MS - 1000;
    put(&f, 1, "handoff", old);
    put(&f, 1, "reply", now);
    // Past 30 days it goes, read or not.
    put(&f, 1, "ask", now);
    assert_eq!(kinds(&f, None, None), ["reply", "ask"]);

    // Past 10,000 events only what every cursor has passed goes.
    f.core.crew_events(1, Some("slow"), None, 1).unwrap();
    {
        let inner = f.core.lock();
        inner
            .db
            .execute("UPDATE crew_event_seq SET last = last + 10000", [])
            .unwrap();
        // The next event is #10_004: floor 4 is beyond the slow cursor (2).
    }
    put(&f, 1, "status", now);
    let left: Vec<i64> = f
        .core
        .crew_events(1, None, None, 100)
        .unwrap()
        .events
        .into_iter()
        .map(|e| e.seq)
        .collect();
    assert_eq!(
        left,
        [3, 10004],
        "3 is the slow reader's next; 2 it has read"
    );
    // Once it reads on, the next write lets them go.
    f.core.crew_events(1, Some("slow"), None, 100).unwrap();
    put(&f, 1, "status", now);
    let left: Vec<i64> = f
        .core
        .crew_events(1, None, None, 100)
        .unwrap()
        .events
        .into_iter()
        .map(|e| e.seq)
        .collect();
    assert_eq!(left, [10004, 10005]);
}

#[tokio::test]
async fn each_session_of_a_mate_has_its_own_cursor() {
    let f = fixture();
    team_on(&f, true);
    for _ in 0..3 {
        put(&f, 1, "status", now_ms());
    }
    let read = |session: Option<&str>| {
        f.core
            .crew_events_in(1, Some("m"), session, None, 100)
            .unwrap()
            .events
            .len()
    };
    // Lane 1 reads and moves its cursor; lane 2 and the default still see all.
    assert_eq!(read(Some("s1")), 3);
    assert_eq!(read(Some("s1")), 0);
    assert_eq!(read(Some("s2")), 3);
    assert_eq!(read(None), 3);
    put(&f, 1, "ask", now_ms());
    assert_eq!(read(Some("s1")), 1);
    assert_eq!(read(None), 1);
}

#[test]
fn cursors_from_before_sessions_become_the_default_sessions() {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE crew_cursors (workspace INTEGER NOT NULL, mate_id TEXT NOT NULL,
             seq INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (workspace, mate_id));
         INSERT INTO crew_cursors VALUES (1, 'a', 7, 100);",
    )
    .unwrap();
    crate::db::migrate_crew_cursors_session(&conn).unwrap();
    // Again: nothing changes.
    crate::db::migrate_crew_cursors_session(&conn).unwrap();
    let row: (String, i64) = conn
        .query_row(
            "SELECT session, seq FROM crew_cursors WHERE workspace = 1 AND mate_id = 'a'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(row, (String::new(), 7));
}

#[tokio::test]
async fn an_abandoned_cursor_does_not_pin_retention() {
    let f = fixture();
    team_on(&f, true);
    let now = now_ms();
    put(&f, 1, "handoff", now);
    put(&f, 1, "reply", now);
    f.core
        .crew_events_in(1, Some("gone"), Some("s1"), None, 1)
        .unwrap();
    f.core.crew_events(1, Some("live"), None, 100).unwrap();
    {
        let inner = f.core.lock();
        // The session behind "gone" was last read past the retention window.
        inner
            .db
            .execute(
                "UPDATE crew_cursors SET updated_at = ?1 WHERE mate_id = 'gone'",
                [now - crate::core::crew_events::KEEP_MS - 1000],
            )
            .unwrap();
        inner
            .db
            .execute("UPDATE crew_event_seq SET last = last + 10000", [])
            .unwrap();
    }
    // "gone" sits at 1, "live" at 2. Only the live one counts, and the
    // write's prune drops the stale one.
    put(&f, 1, "status", now);
    let n: i64 = f
        .core
        .lock()
        .db
        .query_row("SELECT COUNT(*) FROM crew_cursors", [], |r| r.get(0))
        .unwrap();
    assert_eq!(n, 1);
    assert_eq!(kinds(&f, None, None), ["status"]);
}
