//! Owner reassign of a session or run (docs/PROJECTS-PHASE-4.md, 4.7): the
//! move and each refusal, the wrap-up first, native resume, replay and the
//! brief, both journals, artifacts staying, a run's active step, and a
//! reassign cut short by a restart.

use super::*;
use ttyl_api::api::{ArtifactGrant, SessionView};

fn session(f: &Fixture, id: &str) -> (String, SessionState) {
    f.core
        .lock()
        .db
        .query_row(
            "SELECT mate_id, state FROM sessions WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, SessionState::parse(&r.get::<_, String>(1)?))),
        )
        .unwrap()
}

fn current(f: &Fixture, mate: &str) -> String {
    f.core.get(mate).unwrap().session.unwrap()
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

fn said(role: Role, text: &str) -> (Role, String) {
    (role, text.to_owned())
}

fn refused<T: std::fmt::Debug>(r: Result<T>) -> String {
    match r {
        Err(CoreError::Conflict(why)) => why,
        other => panic!("not refused: {other:?}"),
    }
}

/// `pm` asks "What does the login redirect do?" in a session, answers it,
/// and clears, so that session waits. Returns its id and pm's channel.
fn pm_waiting_session(
    f: &Fixture,
    pm: &str,
) -> (String, u64, mpsc::UnboundedReceiver<DaemonFrame>) {
    let (pc, mut prx) = connect(&f.core, pm);
    f.core
        .send(to(&[pm], "What does the login redirect do?"))
        .unwrap();
    reply(&f.core, pm, pc, "It sends you to /home.");
    let s = current(f, pm);
    f.core.switch_session(pm, None).unwrap();
    answer_wrap_up(&f.core, pm, pc, &mut prx, "Explained the login redirect.");
    assert_ne!(current(f, pm), s);
    let (pc, prx) = connect(&f.core, pm);
    (s, pc, prx)
}

/// What a worker hears from ttyld once it connects: every event's text.
fn heard_on_connect(f: &Fixture, mate: &str) -> Vec<String> {
    let (_c, mut rx) = connect(&f.core, mate);
    events(&mut rx).into_iter().map(|(c, _)| c).collect()
}

const NOTE: &str = "The owner reassigned this session, “What does the login redirect do?”, \
                    to you from #1 pm.";

#[tokio::test]
async fn a_waiting_session_moves_with_its_messages_and_its_new_mate_goes_there() {
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let (ec, mut erx) = connect(&f.core, &eng.id);
    f.core.send(to(&[&eng.id], "Run the tests")).unwrap();
    reply(&f.core, &eng.id, ec, "All green.");
    let (s, _pc, _prx) = pm_waiting_session(&f, &pm.id);
    let (_, mut stream) = f.core.subscribe();

    let view = f.core.reassign_session(&s, &eng.id).unwrap();
    assert_eq!(view.mate_id.as_deref(), Some(eng.id.as_str()));
    assert_eq!(view.state, SessionState::Waiting);
    assert_eq!(session(&f, &s), (eng.id.clone(), SessionState::Waiting));

    // pm's box keeps a line for it, and nothing that was said in it.
    assert_eq!(
        box_of(&f, &pm.id),
        [said(
            Role::System,
            "Reassigned “What does the login redirect do?” to #2 eng"
        )]
    );
    // eng's box is its own session's until eng moves in: nothing of the
    // session reaches it yet.
    let own = [
        said(Role::User, "Run the tests"),
        said(Role::Mate, "All green."),
    ];
    assert_eq!(box_of(&f, &eng.id), own);
    while let Ok(ev) = stream.try_recv() {
        match ev {
            StreamEvent::Session { session } if session.id == s => {
                assert_eq!(session.mate_id.as_deref(), Some(eng.id.as_str()))
            }
            StreamEvent::Message { message } if message.session.as_deref() == Some(&s) => {
                panic!("{message:?} reached eng's box before eng moved in")
            }
            _ => {}
        }
    }

    // eng is idle, so it wraps its own session up and goes there; pm's
    // conversation ran in pm's own folder, so eng gets its last messages,
    // then the note.
    answer_wrap_up(&f.core, &eng.id, ec, &mut erx, "Ran the tests.");
    assert_eq!(current(&f, &eng.id), s);
    assert_eq!(session(&f, &s), (eng.id.clone(), SessionState::Active));
    // Now eng's box has the session after its own work, in one piece, and
    // the app hears each of its messages with their new mate.
    let shown = box_of(&f, &eng.id);
    assert_eq!(&shown[..2], &own);
    assert_eq!(
        &shown[shown.len() - 3..],
        [
            said(Role::User, "What does the login redirect do?"),
            said(Role::Mate, "It sends you to /home."),
            said(Role::System, "Reassigned from #1 pm by the owner"),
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
    assert!(
        moved.contains(&"It sends you to /home.".to_owned()),
        "{moved:?}"
    );
    let heard = heard_on_connect(&f, &eng.id);
    assert_eq!(heard.len(), 2, "{heard:?}");
    assert!(
        heard[0].contains("Owner: What does the login redirect do?\n\nYou: It sends you to /home.")
    );
    // The box's line was ttyld's, not pm's or eng's words.
    assert!(heard[0].ends_with("ttyl: Reassigned from #1 pm by the owner"));
    assert!(heard[1].starts_with(NOTE), "{heard:?}");
}

#[tokio::test]
async fn a_current_session_wraps_up_before_it_moves() {
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let (pc, mut prx) = connect(&f.core, &pm.id);
    f.core
        .send(to(&[&pm.id], "What does the login redirect do?"))
        .unwrap();
    reply(&f.core, &pm.id, pc, "It sends you to /home.");
    let s = current(&f, &pm.id);

    // pm is asked to wrap up; the session stays its own until it has.
    let view = f.core.reassign_session(&s, &eng.id).unwrap();
    assert_eq!(view.mate_id.as_deref(), Some(pm.id.as_str()));
    assert_eq!(current(&f, &pm.id), s);
    assert!(box_of(&f, &eng.id).is_empty());
    // The app doesn't need to wait for the owner's next message: asking
    // again changes nothing.
    f.core.reassign_due();
    answer_wrap_up(&f.core, &pm.id, pc, &mut prx, "Explained the redirect.");

    // pm cleared into a new session in the same project; eng, with nothing
    // to wrap up, went straight to the session.
    let fresh = current(&f, &pm.id);
    assert_ne!(fresh, s);
    assert_eq!(session(&f, &fresh), (pm.id.clone(), SessionState::Active));
    assert_eq!(f.core.mate_sessions(&pm.id).unwrap().len(), 1, "one clear");
    assert_eq!(current(&f, &eng.id), s);
    assert_eq!(session(&f, &s), (eng.id.clone(), SessionState::Active));
    let outcome = f.core.mate_sessions(&eng.id).unwrap();
    assert_eq!(
        outcome
            .iter()
            .find(|x| x.id == s)
            .unwrap()
            .outcome
            .as_deref(),
        Some("Explained the redirect.")
    );
}

#[tokio::test]
async fn each_refusal() {
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let (s, _pc, _prx) = pm_waiting_session(&f, &pm.id);

    assert!(matches!(
        f.core.reassign_session("se_nope", &eng.id),
        Err(CoreError::NotFound(_))
    ));
    assert!(matches!(
        f.core.reassign_session(&s, "c_nobody"),
        Err(CoreError::NotFound(_))
    ));
    assert_eq!(
        refused(f.core.reassign_session(&s, &pm.id)),
        "it is already #1 pm's session"
    );
    let helper = f
        .core
        .start_helper(
            &pm.id,
            ttyl_api::api::StartHelper {
                task: "check the docs".into(),
                name: None,
                model: None,
                agent_type: None,
            },
        )
        .unwrap();
    assert!(refused(f.core.reassign_session(&s, &helper.id))
        .ends_with("is a helper: give the session to a mate"));
    let away = f
        .core
        .create(CreateMate {
            name: Some("away".into()),
            workspace: Some(2),
            ..Default::default()
        })
        .unwrap();
    assert!(refused(f.core.reassign_session(&s, &away.id))
        .ends_with("away isn't in workspace 1's roster: invite it there first"));

    // A mate with its own session in the session's run.
    let review = named(&f.core, "review", None);
    let (ec, _erx) = connect(&f.core, &eng.id);
    let _rx = connect(&f.core, &review.id);
    f.core.send(to(&[&eng.id], "take LIN-42")).unwrap();
    let in_run = current(&f, &eng.id);
    handoff(&f.core, &eng.id, ec, "review", "Review o/r#7").unwrap();
    assert!(refused(f.core.reassign_session(&in_run, &review.id))
        .ends_with("review already has its own session in that run"));

    // An archived mate's sessions stay until it is reopened.
    let gone = named(&f.core, "gone", None);
    let theirs = current(&f, &gone.id);
    f.core.archive(&gone.id).unwrap();
    assert!(refused(f.core.reassign_session(&theirs, &eng.id))
        .ends_with("gone is archived: reopen it to move its sessions"));

    // Nothing moved, and the API says the same.
    assert_eq!(session(&f, &s).0, pm.id);
    let uri = format!("/v1/sessions/{s}/reassign");
    let body = format!(r#"{{"mate_id": "{}"}}"#, pm.id);
    assert_eq!(api_with(&f.core, "POST", &uri, &body).await.0, 409);
    let body = r#"{"mate_id": "c_nobody"}"#;
    assert_eq!(api_with(&f.core, "POST", &uri, body).await.0, 404);
    let body = format!(r#"{{"mate_id": "{}"}}"#, eng.id);
    let (status, _, out) = api_with(&f.core, "POST", &uri, &body).await;
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&out));
    let view: SessionView = serde_json::from_slice(&out).unwrap();
    assert_eq!(view.mate_id.as_deref(), Some(eng.id.as_str()));
}

/// Workspace 1 works in one folder, so pm and eng run in the same place.
fn one_folder(f: &Fixture) {
    let dir = f._dir.path().join("repo");
    std::fs::create_dir_all(&dir).unwrap();
    f.core
        .put_workspace(
            1,
            ttyl_api::api::PutWorkspace {
                dirs: Some(vec![dir.display().to_string()]),
                ..Default::default()
            },
        )
        .unwrap();
}

/// pm's waiting session, whose conversation its worker saved as `native`.
fn pm_conversation(f: &Fixture, pm: &str) -> String {
    let (pc, mut prx) = connect(&f.core, pm);
    f.core
        .send(to(&[pm], "What does the login redirect do?"))
        .unwrap();
    reply(&f.core, pm, pc, "It sends you to /home.");
    worker_saves(f, pm, "session", "native-pm");
    let s = current(f, pm);
    f.core.switch_session(pm, None).unwrap();
    answer_wrap_up(&f.core, pm, pc, &mut prx, "Explained the login redirect.");
    s
}

#[tokio::test]
async fn the_same_agent_in_the_same_folder_resumes_the_conversation() {
    let f = fixture();
    one_folder(&f);
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let s = pm_conversation(&f, &pm.id);

    f.core.reassign_session(&s, &eng.id).unwrap();
    assert_eq!(current(&f, &eng.id), s);
    assert_eq!(
        std::fs::read_to_string(resume_file(&f, &eng.id, "session")).unwrap(),
        "native-pm"
    );
    // No replay: the conversation is there. Only the note.
    let heard = heard_on_connect(&f, &eng.id);
    assert_eq!(heard.len(), 1, "{heard:?}");
    assert!(heard[0].starts_with(NOTE));
}

#[tokio::test]
async fn claude_on_an_api_key_keeps_each_mates_conversations_apart_so_it_replays() {
    let f = fixture();
    one_folder(&f);
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let s = pm_conversation(&f, &pm.id);
    std::fs::write(
        f.core.config().profiles_dir.join("default/ttyl.json"),
        r#"{"mode":"api_key"}"#,
    )
    .unwrap();

    f.core.reassign_session(&s, &eng.id).unwrap();
    assert_eq!(current(&f, &eng.id), s);
    assert!(!resume_file(&f, &eng.id, "session").exists());
    let heard = heard_on_connect(&f, &eng.id);
    assert_eq!(heard.len(), 2, "{heard:?}");
    assert!(heard[0].contains("Owner: What does the login redirect do?"));
    assert!(heard[1].starts_with(NOTE));
}

#[tokio::test]
async fn another_agent_gets_the_brief_on_what_the_first_mate_did() {
    let f = fixture();
    one_folder(&f);
    let pm = named(&f.core, "pm", None);
    let eng = f
        .core
        .create(CreateMate {
            name: Some("eng".into()),
            model: Some("codex".into()),
            ..Default::default()
        })
        .unwrap();
    let s = pm_conversation(&f, &pm.id);
    let tools = f
        ._dir
        .path()
        .join("data/mates")
        .join(&pm.id)
        .join("sdk/tools.jsonl");
    std::fs::write(&tools, "{\"at\":1,\"line\":\"ran `cargo test`\"}\n").unwrap();

    f.core.reassign_session(&s, &eng.id).unwrap();
    assert_eq!(current(&f, &eng.id), s);
    assert!(!resume_file(&f, &eng.id, "codex-thread").exists());
    let heard = heard_on_connect(&f, &eng.id);
    assert_eq!(heard.len(), 3, "{heard:?}");
    assert!(heard[0].contains("Owner: What does the login redirect do?"));
    assert!(
        heard[1].starts_with(
            "The owner gave you this session from #1 pm, who worked in it on Claude Code. \
             You carry it on with Codex"
        ),
        "{heard:?}"
    );
    assert!(heard[1].contains("What #1 pm ran and changed, oldest first:\n- ran `cargo test`"));
    assert!(heard[2].starts_with(NOTE));
}

#[tokio::test]
async fn a_withdrawn_message_the_agent_wasnt_told_of_is_told_to_the_new_mate() {
    let f = fixture();
    one_folder(&f);
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let s = pm_conversation(&f, &pm.id);
    f.core
        .lock()
        .db
        .execute(
            "UPDATE messages SET withdrawn_at = 1
             WHERE session_id = ?1 AND text = 'What does the login redirect do?'",
            [&s],
        )
        .unwrap();

    f.core.reassign_session(&s, &eng.id).unwrap();
    let heard = heard_on_connect(&f, &eng.id);
    assert_eq!(heard.len(), 1, "{heard:?}");
    assert!(heard[0].starts_with(
        "The owner withdrew their message \"What does the login redirect do?\". Don't act on it."
    ));
    assert!(heard[0].contains(NOTE));
}

fn journal(f: &Fixture, mate: &str) -> String {
    std::fs::read_to_string(
        f.core
            .config()
            .memory_dir
            .join("mates")
            .join(mate)
            .join("JOURNAL.md"),
    )
    .unwrap_or_default()
}

#[tokio::test]
async fn both_journals_are_rewritten_and_artifacts_stay_with_their_maker() {
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let (pc, mut prx) = connect(&f.core, &pm.id);
    f.core.send(to(&[&pm.id], "Sketch the login page")).unwrap();
    let (page, _) = f
        .core
        .publish_artifact(&pm.id, Path::new("/work/login.html"), b"<p>login</p>", None)
        .unwrap();
    f.core
        .grant_artifact(&page, ArtifactGrant::Message)
        .unwrap();
    reply(&f.core, &pm.id, pc, "Here it is.");
    let s = current(&f, &pm.id);
    f.core.switch_session(&pm.id, None).unwrap();
    answer_wrap_up(&f.core, &pm.id, pc, &mut prx, "Sketched the login page.");
    assert!(journal(&f, &pm.id).contains("Sketched the login page."));

    f.core.reassign_session(&s, &eng.id).unwrap();
    assert!(!journal(&f, &pm.id).contains("Sketched the login page."));
    assert!(journal(&f, &eng.id).contains("Sketched the login page."));

    // The page is still pm's, and a message from it reaches pm where it
    // is now, not the session eng has.
    let of = |mate: &str| f.core.artifacts(None, Some(mate)).unwrap().len();
    assert_eq!((of(&pm.id), of(&eng.id)), (1, 0));
    assert_eq!(f.core.artifact_session(&page).unwrap(), None);
    let fresh = current(&f, &pm.id);
    let msg = f.core.page_message(&page, "clicked sign in").unwrap();
    assert_eq!(msg.mate_id, pm.id);
    assert_eq!(msg.session.as_deref(), Some(fresh.as_str()));
    f.core.switch_due(Some(&pm.id));
    assert_eq!(current(&f, &pm.id), fresh);
}

#[tokio::test]
async fn a_runs_reassign_moves_its_active_step() {
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let eng2 = named(&f.core, "eng2", None);
    let (pc, _prx) = connect(&f.core, &pm.id);
    let (ec, mut erx) = connect(&f.core, &eng.id);
    f.core.send(to(&[&pm.id], "take LIN-42")).unwrap();
    handoff(&f.core, &pm.id, pc, "eng", "LIN-42: CSV export").unwrap();
    let step = current(&f, &eng.id);
    let runs = f.core.runs(5, false, None).unwrap();
    let run = runs[0].id.clone();
    let active = runs[0].active.clone().unwrap();
    assert_eq!(
        (active.id.as_str(), active.mate_id.as_deref()),
        (step.as_str(), Some(eng.id.as_str()))
    );

    assert!(matches!(
        f.core.reassign_run("r_nope", &eng2.id),
        Err(CoreError::NotFound(_))
    ));
    let uri = format!("/v1/runs/{run}/reassign");
    let body = format!(r#"{{"mate_id": "{}"}}"#, eng2.id);
    let (status, _, out) = api_with(&f.core, "POST", &uri, &body).await;
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&out));
    let view: SessionView = serde_json::from_slice(&out).unwrap();
    assert_eq!(view.id, step);
    assert_eq!(view.mate_id.as_deref(), Some(eng.id.as_str()));

    // eng was in it with the handoff: it wraps up and clears, and eng2 has
    // the run's step, with the handoff in its box.
    answer_wrap_up(&f.core, &eng.id, ec, &mut erx, "Read the spec.");
    assert_ne!(current(&f, &eng.id), step);
    assert_eq!(session(&f, &step).0, eng2.id);
    assert_eq!(current(&f, &eng2.id), step);
    assert!(box_of(&f, &eng2.id)
        .iter()
        .any(|(_, t)| t.starts_with("LIN-42: CSV export")));
    let runs = f.core.runs(5, false, None).unwrap();
    assert_eq!(
        runs[0].active.as_ref().unwrap().mate_id.as_deref(),
        Some(eng2.id.as_str())
    );
}

#[tokio::test]
async fn a_reassign_cut_short_by_a_restart_goes_on() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = Config {
        data_dir: dir.path().join("data"),
        profiles_dir: dir.path().join("profiles"),
        memory_dir: dir.path().join("memory"),
        channel_command: vec!["bun".into(), "x.ts".into()],
    };
    std::fs::create_dir_all(&cfg.data_dir).unwrap();
    let db_path = cfg.data_dir.join("mate.db");
    let open = || {
        let core = Core::new(
            cfg.clone(),
            Arc::new(ManualEngine),
            crate::db::open(&db_path).unwrap(),
        )
        .unwrap();
        core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
        core
    };
    let (pm, eng, s) = {
        let core = open();
        let pm = named(&core, "pm", None);
        let eng = named(&core, "eng", None);
        let (pc, _prx) = connect(&core, &pm.id);
        core.send(to(&[&pm.id], "What does the login redirect do?"))
            .unwrap();
        reply(&core, &pm.id, pc, "It sends you to /home.");
        let s = core.get(&pm.id).unwrap().session.unwrap();
        // ttyld stops while pm wraps up.
        core.reassign_session(&s, &eng.id).unwrap();
        (pm.id, eng.id, s)
    };
    let core = open();
    assert_eq!(core.get(&pm).unwrap().session.as_deref(), Some(s.as_str()));
    let (pc, mut prx) = connect(&core, &pm);
    core.tick();
    answer_wrap_up(&core, &pm, pc, &mut prx, "Explained the redirect.");
    assert_ne!(core.get(&pm).unwrap().session.as_deref(), Some(s.as_str()));
    assert_eq!(core.get(&eng).unwrap().session.as_deref(), Some(s.as_str()));
    // Once moved, nothing is left to do.
    let pending: i64 = core
        .lock()
        .db
        .query_row(
            "SELECT COUNT(*) FROM sessions WHERE reassign_to IS NOT NULL",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(pending, 0);
}

#[tokio::test]
async fn a_message_for_a_session_its_mate_no_longer_has_goes_to_its_current_one() {
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let (s, _pc, _prx) = pm_waiting_session(&f, &pm.id);
    f.core.reassign_session(&s, &eng.id).unwrap();
    let here = current(&f, &pm.id);

    // The router sent it back to that session before the owner moved it.
    let msg = {
        let mut inner = f.core.lock();
        f.core
            .deliver(
                &mut inner,
                &pm.id,
                EventKind::Chat,
                "and the logout redirect?",
                &[],
                None,
                None,
                None,
                IntoSession::Session(s.clone()),
                None,
                now_ms(),
            )
            .unwrap()
    };
    assert_eq!(msg.session.as_deref(), Some(here.as_str()));
    f.core.switch_due(Some(&pm.id));
    assert_eq!(current(&f, &pm.id), here);
}

#[tokio::test]
async fn an_owner_message_waiting_in_the_session_reaches_the_new_mates_live_box() {
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let (s, _pc, _prx) = pm_waiting_session(&f, &pm.id);
    // eng is mid-turn, so the session waits for it.
    let (_ec, _erx) = connect(&f.core, &eng.id);
    f.core.send(to(&[&eng.id], "Run the tests")).unwrap();
    // The owner's follow-up waits in that session for pm to come back.
    let msg = {
        let mut inner = f.core.lock();
        f.core
            .deliver(
                &mut inner,
                &pm.id,
                EventKind::Chat,
                "and the logout redirect?",
                &[],
                None,
                None,
                None,
                IntoSession::Session(s.clone()),
                None,
                now_ms(),
            )
            .unwrap()
    };
    assert_eq!(msg.session.as_deref(), Some(s.as_str()));
    let (_, mut stream) = f.core.subscribe();

    f.core.reassign_session(&s, &eng.id).unwrap();
    // eng hasn't moved in, but its box shows the waiting message on a GET,
    // so a live box hears it too, as eng's.
    assert_ne!(current(&f, &eng.id), s);
    assert!(box_of(&f, &eng.id).contains(&said(Role::User, "and the logout redirect?")));
    let mut heard = Vec::new();
    while let Ok(ev) = stream.try_recv() {
        if let StreamEvent::Message { message } = ev {
            if message.id == msg.id {
                assert_eq!(message.mate_id, eng.id);
                heard.push(message.text);
            }
        }
    }
    assert_eq!(heard, ["and the logout redirect?"]);
}

#[tokio::test]
async fn a_mate_whose_session_is_starting_moves_once_it_has_started() {
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let (s, _pc, _prx) = pm_waiting_session(&f, &pm.id);
    // eng is mid-turn, so the session waits for it.
    let (ec, mut erx) = connect(&f.core, &eng.id);
    f.core.send(to(&[&eng.id], "Run the tests")).unwrap();
    f.core.reassign_session(&s, &eng.id).unwrap();
    assert_eq!(session(&f, &s).0, eng.id);
    assert_ne!(current(&f, &eng.id), s);

    // Its turn ends while another switch, a wake or a restart is starting
    // its worker: the tick leaves it, as a second switch would start a
    // second worker.
    f.core.lock().live.get_mut(&eng.id).unwrap().starting = true;
    reply(&f.core, &eng.id, ec, "All green.");
    f.core.switch_due(None);
    assert_ne!(current(&f, &eng.id), s);

    // Started, it goes at the next tick, wrapping its own session up first.
    f.core.lock().live.get_mut(&eng.id).unwrap().starting = false;
    f.core.switch_due(None);
    answer_wrap_up(&f.core, &eng.id, ec, &mut erx, "Ran the tests.");
    assert_eq!(current(&f, &eng.id), s);
    let restarts = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT COUNT(*) FROM audit_log WHERE kind = 'mate_restart' AND mate_id = ?1",
            [&eng.id],
            |r| r.get::<_, i64>(0),
        )
        .unwrap();
    assert_eq!(restarts, 1);
}
