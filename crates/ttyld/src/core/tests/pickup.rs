//! Picking up a backlog session (docs/PROJECTS-PHASE-5.md, 5.4): each
//! refusal, the move and its lines, native resume only when every
//! condition holds and the history with the brief otherwise, and the launch
//! in the session's own folder.

use std::time::{Duration, SystemTime};

use super::*;
use crate::core::backlog::{put, Entry, History, HistoryState, Said};
use ttyl_api::api::SessionView;

/// 12 Nov 2025, noon UTC: the same day in every timezone a test runs in.
const LAST: i64 = 1_762_948_800_000;
const NATIVE: &str = "5f0c1d2e-3a4b-4c5d-8e9f-0a1b2c3d4e5f";
/// Long enough ago that the owner has left the transcript.
const STILL: Duration = Duration::from_secs(11 * 60);
const TITLE: &str = "Why does the login redirect loop?";

/// Workspace 1 works in a git checkout, named as given (`/var/…`); its
/// real path (`/private/var/…`), as an agent records it.
fn checkout(f: &Fixture, worktrees: bool) -> (PathBuf, PathBuf) {
    let dir = f._dir.path().join("shop");
    std::fs::create_dir_all(dir.join("app")).unwrap();
    git(&dir, &["init", "-q", "-b", "main"]);
    std::fs::write(dir.join("README"), "shop").unwrap();
    git(&dir, &["add", "."]);
    git(&dir, &["commit", "-q", "-m", "first"]);
    f.core
        .put_workspace(
            1,
            PutWorkspace {
                dirs: Some(vec![dir.display().to_string()]),
                worktrees: Some(worktrees),
                ..Default::default()
            },
        )
        .unwrap();
    let real = dir.canonicalize().unwrap();
    (dir, real)
}

/// Claude Code's transcript of `id` in `folder`, where Claude keeps it,
/// last written `ago` ago.
fn transcript(f: &Fixture, folder: &Path, id: &str, ago: Duration) -> String {
    let dir = f
        ._dir
        .path()
        .join("claude/projects")
        .join(crate::core::scan::claude_slug(folder));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(format!("{id}.jsonl"));
    std::fs::write(&path, "{}\n").unwrap();
    std::fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(SystemTime::now() - ago)
        .unwrap();
    path.display().to_string()
}

/// A conversation of `agent` in `folder` put in workspace 1's backlog, as
/// an import puts it: the owner asked, the agent answered. Its session.
fn backlog(f: &Fixture, agent: &str, folder: &Path, source: &str, gone: bool) -> String {
    let said = |owner: bool, text: &str, at: i64| Said {
        owner,
        text: text.into(),
        at,
    };
    let history = History {
        messages: vec![
            said(true, TITLE, LAST - 3_600_000),
            said(false, "The callback sets the cookie twice.", LAST),
        ],
        state: HistoryState::Full,
    };
    backlog_with(f, agent, folder, source, gone, history)
}

/// [`backlog`] with `history`.
fn backlog_with(
    f: &Fixture,
    agent: &str,
    folder: &Path,
    source: &str,
    gone: bool,
    history: History,
) -> String {
    let entry = Entry {
        workspace: 1,
        agent: agent.into(),
        native_id: NATIVE.into(),
        carries: Vec::new(),
        folder: folder.display().to_string(),
        gone,
        title: TITLE.into(),
        source: source.into(),
        stamp: "1:1:1:1".into(),
        last_active: LAST,
    };
    let db = &f.core.lock().db;
    put(db, &entry, &history).unwrap();
    db.query_row(
        "SELECT session_id FROM imports WHERE native_id = ?1",
        [NATIVE],
        |r| r.get(0),
    )
    .unwrap()
}

fn current(f: &Fixture, mate: &str) -> String {
    f.core.get(mate).unwrap().session.unwrap()
}

