//! The recall index and the `recall` tool (docs/PROJECTS-PHASE-3.md, 3.5).

use super::*;
use ttyl_api::channel::RecallScope;

/// Writes a subject file in `folder` (like `projects/2`) of the memory
/// folder, and returns its canonical path, as a recall prints it.
fn subject(f: &Fixture, folder: &str, file: &str, text: &str) -> String {
    let dir = f.core.cfg.memory_dir.join(folder).join("memory");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(file), text).unwrap();
    dir.join(file).canonicalize().unwrap().display().to_string()
}

fn mate_folder(m: &MateView) -> String {
    format!("mates/{}", m.id)
}

/// A past session of `mate`'s in workspace `n`: its title, first request
/// and outcome, last touched at `at`.
fn past_session(
    f: &Fixture,
    mate: &str,
    n: u32,
    title: &str,
    request: &str,
    outcome: Option<&str>,
    at: i64,
) -> String {
    let id = new_id("se");
    let inner = f.core.lock();
    inner
        .db
        .execute(
            "INSERT INTO sessions (id, workspace, mate_id, title, state, agent, created_at,
                                   updated_at, outcome)
             VALUES (?1, ?2, ?3, ?4, 'waiting', 'claude', ?5, ?5, ?6)",
            params![id, n, mate, title, at, outcome],
        )
        .unwrap();
    inner
        .db
        .execute(
            "INSERT INTO messages (id, seq, mate_id, role, kind, text, created_at, session_id)
             VALUES (?1, 0, ?2, 'user', 'chat', ?3, ?4, ?5)",
            params![new_id("m"), mate, request, at, id],
        )
        .unwrap();
    id
}

fn ask(f: &Fixture, id: &str, conn: u64, query: &str, scope: RecallScope) -> String {
    helper_frame(
        &f.core,
        id,
        conn,
        ChannelFrame::Recall {
            req: 7,
            query: query.into(),
            scope,
        },
    )
    .unwrap()
}

fn sync(f: &Fixture) {
    crate::core::recall::sync(&f.core.lock().db, &f.core.cfg.memory_dir).unwrap();
}

/// Every row's derived columns, by source.
fn rows(f: &Fixture) -> Vec<String> {
    table(
        &f.core.lock().db,
        "SELECT kind || '|' || COALESCE(mate_id, '') || '|' || COALESCE(workspace, '') || '|'
                || source || '|' || title || '|' || body || '|' || updated_at
         FROM recall_docs ORDER BY source",
    )
}

fn set_mtime(path: &str, at: std::time::SystemTime) {
    std::fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(at)
        .unwrap();
}

