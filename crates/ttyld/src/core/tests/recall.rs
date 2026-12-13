//! The recall index, the `recall` tool and "See also"
//! (docs/PROJECTS-PHASE-3.md, 3.5).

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

/// Rebuilds the index from nothing: no rows, and no mark of the query the
/// session rows came from.
fn rebuild(f: &Fixture) {
    f.core
        .lock()
        .db
        .execute_batch("DELETE FROM recall_docs; DELETE FROM meta WHERE key = 'recall_sessions'")
        .unwrap();
    sync(f);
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

    rebuild(&f);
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

/// The index part of a mate's memory `CLAUDE.md`.
fn mate_index(f: &Fixture, m: &MateView) -> String {
    let text =
        std::fs::read_to_string(f.core.cfg.memory_dir.join(mate_folder(m)).join("CLAUDE.md"))
            .unwrap();
    let index = text.split("## Index\n\n").nth(1).unwrap();
    index.split("\n@JOURNAL.md").next().unwrap().to_owned()
}

/// One session of `m`'s in which it files `files` (name, text, seconds
/// from now for its mtime), then a clear and its wrap-up.
fn session_filing(
    f: &Fixture,
    m: &MateView,
    conn: u64,
    rx: &mut mpsc::UnboundedReceiver<DaemonFrame>,
    files: &[(&str, &str, u64)],
) {
    f.core.send(to(&[&m.id], "how does billing work?")).unwrap();
    let now = std::time::SystemTime::now();
    for (file, text, later) in files {
        let path = subject(f, &mate_folder(m), file, text);
        set_mtime(&path, now + std::time::Duration::from_secs(*later));
    }
    f.core.switch_session(&m.id, None).unwrap();
    answer_wrap_up(&f.core, &m.id, conn, rx, "Filed how billing works.");
}

#[tokio::test]
async fn a_wrap_up_adds_see_also_above_the_threshold_and_not_below() {
    let f = fixture();
    let pm = in_ws(&f.core, "pm", None, 2);
    let research = in_ws(&f.core, "research", None, 2);
    let elsewhere = in_ws(&f.core, "eng", None, 3);
    subject(
        &f,
        &mate_folder(&research),
        "stripe.md",
        "How Stripe webhooks reach us\n\nA refund arrives as a charge.refunded event.\n",
    );
    subject(
        &f,
        &mate_folder(&research),
        "fridays.md",
        "We ship on Fridays\n",
    );
    subject(
        &f,
        &mate_folder(&elsewhere),
        "deploys.md",
        "Deploys run make ship\n",
    );
    let (conn, mut rx) = connect(&f.core, &pm.id);
    session_filing(
        &f,
        &pm,
        conn,
        &mut rx,
        &[
            ("billing.md", "Billing uses Stripe webhooks\n", 0),
            ("deploys.md", "Deploys run make ship\n", 0),
        ],
    );

    // "stripe" and "webhooks" are in no other subject: two rare words.
    // "ship" is one, and the eng in workspace 3 is no teammate.
    let above = "- memory/billing.md: Billing uses Stripe webhooks\n  \
                 See also: research knows memory/stripe.md\n\
                 - memory/deploys.md: Deploys run make ship\n";
    assert_eq!(mate_index(&f, &pm), above);
    // A launch keeps what the wrap-up found.
    let rec = f.core.lock().live.get(&pm.id).unwrap().rec.clone();
    f.core.prepare_launch(&f.core.lock(), &rec).unwrap();
    assert_eq!(mate_index(&f, &pm), above);

    // Once a third subject in the project says "Stripe", only "webhooks"
    // is rare, and the next wrap-up that changes billing.md drops the line.
    subject(
        &f,
        "projects/2",
        "payments.md",
        "Payments go through Stripe\n",
    );
    let (conn, mut rx) = connect(&f.core, &pm.id);
    session_filing(
        &f,
        &pm,
        conn,
        &mut rx,
        &[(
            "billing.md",
            "Billing uses Stripe webhooks\n\nRetried for three days.\n",
            1,
        )],
    );
    assert!(
        !mate_index(&f, &pm).contains("See also"),
        "{}",
        mate_index(&f, &pm)
    );
}

#[tokio::test]
async fn see_also_shows_for_the_newest_subjects_up_to_its_line_cap() {
    let f = fixture();
    let pm = in_ws(&f.core, "pm", None, 2);
    let research = in_ws(&f.core, "research", None, 2);
    let texts: Vec<String> = (0..7).map(|i| format!("quokka{i} wombat{i}")).collect();
    for (i, text) in texts.iter().enumerate() {
        subject(&f, &mate_folder(&research), &format!("q{i}.md"), text);
    }
    let names: Vec<String> = (0..7).map(|i| format!("s{i}.md")).collect();
    let files: Vec<(&str, &str, u64)> = (0..7)
        .map(|i| (names[i].as_str(), texts[i].as_str(), i as u64))
        .collect();
    let (conn, mut rx) = connect(&f.core, &pm.id);
    session_filing(&f, &pm, conn, &mut rx, &files);
    let index = mate_index(&f, &pm);
    let pointed: Vec<&str> = index
        .lines()
        .filter_map(|l| l.strip_prefix("  See also: research knows memory/"))
        .collect();
    assert_eq!(
        pointed,
        ["q2.md", "q3.md", "q4.md", "q5.md", "q6.md"],
        "{index}"
    );

    // research's subject goes, and so does the line pointing at it.
    std::fs::remove_file(
        f.core
            .cfg
            .memory_dir
            .join(mate_folder(&research))
            .join("memory/q6.md"),
    )
    .unwrap();
    let rec = f.core.lock().live.get(&pm.id).unwrap().rec.clone();
    f.core.prepare_launch(&f.core.lock(), &rec).unwrap();
    let index = mate_index(&f, &pm);
    assert!(!index.contains("q6.md"), "{index}");
    assert!(index.contains("research knows memory/q1.md"), "{index}");
}

/// An owner message in `session` at `at`, after its first request.
fn later_request(f: &Fixture, mate: &str, session: &str, text: &str, at: i64) {
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO messages (id, seq, mate_id, role, kind, text, created_at, session_id)
             VALUES (?1, ?2, ?3, 'user', 'chat', ?4, ?2, ?5)",
            params![new_id("m"), at, mate, text, session],
        )
        .unwrap();
}