fn mate_on(f: &Fixture, name: &str, model: &str) -> MateView {
    f.core
        .create(CreateMate {
            name: Some(name.into()),
            model: Some(model.into()),
            ..Default::default()
        })
        .unwrap()
}

/// Mate `mate`'s box, as the app lists it: who said what.
fn box_of(f: &Fixture, mate: &str) -> Vec<(Role, String)> {
    f.core
        .messages(mate, None, 100)
        .unwrap()
        .into_iter()
        .filter(|m| !m.wrap_up)
        .map(|m| (m.role, m.text))
        .collect()
}

/// What a worker hears from ttyld once it connects: every event's text.
fn heard_on_connect(f: &Fixture, mate: &str) -> Vec<String> {
    let (_c, mut rx) = connect(&f.core, mate);
    events(&mut rx).into_iter().map(|(c, _)| c).collect()
}

fn launch(f: &Fixture, mate: &str) -> crate::engine::LaunchSpec {
    let rec = f.core.lock().live.get(mate).unwrap().rec.clone();
    f.core.prepare_launch(&f.core.lock(), &rec).unwrap()
}

fn refused<T: std::fmt::Debug>(r: Result<T>) -> String {
    match r {
        Err(CoreError::Conflict(why)) => why,
        other => panic!("not refused: {other:?}"),
    }
}

fn note(agent: &str, folder: &Path) -> String {
    format!(
        "The owner gave you this session from the project's backlog. It ran in {agent}, \
         outside ttyl, in {} until 12 Nov.",
        folder.display()
    )
}

#[tokio::test]
async fn each_refusal() {
    let f = fixture();
    let (_, shop) = checkout(&f, false);
    let s = backlog(&f, "codex", &shop, "/nowhere/rollout.jsonl", false);
    let eng = named(&f.core, "eng", None);

    assert!(matches!(
        f.core.pick_up("se_nope", &eng.id),
        Err(CoreError::NotFound(_))
    ));
    // Not in the backlog: a session of ttyl's own.
    let own = current(&f, &eng.id);
    assert_eq!(
        refused(f.core.pick_up(&own, &eng.id)),
        "“New session” isn't in the backlog: #1 eng has it"
    );
    // A mate outside the roster, a helper, an archived mate.
    let away = f
        .core
        .create(CreateMate {
            name: Some("away".into()),
            workspace: Some(2),
            ..Default::default()
        })
        .unwrap();
    assert!(refused(f.core.pick_up(&s, &away.id))
        .ends_with("away isn't in workspace 1's roster: invite it there first"));
    let helper = f
        .core
        .start_helper(
            &eng.id,
            ttyl_api::api::StartHelper {
                task: "check the docs".into(),
                name: None,
                model: None,
                agent_type: None,
            },
        )
        .unwrap();
    assert!(refused(f.core.pick_up(&s, &helper.id))
        .ends_with("is a helper: give the session to a mate"));
    let gone = named(&f.core, "gone", None);
    f.core.archive(&gone.id).unwrap();
    assert!(matches!(
        f.core.pick_up(&s, &gone.id),
        Err(CoreError::NotFound(_))
    ));

    // Nothing moved, and the API says the same.
    let uri = format!("/v1/sessions/{s}/pickup");
    let body = format!(r#"{{"mate_id": "{}"}}"#, away.id);
    assert_eq!(api_with(&f.core, "POST", &uri, &body).await.0, 409);
    let body = r#"{"mate_id": "c_nobody"}"#;
    assert_eq!(api_with(&f.core, "POST", &uri, body).await.0, 404);
    let body = format!(r#"{{"mate_id": "{}"}}"#, eng.id);
    let (status, _, out) = api_with(&f.core, "POST", &uri, &body).await;
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&out));
    let view: SessionView = serde_json::from_slice(&out).unwrap();
    assert_eq!(view.mate_id.as_deref(), Some(eng.id.as_str()));

    // Once picked up, it isn't in the backlog any more.
    let review = named(&f.core, "review", None);
    assert_eq!(
        refused(f.core.pick_up(&s, &review.id)),
        format!("“{TITLE}” isn't in the backlog: #1 eng has it")
    );
}