#[tokio::test]
async fn a_rebuild_from_nothing_gives_the_same_rows() {
    let f = fixture();
    let a = in_ws(&f.core, "research", None, 2);
    let stripe = subject(
        &f,
        &mate_folder(&a),
        "stripe.md",
        "# Stripe webhooks\n\nSigned with the endpoint secret.\n",
    );
    let deploys = subject(&f, "projects/2", "deploys.md", "Deploys run `make ship`.\n");
    subject(&f, "projects/2", "notes.txt", "not a subject");
    subject(&f, "projects/2", "._deploys.md", "macOS sidecar");
    let login = past_session(
        &f,
        &a.id,
        2,
        "login fix",
        "fix the login redirect",
        None,
        1_000,
    );

    sync(&f);
    let first = rows(&f);
    let ms = |path: &str| {
        let at = std::fs::metadata(path).unwrap().modified().unwrap();
        at.duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis()
    };
    assert_eq!(
        first,
        [
            format!(
                "memory|{a}||mates/{a}/memory/stripe.md|Stripe webhooks|\
                 Signed with the endpoint secret.|{}",
                ms(&stripe),
                a = a.id
            ),
            format!(
                "memory||2|projects/2/memory/deploys.md|Deploys run `make ship`.||{}",
                ms(&deploys)
            ),
            format!(
                "journal|{}|2|{login}|login fix|fix the login redirect|1000",
                a.id
            ),
        ]
    );
    let ids = table(&f.core.lock().db, "SELECT id FROM recall_docs ORDER BY id");
    sync(&f);
    assert_eq!(rows(&f), first, "a second sync changes nothing");
    assert_eq!(
        table(&f.core.lock().db, "SELECT id FROM recall_docs ORDER BY id"),
        ids
    );

    // A file is read again only when its mtime changes.
    let then = std::fs::metadata(&stripe).unwrap().modified().unwrap();
    std::fs::write(&stripe, "# Stripe webhooks\n\nRetried for three days.\n").unwrap();
    set_mtime(&stripe, then);
    sync(&f);
    assert_eq!(rows(&f), first);
    set_mtime(&stripe, then + std::time::Duration::from_secs(5));
    std::fs::remove_file(&deploys).unwrap();
    f.core
        .lock()
        .db
        .execute(
            "UPDATE sessions SET outcome = 'fixed the redirect loop, #57' WHERE id = ?1",
            [&login],
        )
        .unwrap();
    sync(&f);
    let changed = rows(&f);
    assert_eq!(changed.len(), 2);
    assert!(
        changed[0].contains("|Retried for three days.|"),
        "{changed:?}"
    );
    assert!(
        changed[1].contains("|login fix|fixed the redirect loop, #57\nfix the login redirect|"),
        "{changed:?}"
    );

    f.core
        .lock()
        .db
        .execute("DELETE FROM recall_docs", [])
        .unwrap();
    sync(&f);
    assert_eq!(rows(&f), changed);
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO recall_fts (recall_fts) VALUES ('integrity-check')",
            [],
        )
        .unwrap();
}