/// The body of `session`'s row.
fn body(f: &Fixture, session: &str) -> String {
    f.core
        .lock()
        .db
        .query_row(
            "SELECT body FROM recall_docs WHERE source = ?1",
            [session],
            |r| r.get(0),
        )
        .unwrap()
}

fn reply(f: &Fixture, mate: &str, conn: u64, req: u64, text: &str) {
    f.core.channel_frame(
        mate,
        conn,
        ChannelFrame::Reply {
            req,
            text: text.into(),
            msg_id: None,
            options: vec![],
            speak: None,
        },
    );
}

#[tokio::test]
async fn a_session_row_keeps_every_owner_message_and_a_reply_changes_nothing() {
    let f = fixture();
    let eng = in_ws(&f.core, "eng", None, 2);
    let pm = in_ws(&f.core, "pm", None, 2);
    let (conn, _rx) = connect(&f.core, &eng.id);
    let (pm_conn, _pm_rx) = connect(&f.core, &pm.id);
    let asks = [
        "fix the login redirect",
        "also the logout button",
        "and the wombat banner",
    ];
    for (req, text) in (1..).zip(asks) {
        f.core.send(to(&[&eng.id], text)).unwrap();
        reply(&f, &eng.id, conn, req, "Done.");
    }
    let session = f.core.get(&eng.id).unwrap().session.unwrap();
    sync(&f);
    assert_eq!(body(&f, &session), asks.join("\n"), "newest last");
    let before = rows(&f);

    reply(
        &f,
        &eng.id,
        conn,
        9,
        "Anything else? The wombat banner shipped.",
    );
    sync(&f);
    assert_eq!(rows(&f), before, "a mate's reply changes no row");

    let text = ask(&f, &pm.id, pm_conn, "wombat", RecallScope::Team);
    assert!(
        text.contains(&format!("{session})")),
        "a word only the third message has finds the session: {text}"
    );

    rebuild(&f);
    assert_eq!(
        rows(&f),
        before,
        "a rebuild from nothing gives the same rows"
    );
}