#[tokio::test]
async fn the_history_moves_after_the_line_and_the_mate_moves_in_once_it_wraps_up() {
    let f = fixture();
    let (_, shop) = checkout(&f, false);
    let s = backlog(&f, "codex", &shop, "/nowhere/rollout.jsonl", false);
    let eng = named(&f.core, "eng", None);
    let (ec, mut erx) = connect(&f.core, &eng.id);
    f.core.send(to(&[&eng.id], "Run the tests")).unwrap();
    reply(&f.core, &eng.id, ec, "All green.");
    let backlog_of = |f: &Fixture| -> Vec<String> {
        f.core
            .workspace_sessions_in(1, Some(SessionState::Backlog), None, 100)
            .unwrap()
            .into_iter()
            .map(|s| s.id)
            .collect()
    };
    assert_eq!(backlog_of(&f), vec![s.clone()]);
    let (_, mut stream) = f.core.subscribe();

    // eng is busy with its own session: the session is its, waiting.
    let view = f.core.pick_up(&s, &eng.id).unwrap();
    assert_eq!(view.mate_id.as_deref(), Some(eng.id.as_str()));
    assert_eq!(view.state, SessionState::Waiting);
    assert!(view.imported.is_some(), "it still says where it came from");
    assert!(backlog_of(&f).is_empty());
    // eng's box is still its own session: what was said outside ttyl
    // waits until eng moves in.
    let own = [
        (Role::User, "Run the tests".to_owned()),
        (Role::Mate, "All green.".to_owned()),
    ];
    assert_eq!(box_of(&f, &eng.id), own);
    while let Ok(ev) = stream.try_recv() {
        match ev {
            StreamEvent::Session { session } if session.id == s => {
                assert_eq!(session.mate_id.as_deref(), Some(eng.id.as_str()))
            }
            StreamEvent::Message { message } if message.session.as_deref() == Some(&s) => {
                panic!("{message:?} reached the box before eng moved in")
            }
            _ => {}
        }
    }
    let line = "Picked up “Why does the login redirect loop?” from the backlog: it ran in Codex \
                until 12 Nov";

    // It wraps its own up, then moves in. Codex isn't Claude, so it gets
    // the history, the brief and the note.
    answer_wrap_up(&f.core, &eng.id, ec, &mut erx, "Ran the tests.");
    assert_eq!(current(&f, &eng.id), s);
    // Now the line, then the history, after everything eng did before,
    // its wrap-up included: the box reads in the order eng worked.
    let all = f.core.messages(&eng.id, None, 100).unwrap();
    let last_wrap = all.iter().rposition(|m| m.wrap_up).expect("a wrap-up");
    let after: Vec<(Role, String)> = all[last_wrap + 1..]
        .iter()
        .map(|m| (m.role, m.text.clone()))
        .collect();
    assert_eq!(
        after,
        [
            (Role::System, line.into()),
            (Role::User, TITLE.into()),
            (Role::Mate, "The callback sets the cookie twice.".into()),
        ]
    );
    let mut moved = Vec::new();
    while let Ok(ev) = stream.try_recv() {
        if let StreamEvent::Message { message } = ev {
            if message.session.as_deref() == Some(&s) {
                assert_eq!(message.mate_id, eng.id);
                moved.push(message.text);
            }
        }
    }
    assert_eq!(moved.first().map(String::as_str), Some(line), "{moved:?}");
    assert_eq!(moved.len(), 3, "{moved:?}");
    let heard = heard_on_connect(&f, &eng.id);
    assert_eq!(heard.len(), 3, "{heard:?}");
    assert!(heard[0].contains(&format!(
        "ttyl: {line}\n\nOwner: {TITLE}\n\nYou: The callback sets the cookie twice."
    )));
    assert!(heard[1].starts_with("This session ran in Codex, outside ttyl"));
    assert!(heard[2].starts_with(&note("Codex", &shop)), "{heard:?}");
}

