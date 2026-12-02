//! The router (docs/PROJECTS-PHASE-4.md, 4.4), with a stub quick call.

use std::time::Duration;

use super::*;
use crate::core::router::{self, Hint, Listed, Seat, Why};
use crate::engine::{Engine, LaunchSpec};
use ttyl_api::api::{
    AgentView, ModelView, PatchRouter, RouteDecision, RouteState, RouteView, RouterPick, Via,
};

/// Starts no mate; each quick call runs the test's `quick.sh`, in the
/// quick folder.
struct Scripted(PathBuf);

impl Engine for Scripted {
    fn start(&self, _spec: &LaunchSpec) -> anyhow::Result<()> {
        Ok(())
    }
    fn stop(&self, _mate_id: &str) {}
    fn alive(&self, _mate_id: &str) -> Option<bool> {
        None
    }
    fn quick_command(&self) -> Option<std::process::Command> {
        let mut c = std::process::Command::new("/bin/sh");
        c.arg(&self.0);
        Some(c)
    }
}

pub(super) fn routed_fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let core = Core::new(
        Config {
            data_dir: dir.path().join("data"),
            profiles_dir: dir.path().join("profiles"),
            memory_dir: dir.path().join("memory"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        Arc::new(Scripted(dir.path().join("quick.sh"))),
        crate::db::open_memory().unwrap(),
    )
    .unwrap();
    core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
    std::fs::create_dir_all(quick(&core)).unwrap();
    let f = Fixture { core, _dir: dir };
    script(
        &f,
        "cat > question.json; echo called >> calls; echo 'no answer set' >&2; exit 1",
    );
    f
}

fn quick(core: &Core) -> PathBuf {
    core.config().data_dir.join("quick")
}

pub(super) fn script(f: &Fixture, body: &str) {
    std::fs::write(f._dir.path().join("quick.sh"), body).unwrap();
}

/// Each quick call answers `text`, keeping what it was asked in
/// `question.json`, and counts itself in `calls`.
pub(super) fn answering(f: &Fixture, text: &str) {
    let line = serde_json::json!({ "text": text }).to_string();
    std::fs::write(quick(&f.core).join("answer.json"), format!("{line}\n")).unwrap();
    script(
        f,
        "cat > question.json; echo called >> calls; cat answer.json",
    );
}

pub(super) fn calls(f: &Fixture) -> usize {
    std::fs::read_to_string(quick(&f.core).join("calls"))
        .map(|s| s.lines().count())
        .unwrap_or(0)
}

/// The last call's rules, prompt and model.
fn asked(f: &Fixture) -> (String, String, String) {
    let q: serde_json::Value =
        serde_json::from_slice(&std::fs::read(quick(&f.core).join("question.json")).unwrap())
            .unwrap();
    let s = |k: &str| q[k].as_str().unwrap_or_default().to_owned();
    (s("system"), s("prompt"), s("model"))
}

pub(super) fn routed(f: &Fixture, n: u32, text: &str) -> SendResult {
    f.core
        .send(SendMessage {
            route: Some(n),
            ..to(&[], text)
        })
        .unwrap()
}

/// Route `id` once it is delivered.
async fn settled(f: &Fixture, id: &str) -> RouteView {
    let until = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        let r = crate::core::routes::view(&f.core.lock().db, id).unwrap();
        if r.state == RouteState::Delivered {
            return r;
        }
        assert!(std::time::Instant::now() < until, "{id} never decided");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// The deciding route a routed send returned, once decided.
pub(super) async fn decided(f: &Fixture, r: &SendResult) -> RouteView {
    assert!(r.deliveries.is_empty(), "a fixed rule placed it: {r:?}");
    let route = r.route.as_ref().expect("no route");
    assert_eq!(route.state, RouteState::Deciding);
    settled(f, &route.id).await
}

/// Route `id`'s message: its mate, text and session.
pub(super) fn message_of(f: &Fixture, id: &str) -> (String, String, Option<String>) {
    f.core
        .lock()
        .db
        .query_row(
            "SELECT m.mate_id, m.text, m.session_id FROM routes r JOIN messages m ON m.id = r.msg_id
             WHERE r.id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap()
}

/// What route `id` stored about its call: agent, model and time.
fn call_of(f: &Fixture, id: &str) -> (Option<String>, Option<String>, Option<i64>) {
    f.core
        .lock()
        .db
        .query_row(
            "SELECT agent, model, call_ms FROM routes WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap()
}

fn with_role(f: &Fixture, name: &str, role: &str) -> MateView {
    let m = in_ws(&f.core, name, None, 1);
    f.core
        .patch(
            &m.id,
            PatchMate {
                role: Some(role.into()),
                ..Default::default()
            },
        )
        .unwrap()
}

/// `pm`, `eng` and `review` in workspace 1; `pm` leads.
pub(super) fn team(f: &Fixture) -> (MateView, MateView, MateView) {
    (
        with_role(f, "pm", "plans work from Linear issues and writes specs"),
        with_role(f, "eng", "implements and fixes code in its worktree"),
        with_role(f, "review", "reviews pull requests"),
    )
}

pub(super) fn current_session(f: &Fixture, id: &str) -> String {
    f.core.get(id).unwrap().session.unwrap()
}

/// Waits for ttyld's wrap-up prompt on the mate's channel and answers it.
async fn wrap_up_with(
    f: &Fixture,
    id: &str,
    (conn, rx): &mut (u64, mpsc::UnboundedReceiver<DaemonFrame>),
    outcome: &str,
) {
    let until = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        let got = tokio::time::timeout(Duration::from_millis(100), rx.recv()).await;
        if let Ok(Some(DaemonFrame::Event { content, meta, .. })) = got {
            if meta.kind == EventKind::System && content.starts_with("Wrap up this session") {
                break;
            }
        }
        assert!(std::time::Instant::now() < until, "no wrap-up for {id}");
    }
    reply(&f.core, id, *conn, outcome);
}

async fn until_in(f: &Fixture, id: &str, session: &str) {
    let until = std::time::Instant::now() + Duration::from_secs(10);
    while current_session(f, id) != session {
        assert!(
            std::time::Instant::now() < until,
            "{id} never moved to {session}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

// ---- the prompt and its answer -----------------------------------------

fn listed(id: &str, title: &str, outcome: Option<&str>, at: i64) -> Listed {
    Listed {
        id: id.into(),
        title: title.into(),
        outcome: outcome.map(Into::into),
        updated_at: at,
    }
}

/// The prototype's roster (scripts/router-proto/router_proto.py).
fn proto_seats() -> Vec<Seat> {
    let seat = |id: &str, name: &str, role: &str, sessions: Vec<Listed>| {
        let mut sessions = sessions.into_iter();
        Seat {
            id: id.into(),
            name: name.into(),
            role: Some(role.into()),
            current: sessions.next(),
            earlier: sessions.collect(),
        }
    };
    vec![
        seat(
            "m_pm",
            "pm",
            "plans work from Linear issues and writes specs",
            vec![
                listed(
                    "se_a1",
                    "Q1 billing spec",
                    Some("spec in #12, waiting on eng"),
                    4,
                ),
                listed("se_a0", "triage Monday issues", Some("5 issues filed"), 3),
            ],
        ),
        seat(
            "m_eng",
            "eng",
            "implements and fixes code in its worktree",
            vec![
                listed("se_b2", "CSV export", None, 4),
                listed(
                    "se_b1",
                    "login redirect loop",
                    Some("fixed the redirect, #57"),
                    2,
                ),
            ],
        ),
        seat(
            "m_review",
            "review",
            "reviews pull requests",
            vec![listed("se_c1", "review #57", Some("approved"), 1)],
        ),
    ]
}

#[test]
fn the_prototypes_three_examples_route_as_it_did() {
    let mut seats = proto_seats();
    let mut hints = vec![Hint {
        who: "eng".into(),
        what: "login redirect loop: fixed the redirect, #57".into(),
    }];
    let (system, prompt) = router::prompt(
        "ttyl",
        &mut seats,
        &mut hints,
        "the login redirect is back after the deploy",
    );
    assert!(prompt.starts_with("You route one message from the owner to a mate in project ttyl."));
    for line in [
        "- pm: plans work from Linear issues and writes specs. se_a1 · Q1 billing spec · spec in #12, \
         waiting on eng | se_a0 · triage Monday issues · 5 issues filed",
        "- eng: implements and fixes code in its worktree. se_b2 · CSV export · - | se_b1 · login \
         redirect loop · fixed the redirect, #57",
        "- review: reviews pull requests. se_c1 · review #57 · approved",
        "- eng: login redirect loop: fixed the redirect, #57",
        "<<<\nthe login redirect is back after the deploy\n>>>",
        r#"{"mate": "<name>", "session": "new", "title": "<3 to 6 words>"}"#,
    ] {
        assert!(prompt.contains(line), "missing {line:?} in\n{prompt}");
    }
    // The prototype measured 1.2 to 1.3 KB for this roster.
    let size = system.len() + prompt.len();
    assert!((1_100..1_600).contains(&size), "{size} bytes");

    assert_eq!(
        router::parse(r#"{"mate": "eng", "session": "se_b1"}"#, &seats),
        Ok(RouteDecision::SwitchBack {
            mate_id: "m_eng".into(),
            session_id: "se_b1".into()
        })
    );
    assert_eq!(
        router::parse(
            r#"Sure! {"new_mate": {"name": "billing", "role": "payments and Stripe webhooks"}}"#,
            &seats
        ),
        Ok(RouteDecision::Propose {
            name: "billing".into(),
            role: "payments and Stripe webhooks".into()
        })
    );
    assert_eq!(
        router::parse("I think eng should take this one.", &seats),
        Err(Why::NoJson)
    );
    assert_eq!(Why::NoJson.to_string(), "no JSON in the answer");
}

#[test]
fn every_other_answer_is_one_decision_or_says_why() {
    let seats = proto_seats();
    let parse = |raw: &str| router::parse(raw, &seats);
    let cont = |m: &str| -> Result<RouteDecision, Why> {
        Ok(RouteDecision::Continue { mate_id: m.into() })
    };
    assert_eq!(
        parse(r#"{"mate": "eng", "session": "current"}"#),
        cont("m_eng")
    );
    assert_eq!(parse(r#"{"mate": "@Eng"}"#), cont("m_eng"));
    // Its current session's id is its current session.
    assert_eq!(
        parse(r#"{"mate": "eng", "session": "se_b2"}"#),
        cont("m_eng")
    );
    assert_eq!(
        parse(r#"{"mate": "eng", "session": "new", "title": "  CSV   import  "}"#),
        Ok(RouteDecision::Clear {
            mate_id: "m_eng".into(),
            title: Some("CSV import".into())
        })
    );
    assert_eq!(
        parse(r#"{"mate": "eng", "session": "new"}"#),
        Ok(RouteDecision::Clear {
            mate_id: "m_eng".into(),
            title: None
        })
    );
    // A proposal for a name the roster has is that mate.
    assert_eq!(
        parse(r#"{"new_mate": {"name": "review", "role": "reviews"}}"#),
        cont("m_review")
    );
    for (raw, why) in [
        (r#"{"mate": "ops"}"#, Why::NoSuchMate),
        (r#"{"mate": "eng", "session": "se_a1"}"#, Why::NoSuchSession),
        (r#"{"mate": "eng", "session": 3}"#, Why::NoSuchSession),
        (
            r#"{"new_mate": {"name": "billing"}}"#,
            Why::NewMateIncomplete,
        ),
        (
            r#"{"new_mate": {"name": "Big Name", "role": "x"}}"#,
            Why::NewMateIncomplete,
        ),
        ("{not json}", Why::NotJson),
        ("} then {", Why::NoJson),
        (r#"{"mate": "eng"} or {"mate": "pm"}"#, Why::NotJson),
    ] {
        assert_eq!(parse(raw), Err(why), "{raw}");
    }
    assert_eq!(router::parse("1 {} 2", &[]), Err(Why::NoSuchMate));
}

#[test]
fn the_8_kb_cap_drops_older_sessions_first() {
    let mut seats: Vec<Seat> = (0..9)
        .map(|i| Seat {
            id: format!("m{i}"),
            name: format!("mate{i}"),
            role: Some("x".repeat(100)),
            current: Some(listed(&format!("se_{i}_now"), &"t".repeat(60), None, 100)),
            earlier: (0..5)
                .map(|j| {
                    listed(
                        &format!("se_{i}_{j}"),
                        &"t".repeat(60),
                        Some(&"o".repeat(120)),
                        // Newest first; mate i's sessions are older for a
                        // higher i.
                        90 - j - 10 * i as i64,
                    )
                })
                .collect(),
        })
        .collect();
    let mut hints = vec![
        Hint {
            who: "mate1".into(),
            what: "h".repeat(240),
        };
        5
    ];
    let (system, prompt) = router::prompt("ttyl", &mut seats, &mut hints, &"m".repeat(500));
    assert!(system.len() + prompt.len() <= router::MAX_PROMPT_BYTES);
    // Every current session and every hint stays; the oldest sessions went.
    assert!(seats.iter().all(|s| s.current.is_some()));
    assert_eq!(hints.len(), 5);
    let kept: Vec<i64> = seats
        .iter()
        .flat_map(|s| s.earlier.iter().map(|l| l.updated_at))
        .collect();
    let dropped = 45 - kept.len();
    assert!(dropped > 0, "nothing was cut");
    let newest_dropped = (0..9)
        .flat_map(|i| (0..5).map(move |j| 90 - j - 10 * i))
        .filter(|at| !kept.contains(at))
        .max()
        .unwrap();
    assert!(
        kept.iter().all(|at| *at > newest_dropped),
        "a newer session went before an older one"
    );
    assert!(prompt.contains("se_0_0") && !prompt.contains("se_8_4"));
}

fn agent(
    id: &str,
    installed: bool,
    keeps_history: bool,
    models: &[(Option<&str>, &str)],
) -> AgentView {
    AgentView {
        id: id.into(),
        label: id.into(),
        maker: String::new(),
        installed,
        effort: false,
        models: models
            .iter()
            .map(|(id, hint)| ModelView {
                id: id.map(Into::into),
                label: String::new(),
                hint: (*hint).into(),
            })
            .collect(),
        keeps_history,
    }
}

#[test]
fn auto_picks_claude_else_an_agent_that_keeps_no_history_else_the_leads() {
    let claude = |installed| {
        agent(
            "claude",
            installed,
            false,
            &[
                (None, "the profile's model"),
                (Some("opus"), "most capable"),
                (Some("haiku"), "Fastest for quick answers"),
            ],
        )
    };
    let codex = |installed| {
        agent(
            "codex",
            installed,
            false,
            &[
                (Some("codex"), "its default model"),
                (Some("codex/gpt-5.5-mini"), "fastest"),
            ],
        )
    };
    let gemini = agent(
        "gemini",
        true,
        true,
        &[
            (Some("gemini"), "its default model"),
            (Some("gemini/gemini-3.5-flash-lite"), ""),
        ],
    );
    let cursor = agent(
        "cursor",
        true,
        true,
        &[
            (Some("cursor"), "its default model"),
            (Some("cursor/auto"), ""),
        ],
    );
    let pick = |agent: &str, model: Option<&str>| RouterPick {
        agent: agent.into(),
        model: model.map(Into::into),
    };
    let all = [claude(true), codex(true), gemini.clone(), cursor.clone()];
    assert_eq!(
        router::resolve(None, &all, Some("gemini")),
        pick("claude", Some("haiku"))
    );
    let no_claude = [claude(false), codex(true), gemini.clone()];
    assert_eq!(
        router::resolve(None, &no_claude, None),
        pick("codex", Some("codex/gpt-5.5-mini"))
    );
    // An agent that keeps history is never Auto's: the lead's agent is.
    let neither = [claude(false), codex(false), gemini.clone(), cursor.clone()];
    assert_eq!(router::auto(&neither), None);
    assert_eq!(
        router::resolve(None, &neither, Some("gemini/gemini-3-pro")),
        pick("gemini", Some("gemini"))
    );
    assert_eq!(
        router::resolve(None, &neither, Some("cursor")),
        pick("cursor", Some("cursor/auto"))
    );
    // A saved pick wins over Auto.
    let saved = pick("gemini", Some("gemini/gemini-3.5-flash-lite"));
    assert_eq!(router::resolve(Some(&saved), &all, None), saved);
}

// ---- routing -----------------------------------------------------------

#[tokio::test]
async fn a_project_with_no_mate_starts_one_and_a_lone_mate_takes_it_with_no_call() {
    let f = routed_fixture();
    answering(&f, r#"{"mate": "nobody"}"#);
    let r = routed(&f, 2, "sort my invoices");
    let new = r.created[0].clone();
    assert_eq!(f.core.get(&new).unwrap().workspace, 2);
    let route = f.core.messages(&new, None, 5).unwrap()[0]
        .route
        .clone()
        .unwrap();
    assert_eq!((route.rule, route.workspace), (RouteRule::New, 2));

    let r = routed(&f, 2, "and the receipts");
    assert!(r.created.is_empty() && r.route.is_none());
    assert_eq!(r.deliveries[0].mate_id, new);
    let route = f.core.messages(&new, None, 5).unwrap()[1]
        .route
        .clone()
        .unwrap();
    assert_eq!(
        (route.rule, route.decision),
        (
            RouteRule::OnlyMate,
            Some(RouteDecision::Continue { mate_id: new })
        )
    );
    assert_eq!(calls(&f), 0);
}

#[tokio::test]
async fn the_routers_pick_continues_its_current_session() {
    let f = routed_fixture();
    let (pm, _eng, _review) = team(&f);
    answering(&f, r#"{"mate": "pm", "session": "current"}"#);
    let r = routed(&f, 1, "write the spec for CSV export");
    let route = decided(&f, &r).await;
    assert_eq!(route.rule, RouteRule::Router);
    assert_eq!(
        route.decision,
        Some(RouteDecision::Continue {
            mate_id: pm.id.clone()
        })
    );
    assert_eq!(route.why, None);
    let (mate, text, session) = message_of(&f, &route.id);
    assert_eq!(
        (mate.as_str(), text.as_str()),
        (pm.id.as_str(), "write the spec for CSV export")
    );
    assert_eq!(session, Some(current_session(&f, &pm.id)));
    // The box shows the route on the message.
    let shown = f.core.messages(&pm.id, None, 5).unwrap().pop().unwrap();
    assert_eq!(shown.route.as_deref(), Some(&route));

    let (system, prompt, _) = asked(&f);
    assert!(system.contains("JSON"));
    for line in [
        "- pm: plans work from Linear issues and writes specs. se_",
        "- eng: implements and fixes code in its worktree. se_",
        "- review: reviews pull requests. se_",
        "<<<\nwrite the spec for CSV export\n>>>",
    ] {
        assert!(prompt.contains(line), "missing {line:?} in\n{prompt}");
    }
}

#[tokio::test]
async fn a_switch_back_and_a_clear_wait_in_their_session_and_the_mate_moves_there() {
    let f = routed_fixture();
    let (_pm, eng, _review) = team(&f);
    // eng fixed a login redirect loop in a session it has since cleared.
    let (conn, mut rx) = connect(&f.core, &eng.id);
    f.core.send(to(&[&eng.id], "login redirect loop")).unwrap();
    let old = current_session(&f, &eng.id);
    f.core.switch_session(&eng.id, None).unwrap();
    answer_wrap_up(&f.core, &eng.id, conn, &mut rx, "fixed the redirect, #57");
    let now = current_session(&f, &eng.id);
    assert_ne!(now, old);

    answering(&f, &format!(r#"{{"mate": "eng", "session": "{old}"}}"#));
    let r = routed(&f, 1, "the login redirect is back after the deploy");
    let route = decided(&f, &r).await;
    assert_eq!(
        route.decision,
        Some(RouteDecision::SwitchBack {
            mate_id: eng.id.clone(),
            session_id: old.clone()
        })
    );
    assert_eq!(route.session_title.as_deref(), Some("login redirect loop"));
    assert_eq!(message_of(&f, &route.id).2, Some(old.clone()));
    // The router saw that session, and recall found it.
    let (_, prompt, _) = asked(&f);
    assert!(
        prompt.contains(&format!(
            "{old} · login redirect loop · fixed the redirect, #57"
        )),
        "{prompt}"
    );
    assert!(
        prompt.contains(&format!("- eng: session {old} · login redirect loop")),
        "{prompt}"
    );
    until_in(&f, &eng.id, &old).await;
    // Its worker starts there and gets the message.
    let mut chan = connect(&f.core, &eng.id);
    reply(&f.core, &eng.id, chan.0, "Looking again.");

    answering(
        &f,
        r#"{"mate": "eng", "session": "new", "title": "CSV export"}"#,
    );
    let r = routed(&f, 1, "add a CSV export to the invoices page");
    let route = decided(&f, &r).await;
    wrap_up_with(
        &f,
        &eng.id,
        &mut chan,
        "the redirect came back with the deploy",
    )
    .await;
    assert_eq!(
        route.decision,
        Some(RouteDecision::Clear {
            mate_id: eng.id.clone(),
            title: Some("CSV export".into())
        })
    );
    assert_eq!(route.session_title.as_deref(), Some("CSV export"));
    let fresh = message_of(&f, &route.id).2.unwrap();
    assert!(fresh != old && fresh != now);
    until_in(&f, &eng.id, &fresh).await;
    let listed = f.core.mate_sessions(&eng.id).unwrap();
    let s = listed.iter().find(|s| s.id == fresh).unwrap();
    assert_eq!((s.title.as_str(), s.workspace), ("CSV export", 1));
}

#[tokio::test]
async fn every_failure_goes_to_the_lead_with_why() {
    let f = routed_fixture();
    let (pm, eng, _review) = team(&f);
    let lead = |route: &RouteView| {
        (
            route.rule,
            route.decision.clone(),
            route.why.clone().unwrap_or_default(),
        )
    };
    let to_pm = |why: &str| {
        (
            RouteRule::Lead,
            Some(RouteDecision::Continue {
                mate_id: pm.id.clone(),
            }),
            why.to_owned(),
        )
    };
    for (answer, why) in [
        ("I think eng should take this one.", "no JSON in the answer"),
        (r#"{"mate": "ops"}"#, "no such mate"),
        (
            r#"{"mate": "eng", "session": "se_nope"}"#,
            "no such session for that mate",
        ),
        (
            r#"{"new_mate": {"name": "billing", "role": "payments"}}"#,
            "proposals come with 4.6",
        ),
    ] {
        answering(&f, answer);
        let route = decided(&f, &routed(&f, 1, "set up Stripe webhooks")).await;
        assert_eq!(lead(&route), to_pm(why), "{answer}");
        assert_eq!(message_of(&f, &route.id).0, pm.id);
    }
    // The call fails.
    script(
        &f,
        "cat > /dev/null; echo 'ttyl-sdk ask: out of quota' >&2; exit 1",
    );
    let route = decided(&f, &routed(&f, 1, "ship it")).await;
    assert_eq!(lead(&route), to_pm("error: out of quota"));
    // No answer by the deadline.
    f.core
        .router_deadline_ms
        .store(200, std::sync::atomic::Ordering::Relaxed);
    script(&f, "cat > /dev/null; sleep 5; echo '{\"text\": \"{}\"}'");
    let r = routed(&f, 1, "ship it again");
    let began = std::time::Instant::now();
    let route = decided(&f, &r).await;
    assert!(began.elapsed() < Duration::from_secs(3));
    assert_eq!(lead(&route), to_pm("timeout"));
    // The owner's pick of a lead is the lead.
    f.core
        .patch_workspace(
            1,
            ttyl_api::api::PatchWorkspace {
                lead: Some(Some(eng.id.clone())),
            },
        )
        .unwrap();
    let route = decided(&f, &routed(&f, 1, "ship it once more")).await;
    assert_eq!(message_of(&f, &route.id).0, eng.id);
    assert_eq!(route.why.as_deref(), Some("timeout"));
}

#[tokio::test]
async fn routed_messages_keep_their_order() {
    let f = routed_fixture();
    let (_pm, eng, _review) = team(&f);
    answering(&f, r#"{"mate": "eng"}"#);
    // The first call is the slow one: decided side by side, the second
    // would land first.
    script(
        &f,
        "cat > question.json; echo called >> calls; \
         if [ \"$(wc -l < calls)\" -eq 1 ]; then sleep 0.6; fi; cat answer.json",
    );
    let first = routed(&f, 1, "first");
    let second = routed(&f, 1, "second");
    assert_eq!(second.route.as_ref().unwrap().state, RouteState::Deciding);
    decided(&f, &first).await;
    decided(&f, &second).await;
    let texts: Vec<String> = f
        .core
        .messages(&eng.id, None, 10)
        .unwrap()
        .into_iter()
        .map(|m| m.text)
        .collect();
    assert_eq!(texts, ["first", "second"]);
    assert_eq!(calls(&f), 2);
}

#[tokio::test]
async fn a_sleeping_lead_stays_asleep_and_the_saved_pick_decides() {
    let f = routed_fixture();
    let (pm, eng, _review) = team(&f);
    f.core.sleep_now(&pm.id);
    assert!(f.core.get(&pm.id).unwrap().asleep);
    f.core
        .set_router(PatchRouter {
            pick: Some(RouterPick {
                agent: "gemini".into(),
                model: Some("gemini/gemini-3.5-flash-lite".into()),
            }),
        })
        .unwrap();
    answering(&f, r#"{"mate": "eng"}"#);
    let route = decided(&f, &routed(&f, 1, "fix the flaky test")).await;
    assert_eq!(message_of(&f, &route.id).0, eng.id);
    assert!(
        f.core.get(&pm.id).unwrap().asleep,
        "the router woke its lead"
    );
    assert_eq!(asked(&f).2, "gemini/gemini-3.5-flash-lite");
    let (agent, model, ms) = call_of(&f, &route.id);
    assert_eq!(agent.as_deref(), Some("gemini"));
    assert_eq!(model.as_deref(), Some("gemini/gemini-3.5-flash-lite"));
    assert!(ms.is_some());
    assert_eq!(f.core.router().pick.unwrap().agent, "gemini");

    // Back to Auto; a model of another agent isn't a pick.
    assert!(f
        .core
        .set_router(PatchRouter { pick: None })
        .unwrap()
        .pick
        .is_none());
    let wrong = f.core.set_router(PatchRouter {
        pick: Some(RouterPick {
            agent: "claude".into(),
            model: Some("codex/gpt-5.5".into()),
        }),
    });
    assert!(matches!(wrong, Err(CoreError::BadRequest(_))));
}

#[tokio::test]
async fn a_named_target_never_routes() {
    let f = routed_fixture();
    let (pm, _eng, _review) = team(&f);
    let r = f
        .core
        .send(SendMessage {
            route: Some(1),
            via: Some(Via::Sticky),
            ..to(&[&pm.id], "hi")
        })
        .unwrap();
    assert_eq!(r.deliveries[0].mate_id, pm.id);
    let shown = f.core.messages(&pm.id, None, 5).unwrap().pop().unwrap();
    assert_eq!(shown.route.unwrap().rule, RouteRule::Sticky);
    assert_eq!(calls(&f), 0);
}