#[tokio::test]
async fn a_row_keeps_the_newest_2000_characters_and_answers_stay_in_2_kb() {
    let f = fixture();
    let a = in_ws(&f.core, "research", None, 2);
    let pm = in_ws(&f.core, "pm", None, 2);
    let (conn, _rx) = connect(&f.core, &a.id);
    let mut sessions = Vec::new();
    for i in 0..12 {
        let at = 100 * (i + 1);
        let s = past_session(
            &f,
            &pm.id,
            2,
            &format!("zebra herd {i}"),
            "map the zebra herd",
            Some("mapped it"),
            at,
        );
        later_request(&f, &pm.id, &s, &"okapi ".repeat(300), at + 1);
        later_request(&f, &pm.id, &s, &"zebra stripes ".repeat(50), at + 2);
        sessions.push(s);
    }
    sync(&f);
    let body = body(&f, &sessions[0]);
    let head = "mapped it\nmap the zebra herd\n";
    let later = body.strip_prefix(head).unwrap();
    assert_eq!(later.chars().count(), 2000);
    assert!(later.ends_with(&"zebra stripes ".repeat(50)), "{later}");
    assert!(
        (1..300).contains(&later.matches("okapi").count()),
        "the oldest one is cut: {later}"
    );

    let text = ask(&f, &a.id, conn, "zebra stripes okapi", RecallScope::Team);
    assert!(
        text.len() <= crate::core::recall::MAX_BYTES,
        "{} bytes",
        text.len()
    );
    assert!(sessions.iter().any(|s| text.contains(s.as_str())), "{text}");
}

#[tokio::test]
async fn a_recall_finds_an_owner_message_sent_since_the_last_one() {
    let f = fixture();
    let eng = in_ws(&f.core, "eng", None, 2);
    let pm = in_ws(&f.core, "pm", None, 2);
    let (_conn, _rx) = connect(&f.core, &eng.id);
    let (pm_conn, _pm_rx) = connect(&f.core, &pm.id);
    f.core
        .send(to(&[&eng.id], "fix the login redirect"))
        .unwrap();
    let session = f.core.get(&eng.id).unwrap().session.unwrap();
    let finds =
        |query| ask(&f, &pm.id, pm_conn, query, RecallScope::Team).contains(&format!("{session})"));
    assert!(finds("login"));
    assert!(!finds("wombat"));

    f.core
        .send(to(&[&eng.id], "and the wombat banner"))
        .unwrap();
    assert!(finds("wombat"));
}

#[tokio::test]
async fn a_recall_with_nothing_new_writes_nothing() {
    let f = fixture();
    let a = in_ws(&f.core, "research", None, 2);
    let pm = in_ws(&f.core, "pm", None, 2);
    let (conn, _rx) = connect(&f.core, &a.id);
    subject(&f, "projects/2", "deploys.md", "Deploys run make ship\n");
    past_session(
        &f,
        &pm.id,
        2,
        "login fix",
        "fix the login redirect",
        Some("fixed"),
        10,
    );
    let written = || -> i64 {
        table(&f.core.lock().db, "SELECT total_changes()")[0]
            .parse()
            .unwrap()
    };
    ask(&f, &a.id, conn, "giraffe", RecallScope::Team);
    let before = written();
    let text = ask(&f, &a.id, conn, "giraffe", RecallScope::Team);
    assert!(text.starts_with("Nothing in"), "{text}");
    // The index itself is untouched: the only writes are the recall's talk row (inserted, then ended).
    assert_eq!(written(), before + 2);
}