#[tokio::test]
async fn the_same_agent_in_the_sessions_folder_resumes_the_owners_conversation() {
    let f = fixture();
    let (_, shop) = checkout(&f, false);
    let source = transcript(&f, &shop, NATIVE, STILL);
    let s = backlog(&f, "claude", &shop, &source, false);
    let eng = named(&f.core, "eng", None);

    f.core.pick_up(&s, &eng.id).unwrap();
    assert_eq!(current(&f, &eng.id), s);
    assert_eq!(
        std::fs::read_to_string(resume_file(&f, &eng.id, "session")).unwrap(),
        NATIVE
    );
    // No replay and no brief: the conversation is there. Only the note.
    let heard = heard_on_connect(&f, &eng.id);
    assert_eq!(heard.len(), 1, "{heard:?}");
    assert!(heard[0].starts_with(&note("Claude Code", &shop)));
}

/// What can keep a pickup from continuing the conversation itself.
enum Unless {
    AnotherAgent,
    GoneFolder,
    ApiKey,
    NoTranscript,
    ChangedLately,
    OtherSlug,
}

#[tokio::test]
async fn each_failed_condition_gives_the_history_and_the_brief() {
    for unless in [
        Unless::AnotherAgent,
        Unless::GoneFolder,
        Unless::ApiKey,
        Unless::NoTranscript,
        Unless::ChangedLately,
        Unless::OtherSlug,
    ] {
        let f = fixture();
        let (_, shop) = checkout(&f, false);
        let ago = match unless {
            Unless::ChangedLately => Duration::from_secs(5 * 60),
            _ => STILL,
        };
        // Filed under the slug of the folder below it.
        let filed = match unless {
            Unless::OtherSlug => shop.join("app"),
            _ => shop.clone(),
        };
        let mut source = transcript(&f, &filed, NATIVE, ago);
        if let Unless::NoTranscript = unless {
            std::fs::remove_file(&source).unwrap();
            source.push_str(".gone");
        }
        let s = backlog(
            &f,
            "claude",
            &shop,
            &source,
            matches!(unless, Unless::GoneFolder),
        );
        if let Unless::ApiKey = unless {
            std::fs::write(
                f.core.config().profiles_dir.join("default/ttyl.json"),
                r#"{"mode":"api_key"}"#,
            )
            .unwrap();
        }
        let eng = match unless {
            Unless::AnotherAgent => mate_on(&f, "eng", "codex"),
            _ => named(&f.core, "eng", None),
        };

        f.core.pick_up(&s, &eng.id).unwrap();
        assert_eq!(current(&f, &eng.id), s);
        for file in ["session", "codex-thread"] {
            assert!(!resume_file(&f, &eng.id, file).exists());
        }
        let heard = heard_on_connect(&f, &eng.id);
        assert_eq!(heard.len(), 3, "{heard:?}");
        assert!(heard[0].contains(&format!("Owner: {TITLE}")));
        assert!(
            heard[1].starts_with(&format!(
                "This session ran in Claude Code, outside ttyl, in {}. ttyl kept its \
                 messages; here is where the folder stands now.",
                shop.display()
            )),
            "{heard:?}"
        );
        assert!(heard[1].contains(&format!("In {}:\nBranch: main", shop.display())));
        assert!(heard[2].starts_with(&note("Claude Code", &shop)));
    }
}