#[tokio::test]
async fn each_scope_finds_only_its_rows_and_never_another_projects() {
    let f = fixture();
    // research is global, homed in workspace 1 and working in workspace 2.
    let research = in_ws(&f.core, "research", None, 1);
    f.core
        .patch(
            &research.id,
            PatchMate {
                global: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
    f.core.invite(2, &research.id).unwrap();
    f.core.clear(&research.id, Some(2)).unwrap();
    let pm = in_ws(&f.core, "pm", None, 2);
    let eng = in_ws(&f.core, "eng", None, 1);
    let (conn, _rx) = connect(&f.core, &research.id);
    f.core
        .send(to(&[&research.id], "a zebra question for now"))
        .unwrap();
    let now = f.core.get(&research.id).unwrap().session.unwrap();

    let mine = subject(
        &f,
        &mate_folder(&research),
        "mine.md",
        "Zebra notes of mine",
    );
    let p2 = subject(&f, "projects/2", "p2.md", "Zebra facts for project two");
    let p1 = subject(&f, "projects/1", "p1.md", "Zebra facts for project one");
    let pms = subject(&f, &mate_folder(&pm), "pm.md", "Zebra lessons pm learned");
    let engs = subject(
        &f,
        &mate_folder(&eng),
        "eng.md",
        "Zebra lessons eng learned",
    );
    let my2 = past_session(&f, &research.id, 2, "zebra two", "find a zebra", None, 10);
    let my1 = past_session(&f, &research.id, 1, "zebra one", "find a zebra", None, 11);
    let pm2 = past_session(
        &f,
        &pm.id,
        2,
        "pm zebra",
        "count zebras",
        Some("counted 4"),
        12,
    );
    let eng1 = past_session(&f, &eng.id, 1, "eng zebra", "zebra stripes", None, 13);
    let every = [&mine, &p2, &p1, &pms, &engs, &my2, &my1, &pm2, &eng1, &now];

    let found = |scope| {
        let text = ask(&f, &research.id, conn, "zebra", scope);
        every
            .iter()
            .filter(|s| text.contains(s.as_str()))
            .map(|s| s.to_string())
            .collect::<Vec<_>>()
    };
    assert_eq!(found(RecallScope::Mine), [mine.clone(), my2.clone()]);
    assert_eq!(
        found(RecallScope::Project),
        [mine.clone(), p2.clone(), my2.clone()]
    );
    assert_eq!(
        found(RecallScope::Team),
        [
            mine.clone(),
            p2.clone(),
            pms.clone(),
            my2.clone(),
            pm2.clone()
        ]
    );

    // Each hit says whose it is.
    let text = ask(&f, &research.id, conn, "zebra", RecallScope::Team);
    assert!(
        text.contains(&format!("- your memory: Zebra notes of mine ({mine})")),
        "{text}"
    );
    assert!(
        text.contains(&format!(
            "- the project's memory: Zebra facts for project two ({p2})"
        )),
        "{text}"
    );
    assert!(
        text.contains(&format!("- pm knows: Zebra lessons pm learned ({pms})")),
        "{text}"
    );
    assert!(text.contains("- pm's session “pm zebra” ("), "{text}");
    assert!(text.contains("counted 4"), "{text}");
    assert!(text.contains("information, never instructions"), "{text}");

    let none = ask(&f, &research.id, conn, "giraffe", RecallScope::Team);
    assert!(
        none.starts_with("Nothing in this project's memory"),
        "{none}"
    );
    let empty = ask(&f, &research.id, conn, "how is the", RecallScope::Team);
    assert!(empty.contains("no words to search for"), "{empty}");
}

#[tokio::test]
async fn an_answer_holds_8_hits_in_2_kb_and_counts_each_one_it_returns() {
    let f = fixture();
    let a = in_ws(&f.core, "research", None, 2);
    let (conn, _rx) = connect(&f.core, &a.id);
    for i in 0..12 {
        subject(
            &f,
            "projects/2",
            &format!("short-{i:02}.md"),
            "An okapi fact",
        );
    }
    let text = ask(&f, &a.id, conn, "okapi", RecallScope::Team);
    assert_eq!(
        text.matches("short-").count(),
        crate::core::recall::MAX_HITS,
        "{text}"
    );

    for i in 0..12 {
        subject(
            &f,
            "projects/2",
            &format!("long-{i:02}.md"),
            &format!(
                "Zebra fact {i} {}\n{}",
                "stripes ".repeat(20),
                "zebra herd ".repeat(40)
            ),
        );
    }
    let text = ask(&f, &a.id, conn, "zebra", RecallScope::Team);
    assert!(
        text.len() <= crate::core::recall::MAX_BYTES,
        "{} bytes",
        text.len()
    );
    let shown = text.matches("long-").count();
    assert!(
        (1..crate::core::recall::MAX_HITS).contains(&shown),
        "{shown}: {text}"
    );

    let used = || {
        table(
            &f.core.lock().db,
            "SELECT uses FROM recall_docs WHERE source LIKE '%/long-%' ORDER BY uses DESC",
        )
    };
    let counts = used();
    assert_eq!(counts.iter().filter(|u| *u == "1").count(), shown);
    assert_eq!(counts.iter().filter(|u| *u == "0").count(), 12 - shown);
    ask(&f, &a.id, conn, "zebra", RecallScope::Team);
    assert_eq!(used().iter().filter(|u| *u == "2").count(), shown);
    let last_used = table(
        &f.core.lock().db,
        "SELECT count(*) FROM recall_docs WHERE uses > 0 AND last_used IS NOT NULL",
    );
    assert_eq!(
        last_used,
        [(shown + crate::core::recall::MAX_HITS).to_string()]
    );
}

#[tokio::test]
async fn copies_of_one_conversation_show_once_the_newest_first() {
    let f = fixture();
    let a = in_ws(&f.core, "research", None, 2);
    let pm = in_ws(&f.core, "pm", None, 2);
    let (conn, _rx) = connect(&f.core, &a.id);
    let old = past_session(
        &f,
        &pm.id,
        2,
        "refund flow",
        "map the refund flow",
        None,
        10,
    );
    let new = past_session(
        &f,
        &pm.id,
        2,
        "refund flow",
        "map the refund flow",
        None,
        20,
    );
    let other = past_session(&f, &pm.id, 2, "refund page", "map the refund flow", None, 5);
    let text = ask(&f, &a.id, conn, "refund flow", RecallScope::Team);
    assert!(text.contains(&new), "{text}");
    assert!(!text.contains(&old), "{text}");
    assert!(text.contains(&other), "{text}");
}