#[tokio::test]
async fn every_write_to_a_session_reaches_its_row_as_a_rebuild_would() {
    let f = fixture();
    let eng = in_ws(&f.core, "eng", None, 2);
    let pm = in_ws(&f.core, "pm", None, 2);
    let a = past_session(
        &f,
        &eng.id,
        2,
        "login fix",
        "fix the login redirect",
        None,
        10,
    );
    let b = past_session(
        &f,
        &eng.id,
        2,
        "logout fix",
        "fix the logout button",
        None,
        20,
    );
    let c = past_session(&f, &eng.id, 2, "deploy", "ship the deploy", None, 30);
    let d = past_session(
        &f,
        &pm.id,
        2,
        "csv export",
        "write the csv spec",
        Some("wrote it"),
        40,
    );
    let e = past_session(&f, &pm.id, 2, "csv import", "read the csv spec", None, 50);
    sync(&f);
    let (eng, pm) = (&eng.id, &pm.id);
    let steps = [
        // A database from before the stale table: a write it never marked,
        // and no mark of the query its rows came from.
        format!(
            "UPDATE sessions SET title = 'login loop' WHERE id = '{a}';
             DELETE FROM recall_stale;
             DELETE FROM meta WHERE key = 'recall_sessions'"
        ),
        // Rows from another version of the query.
        format!(
            "UPDATE sessions SET title = 'logout fix, again' WHERE id = '{b}';
             DELETE FROM recall_stale;
             UPDATE meta SET value = 'an older query' WHERE key = 'recall_sessions'"
        ),
        format!(
            "INSERT INTO messages (id, seq, mate_id, role, kind, text, created_at, session_id)
             VALUES ('m_later', 1, '{eng}', 'user', 'chat', 'and the wombat banner', 60, '{a}')"
        ),
        format!("UPDATE messages SET session_id = '{b}', seq = 2 WHERE id = 'm_later'"),
        format!("UPDATE sessions SET outcome = 'fixed the loop', wrapped_at = 1 WHERE id = '{a}'"),
        format!("UPDATE sessions SET title = 'logout and banner' WHERE id = '{b}'"),
        format!("DELETE FROM messages WHERE session_id = '{c}'"),
        format!("DELETE FROM sessions WHERE id = '{d}'"),
        format!("UPDATE mates SET parent_id = '{eng}' WHERE id = '{pm}'"),
        format!(
            "CREATE TEMP TABLE eng AS SELECT * FROM mates WHERE id = '{eng}';
             DELETE FROM mates WHERE id = '{eng}'"
        ),
        "INSERT INTO mates SELECT * FROM temp.eng".to_owned(),
    ];
    for step in &steps {
        f.core.lock().db.execute_batch(step).unwrap();
        sync(&f);
        let synced = rows(&f);
        rebuild(&f);
        assert_eq!(rows(&f), synced, "after {step}");
    }
    let mut expected = vec![
        format!("journal|{eng}|2|{a}|login loop|fixed the loop\nfix the login redirect|10"),
        format!(
            "journal|{eng}|2|{b}|logout and banner|fix the logout button\n\
             and the wombat banner|60"
        ),
    ];
    expected.sort();
    assert_eq!(rows(&f), expected, "no row for {c}, {d} or {e}");
}

#[tokio::test]
async fn a_helpers_session_has_no_row() {
    let f = fixture();
    let research = in_ws(&f.core, "research", None, 2);
    let h = f
        .core
        .start_helper(
            &research.id,
            ttyl_api::api::StartHelper {
                task: "check the quokka docs".into(),
                name: None,
                model: None,
                agent_type: None,
            },
        )
        .unwrap();
    sync(&f);
    let session = f.core.get(&h.id).unwrap().session.unwrap();
    let asked: i64 = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT count(*) FROM messages WHERE session_id = ?1 AND role = 'user'",
            [&session],
            |r| r.get(0),
        )
        .unwrap();
    assert!(asked > 0, "the task is in the helper's session");
    assert!(
        rows(&f).iter().all(|r| !r.contains(&session)),
        "{:?}",
        rows(&f)
    );
}