#[tokio::test]
async fn it_runs_in_its_own_folder_while_current_and_in_the_projects_after_a_clear() {
    let f = fixture();
    let (dir, shop) = checkout(&f, false);
    // Recorded through the symlink (`/var/…`), while the project keeps
    // the real path (`/private/var/…`).
    let app = dir.join("app");
    let s = backlog(&f, "codex", &app, "/nowhere/rollout.jsonl", false);
    let eng = named(&f.core, "eng", None);
    assert_eq!(launch(&f, &eng.id).cwd, shop);

    f.core.pick_up(&s, &eng.id).unwrap();
    assert_eq!(current(&f, &eng.id), s);
    let spec = launch(&f, &eng.id);
    assert_eq!(spec.cwd, app);
    assert!(spec.add_dirs.contains(&shop), "{:?}", spec.add_dirs);
    assert_eq!(f.core.mate_cwd(&eng.id).unwrap(), app);

    f.core.switch_session(&eng.id, None).unwrap();
    assert_ne!(current(&f, &eng.id), s);
    assert_eq!(launch(&f, &eng.id).cwd, shop);
    assert_eq!(f.core.mate_cwd(&eng.id).unwrap(), shop);

    // Back in it, it runs there again.
    f.core.switch_session(&eng.id, Some(&s)).unwrap();
    assert_eq!(launch(&f, &eng.id).cwd, app);
}

#[tokio::test]
#[cfg(unix)]
async fn the_projects_folder_named_through_a_link_is_not_added_beside_it() {
    let f = fixture();
    let (_, shop) = checkout(&f, false);
    let link = f._dir.path().join("shop-link");
    std::os::unix::fs::symlink(&shop, &link).unwrap();
    let s = backlog(&f, "codex", &link, "/nowhere/rollout.jsonl", false);
    let eng = named(&f.core, "eng", None);
    let before = launch(&f, &eng.id).add_dirs;

    f.core.pick_up(&s, &eng.id).unwrap();
    assert_eq!(current(&f, &eng.id), s);
    let spec = launch(&f, &eng.id);
    assert_eq!(spec.cwd, link);
    assert_eq!(spec.add_dirs, before);
}

#[tokio::test]
async fn the_brief_says_when_the_folder_is_gone_or_no_messages_were_kept() {
    let f = fixture();
    let (_, shop) = checkout(&f, false);
    let gone = shop.join("gone");
    let s = backlog(&f, "codex", &gone, "/nowhere/rollout.jsonl", true);
    let eng = named(&f.core, "eng", None);
    f.core.pick_up(&s, &eng.id).unwrap();
    let heard = heard_on_connect(&f, &eng.id);
    assert_eq!(
        heard[1].lines().next(),
        Some(
            format!(
                "This session ran in Codex, outside ttyl, in {}, which is gone now. ttyl kept its \
                 messages. Don't reply to this.",
                gone.display()
            )
            .as_str()
        ),
        "{heard:?}"
    );

    // An ACP agent's load failed at the import: nothing was kept.
    f.core.lock().db.execute("DELETE FROM imports", []).unwrap();
    let none = History {
        messages: Vec::new(),
        state: HistoryState::Pending,
    };
    let s = backlog_with(&f, "antigravity", &shop, "acp", false, none);
    let review = named(&f.core, "review", None);
    f.core.pick_up(&s, &review.id).unwrap();
    let heard = heard_on_connect(&f, &review.id);
    let brief = heard
        .iter()
        .find(|h| h.starts_with("This session ran in"))
        .unwrap_or_else(|| panic!("no brief: {heard:?}"));
    assert_eq!(
        brief.lines().next(),
        Some(
            format!(
                "This session ran in Antigravity, outside ttyl, in {}. ttyl couldn't read its \
                 messages; here is where the folder stands now. Don't reply to this.",
                shop.display()
            )
            .as_str()
        )
    );
    assert!(brief.contains(&format!("In {}:\nBranch: main", shop.display())));
}