#[tokio::test]
async fn a_project_search_reads_every_roster_mate_its_memory_and_its_sessions() {
    use crate::core::recall::{project_hits, ProjectHit};
    let f = fixture();
    let pm = in_ws(&f.core, "pm", None, 2);
    let eng = in_ws(&f.core, "eng", None, 2);
    let away = in_ws(&f.core, "ops", None, 3);
    subject(
        &f,
        &mate_folder(&pm),
        "stripe.md",
        "# Stripe refunds\nRefunds go through webhooks.",
    );
    subject(
        &f,
        "projects/2",
        "billing.md",
        "# Billing\nStripe holds the invoices.",
    );
    subject(
        &f,
        &mate_folder(&away),
        "stripe.md",
        "# Stripe keys\nops rotates them.",
    );
    let session = past_session(
        &f,
        &eng.id,
        2,
        "stripe webhook retries",
        "retry stripe",
        None,
        5,
    );
    past_session(
        &f,
        &eng.id,
        3,
        "stripe elsewhere",
        "stripe in another project",
        None,
        6,
    );
    sync(&f);

    let roster = [pm.id.clone(), eng.id.clone()];
    let hits = project_hits(&f.core.lock().db, 2, &roster, "stripe", 10).unwrap();
    let mut seen: Vec<(Option<&str>, Option<&str>, &str)> = hits
        .iter()
        .map(|h: &ProjectHit| (h.mate_id.as_deref(), h.session.as_deref(), h.title.as_str()))
        .collect();
    let mut want = vec![
        (None, None, "Billing"),
        (
            Some(eng.id.as_str()),
            Some(session.as_str()),
            "stripe webhook retries",
        ),
        (Some(pm.id.as_str()), None, "Stripe refunds"),
    ];
    // Ids are random: compare as sets.
    seen.sort();
    want.sort();
    assert_eq!(seen, want);
    assert_eq!(
        project_hits(&f.core.lock().db, 2, &roster, "stripe", 1)
            .unwrap()
            .len(),
        1
    );
    assert!(project_hits(&f.core.lock().db, 2, &roster, "the of", 5)
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn recall_fts_uses_unicode61_and_keeps_all_query_words() {
    let f = fixture();
    let pm = in_ws(&f.core, "pm", None, 2);
    subject(
        &f,
        "projects/2",
        "needle.md",
        "Rare tail term\n\nzebrafishneedle only appears here.",
    );
    sync(&f);

    let ddl: String = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'recall_fts'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(
        ddl.contains("unicode61"),
        "expected unicode61 in DDL: {ddl}"
    );
    assert!(
        !ddl.contains("porter"),
        "unexpected porter stemmer in DDL: {ddl}"
    );

    // 40 distinct query terms with the sole matching token at position 40
    // guards against rarest-N truncation regressions.
    let mut terms: Vec<String> = (1..=39).map(|i| format!("fillerword{i}")).collect();
    terms.push("zebrafishneedle".into());
    let query = terms.join(" ");
    let roster = [pm.id.clone()];
    let hits = crate::core::recall::project_hits(&f.core.lock().db, 2, &roster, &query, 5).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].title, "Rare tail term");
}

#[tokio::test]
async fn a_recall_leaves_a_typed_talk_without_a_target() {
    let f = fixture();
    let a = in_ws(&f.core, "research", None, 1);
    let (conn, _rx) = connect(&f.core, &a.id);
    ask(
        &f,
        &a.id,
        conn,
        "stripe refunds\nand more",
        RecallScope::Mine,
    );
    let talks = f.core.talks(1, Some(&a.id), 10).unwrap().talks;
    assert_eq!(talks.len(), 1, "{talks:?}");
    let t = &talks[0];
    assert_eq!(t.kind, ttyl_api::api::TalkKind::Recall);
    assert_eq!((t.to_id.as_deref(), t.to_label.as_deref()), (None, None));
    assert_eq!(t.summary, "stripe refunds");
    assert_eq!(t.state, ttyl_api::api::TalkState::Done);
    assert_eq!(t.hits, Some(0));
    assert!(t.ended_at.is_some());
}

#[tokio::test]
async fn a_recall_counts_its_hits_and_names_the_mates_they_came_from() {
    let f = fixture();
    let a = in_ws(&f.core, "research", None, 2);
    let b = in_ws(&f.core, "pm", None, 2);
    subject(
        &f,
        &mate_folder(&b),
        "giraffes.md",
        "# Giraffes\n\nThe giraffe pen needs a taller gate.\n",
    );
    sync(&f);
    let (conn, _rx) = connect(&f.core, &a.id);
    ask(&f, &a.id, conn, "giraffe", RecallScope::Team);
    let t = f.core.talks(2, Some(&a.id), 5).unwrap().talks.remove(0);
    assert_eq!(t.hits, Some(1), "{t:?}");
    assert_eq!(t.sources, vec!["pm".to_owned()]);
}

#[tokio::test]
async fn the_router_can_be_a_party_to_a_talk() {
    let f = fixture();
    let a = in_ws(&f.core, "review", None, 1);
    let id = {
        let inner = f.core.lock();
        f.core
            .start_talk(
                &inner,
                ttyl_api::api::TalkKind::Consult,
                "router",
                Some(&a.id),
                "what is Friday's plan?",
                Some(1),
            )
            .unwrap()
    };
    {
        let inner = f.core.lock();
        f.core.end_talk(&inner, &id, true, None, Vec::new());
    }
    let t = f.core.talks(1, Some(&a.id), 5).unwrap().talks.remove(0);
    assert_eq!(
        (t.from_id.as_str(), t.from_label.as_str()),
        ("router", "Router")
    );
    assert_eq!(t.to_id.as_deref(), Some(a.id.as_str()));
    assert_eq!(t.state, ttyl_api::api::TalkState::Done);
}