#[tokio::test]
async fn a_folder_outside_the_project_keeps_the_projects_layout() {
    let f = fixture();
    let (_, shop) = checkout(&f, false);
    let elsewhere = tempfile::tempdir().unwrap();
    let s = backlog(
        &f,
        "codex",
        elsewhere.path(),
        "/nowhere/rollout.jsonl",
        false,
    );
    let eng = named(&f.core, "eng", None);
    f.core.pick_up(&s, &eng.id).unwrap();
    assert_eq!(current(&f, &eng.id), s);
    assert_eq!(launch(&f, &eng.id).cwd, shop);
}

#[tokio::test]
async fn with_worktrees_on_a_linked_worktree_is_used_and_the_main_checkout_is_not() {
    let f = fixture();
    let (_, shop) = checkout(&f, true);
    let fix = f._dir.path().join("shop-fix");
    git(
        &shop,
        &["worktree", "add", "-q", "-b", "fix", fix.to_str().unwrap()],
    );
    let fix = fix.canonicalize().unwrap();

    // From a linked worktree: it resumes there.
    let source = transcript(&f, &fix, NATIVE, STILL);
    let linked = backlog(&f, "claude", &fix, &source, false);
    let eng = named(&f.core, "eng", None);
    f.core.pick_up(&linked, &eng.id).unwrap();
    assert_eq!(current(&f, &eng.id), linked);
    assert_eq!(launch(&f, &eng.id).cwd, fix);
    assert_eq!(
        std::fs::read_to_string(resume_file(&f, &eng.id, "session")).unwrap(),
        NATIVE
    );

    // From the owner's main checkout: the mate stays in its own worktree,
    // with the history and a brief on both folders.
    f.core.lock().db.execute("DELETE FROM imports", []).unwrap();
    let source = transcript(&f, &shop, NATIVE, STILL);
    let main = backlog(&f, "claude", &shop, &source, false);
    let review = named(&f.core, "review", None);
    f.core.pick_up(&main, &review.id).unwrap();
    assert_eq!(current(&f, &review.id), main);
    let spec = launch(&f, &review.id);
    assert_eq!(spec.cwd, spec.workspace.join("shop"));
    assert!(!resume_file(&f, &review.id, "session").exists());
    let heard = heard_on_connect(&f, &review.id);
    assert_eq!(heard.len(), 3, "{heard:?}");
    assert!(heard[1].contains(&format!("In {}:\nBranch: main", shop.display())));
    assert!(
        heard[1].contains(&format!("In {}:", spec.cwd.display())),
        "{heard:?}"
    );
}

// ---- the owner's own (#638) ---------------------------------------------

const ASKED: &str = "Fix the login redirect loop";

/// The owner's message put in workspace 1's backlog over the API, as the
/// phone sends it. Its session.
async fn owners(f: &Fixture) -> String {
    let body = format!(r#"{{"targets": {{}}, "text": "{ASKED}", "backlog": 1}}"#);
    let (status, _, out) = api_with(&f.core, "POST", "/v1/messages", &body).await;
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&out));
    let sent: SendResult = serde_json::from_slice(&out).unwrap();
    assert!(sent.deliveries.is_empty() && sent.created.is_empty() && sent.route.is_none());
    let listed = f
        .core
        .workspace_sessions_in(1, Some(SessionState::Backlog), None, 100)
        .unwrap();
    assert_eq!(listed.len(), 1, "{listed:?}");
    listed[0].id.clone()
}

#[tokio::test]
async fn the_owners_message_goes_in_the_backlog_with_no_import_and_no_mate() {
    let f = fixture();
    let (_, mut stream) = f.core.subscribe();
    let s = owners(&f).await;

    let view = f.core.workspace_sessions_in(1, None, None, 100).unwrap();
    assert_eq!(view.len(), 1);
    let view = &view[0];
    assert_eq!(view.id, s);
    assert_eq!(view.title, ASKED);
    assert_eq!(view.mate_id, None);
    assert_eq!(view.agent, "ttyl");
    assert_eq!(view.imported, None);
    assert_eq!(view.last_message.as_deref(), Some(ASKED));
    // No mate was started for it, and no import made it.
    assert!(f.core.list().is_empty());
    let (imports, undelivered): (i64, i64) = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT (SELECT count(*) FROM imports),
                    (SELECT count(*) FROM messages
                     WHERE session_id = ?1 AND mate_id = '' AND role = 'user'
                       AND delivered_at IS NULL)",
            [&s],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!((imports, undelivered), (0, 1));
    // The app's backlog list hears of it at once.
    let mut heard = false;
    while let Ok(ev) = stream.try_recv() {
        if let StreamEvent::Session { session } = ev {
            heard |= session.id == s && session.state == SessionState::Backlog;
        }
    }
    assert!(heard);

    // Named targets win, as they do over `route`.
    let eng = named(&f.core, "eng", None);
    let sent = f
        .core
        .send(SendMessage {
            backlog: Some(1),
            ..to(&[&eng.id], "hi")
        })
        .unwrap();
    assert_eq!(sent.deliveries.len(), 1);
    assert_eq!(
        f.core
            .workspace_sessions_in(1, Some(SessionState::Backlog), None, 100)
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn a_mate_picks_up_the_owners_message_and_gets_it_as_its_work() {
    let f = fixture();
    let s = owners(&f).await;
    let eng = named(&f.core, "eng", None);

    let view = f.core.pick_up(&s, &eng.id).unwrap();
    assert_eq!(view.mate_id.as_deref(), Some(eng.id.as_str()));
    assert_eq!(view.imported, None);
    // It runs on eng's agent: no other agent's conversation to brief on.
    assert_eq!(view.agent, "claude");
    assert_eq!(current(&f, &eng.id), s);
    let line = format!("Picked up “{ASKED}” from the backlog");
    let all = box_of(&f, &eng.id);
    assert_eq!(
        all[all.len() - 2..],
        [(Role::System, line.clone()), (Role::User, ASKED.into())]
    );
    // The line comes as context, then the owner's message as a chat to
    // answer: no brief and no note.
    let (_c, mut rx) = connect(&f.core, &eng.id);
    let heard = events(&mut rx);
    assert_eq!(heard.len(), 2, "{heard:?}");
    assert!(heard[0].0.contains(&format!("ttyl: {line}")), "{heard:?}");
    assert_eq!(heard[1].0, ASKED);
    assert_eq!(heard[1].1.kind, EventKind::Chat);
    assert_eq!(heard[1].1.sender, "owner");

    // Once picked up, it isn't in the backlog any more.
    let review = named(&f.core, "review", None);
    assert_eq!(
        refused(f.core.pick_up(&s, &review.id)),
        format!("“{ASKED}” isn't in the backlog: #1 eng has it")
    );
}

#[tokio::test]
async fn an_imported_session_whose_import_went_missing_is_still_a_fault() {
    let f = fixture();
    let (_, shop) = checkout(&f, false);
    let s = backlog(&f, "codex", &shop, "/nowhere/rollout.jsonl", false);
    let eng = named(&f.core, "eng", None);
    f.core.lock().db.execute("DELETE FROM imports", []).unwrap();
    assert!(matches!(
        f.core.pick_up(&s, &eng.id),
        Err(CoreError::Internal(_))
    ));
}

/// An engine whose quick calls run `before`, then print `list`, as the
/// scan's helper prints an ACP agent's sessions.
#[cfg(unix)]
struct Lists {
    list: String,
    before: String,
}

#[cfg(unix)]
impl crate::engine::Engine for Lists {
    fn start(&self, _spec: &crate::engine::LaunchSpec) -> anyhow::Result<()> {
        Ok(())
    }
    fn stop(&self, _mate_id: &str) {}
    fn alive(&self, _mate_id: &str) -> Option<bool> {
        None
    }
    fn quick_command(&self) -> Option<std::process::Command> {
        let mut c = std::process::Command::new("/bin/sh");
        c.args([
            "-c",
            &format!(
                "cat >/dev/null; {}; printf '%s\\n' '{}'",
                self.before, self.list
            ),
        ]);
        Some(c)
    }
}

#[cfg(unix)]
fn fixture_listing(list: &str) -> Fixture {
    fixture_listing_after(":", list)
}

/// [`fixture_listing`], with the helper running `before` first.
#[cfg(unix)]
fn fixture_listing_after(before: &str, list: &str) -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let core = Core::new(
        Config {
            data_dir: dir.path().join("data"),
            profiles_dir: dir.path().join("profiles"),
            memory_dir: dir.path().join("memory"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        Arc::new(Lists {
            list: list.into(),
            before: before.into(),
        }),
        crate::db::open_memory().unwrap(),
    )
    .unwrap();
    core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
    Fixture { core, _dir: dir }
}

#[tokio::test]
#[cfg(unix)]
async fn an_acp_session_resumes_only_while_its_agent_lists_it_still_for_ten_minutes() {
    let lately = (now_ms() - 5 * 60_000).to_string();
    let last = LAST.to_string();
    for (listed, updated_at, native) in [
        (NATIVE, last.as_str(), true),
        ("someone-else", &last, false),
        (NATIVE, &lately, false),
        // With no time, it may be in use.
        (NATIVE, "null", false),
    ] {
        let list = format!(
            r#"{{"lists":true,"sessions":[{{"id":"{listed}","cwd":null,"title":"x","updated_at":{updated_at}}}]}}"#
        );
        let f = fixture_listing(&list);
        let (_, shop) = checkout(&f, false);
        let s = backlog(&f, "antigravity", &shop, "acp", false);
        let eng = mate_on(&f, "eng", "antigravity");

        f.core.pick_up(&s, &eng.id).unwrap();
        assert_eq!(current(&f, &eng.id), s);
        let file = resume_file(&f, &eng.id, "acp-antigravity-session");
        assert_eq!(
            std::fs::read_to_string(&file).ok().as_deref(),
            native.then_some(NATIVE),
            "listed as {listed}, updated at {updated_at}"
        );
        let heard = heard_on_connect(&f, &eng.id);
        assert_eq!(heard.len(), if native { 1 } else { 3 }, "{heard:?}");
        assert!(heard
            .last()
            .unwrap()
            .starts_with(&note("Antigravity", &shop)));
    }
}

/// Asking an ACP agent's list can take its whole deadline, and a channel's
/// frame or the stop and restart handlers ask it from a runtime's thread:
/// meanwhile the runtime runs its other tasks.
#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
#[cfg(unix)]
async fn asking_an_acp_agent_leaves_the_runtime_free() {
    let flag = tempfile::tempdir().unwrap();
    let asked = flag.path().join("asked");
    let list = format!(
        r#"{{"lists":true,"sessions":[{{"id":"{NATIVE}","cwd":null,"title":"x","updated_at":{LAST}}}]}}"#
    );
    let f = fixture_listing_after(&format!("touch '{}'; sleep 4", asked.display()), &list);
    let (_, shop) = checkout(&f, false);
    let s = backlog(&f, "antigravity", &shop, "acp", false);
    let eng = mate_on(&f, "eng", "antigravity");

    let core = Arc::clone(&f.core);
    let quiet = tokio::spawn(async move { core.transcript_quiet(&eng.id, &s) });
    while !asked.exists() {
        std::thread::sleep(Duration::from_millis(10));
    }
    let asking = std::time::Instant::now();
    tokio::spawn(async {}).await.unwrap();
    let waited = asking.elapsed();
    assert!(quiet.await.unwrap(), "listed, and still since 12 Nov");
    assert!(
        waited < Duration::from_secs(2),
        "another task waited {waited:?}"
    );
}
