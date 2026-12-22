//! The router (docs/PROJECTS-PHASE-4.md, 4.4), with a stub quick call.

// Most tests here run a /bin/sh script as the quick-call worker, so on
// Windows, where they are left out, their helpers go unused.
#![cfg_attr(not(unix), allow(dead_code, unused_imports))]

use std::time::Duration;

use super::*;
use crate::core::recall::BacklogHit;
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
    routed_fixture_with_db(|_| crate::db::open_memory().unwrap())
}

pub(super) fn routed_fixture_with_db(db: impl FnOnce(&Path) -> rusqlite::Connection) -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let core = Core::new(
        Config {
            data_dir: dir.path().join("data"),
            profiles_dir: dir.path().join("profiles"),
            memory_dir: dir.path().join("memory"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        Arc::new(Scripted(dir.path().join("quick.sh"))),
        db(dir.path()),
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
pub(super) fn asked(f: &Fixture) -> (String, String, String) {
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
pub(super) async fn wrap_up_with(
    f: &Fixture,
    id: &str,
    (conn, rx): &mut (u64, mpsc::UnboundedReceiver<DaemonFrame>),
    outcome: &str,
) {
    wrap_up_asked(id, rx).await;
    reply(&f.core, id, *conn, outcome);
}

/// Waits for ttyld's wrap-up prompt on mate `id`'s channel.
pub(super) async fn wrap_up_asked(id: &str, rx: &mut mpsc::UnboundedReceiver<DaemonFrame>) {
    let until = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        let got = tokio::time::timeout(Duration::from_millis(100), rx.recv()).await;
        if let Ok(Some(DaemonFrame::Event { content, meta, .. })) = got {
            if meta.kind == EventKind::System && content.starts_with("Wrap up this session") {
                return;
            }
        }
        assert!(std::time::Instant::now() < until, "no wrap-up for {id}");
    }
}

pub(super) async fn until_in(f: &Fixture, id: &str, session: &str) {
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
        &mut vec![],
        &mut hints,
        "the login redirect is back after the deploy",
    );
    assert!(prompt.starts_with("You route one message from the owner to a mate in project ttyl."));
    // With no backlog session found, the prompt has no backlog to offer.
    assert!(!prompt.contains("acklog"), "{prompt}");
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
        router::parse(r#"{"mate": "eng", "session": "se_b1"}"#, &seats, &[]),
        Ok(RouteDecision::SwitchBack {
            mate_id: "m_eng".into(),
            session_id: "se_b1".into()
        })
    );
    assert_eq!(
        router::parse(
            r#"Sure! {"new_mate": {"name": "billing", "role": "payments and Stripe webhooks"}}"#,
            &seats,
            &[]
        ),
        Ok(RouteDecision::Propose {
            name: "billing".into(),
            role: "payments and Stripe webhooks".into(),
            mate_id: None
        })
    );
    assert_eq!(
        router::parse("I think eng should take this one.", &seats, &[]),
        Err(Why::NoJson)
    );
    assert_eq!(Why::NoJson.to_string(), "no JSON in the answer");
}

#[test]
fn every_other_answer_is_one_decision_or_says_why() {
    let seats = proto_seats();
    let parse = |raw: &str| router::parse(raw, &seats, &[]);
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
    assert_eq!(router::parse("1 {} 2", &[], &[]), Err(Why::NoSuchMate));
}

/// Nine mates with long roles and five long sessions each: more than 8 KB.
fn full_seats() -> Vec<Seat> {
    (0..9)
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
        .collect()
}

fn full_hints() -> Vec<Hint> {
    vec![
        Hint {
            who: "mate1".into(),
            what: "h".repeat(240),
        };
        5
    ]
}

#[test]
fn the_8_kb_cap_drops_older_sessions_first() {
    let mut seats = full_seats();
    let mut hints = full_hints();
    let (system, prompt) = router::prompt(
        "ttyl",
        &mut seats,
        &mut vec![],
        &mut hints,
        &"m".repeat(500),
    );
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

// ---- the backlog (docs/PROJECTS-PHASE-5.md, 5.6) ------------------------

/// 12 Nov 2025, noon UTC: the same day in every timezone a test runs in.
const LAST: i64 = 1_762_948_800_000;

fn hit(id: &str, title: &str) -> BacklogHit {
    BacklogHit {
        session: id.into(),
        title: title.into(),
        agent: "codex".into(),
        last_active: LAST,
    }
}

#[test]
fn a_backlog_hit_is_listed_after_the_roster_and_its_id_is_a_pick_up() {
    let mut seats = proto_seats();
    let mut backlog = vec![hit("se_k1", "login redirect loop")];
    let (system, prompt) = router::prompt(
        "ttyl",
        &mut seats,
        &mut backlog,
        &mut vec![],
        "the login redirect is back after the deploy",
    );
    for line in [
        "- review: reviews pull requests. se_c1 · review #57 · approved\n\n\
         Backlog sessions recall found for this message, nobody's yet (id · title · agent · \
         last active):\n- se_k1 · login redirect loop · Codex · 2025-11-12\n\n\
         The recall index for this message",
        "{\"mate\": \"<name>\", \"session\": \"<a session id listed above for that mate>\"}\n\
         {\"mate\": \"<name>\", \"session\": \"<a backlog id listed above>\"}\n\
         {\"mate\": \"<name>\", \"session\": \"new\"",
        "Pick up a backlog session when the message continues its work and no mate's own \
         session does, and give it to the mate whose role fits.",
    ] {
        assert!(prompt.contains(line), "missing {line:?} in\n{prompt}");
    }
    assert!(system.len() + prompt.len() < 1_900, "{prompt}");

    let parse = |raw: &str, backlog: &[BacklogHit]| router::parse(raw, &seats, backlog);
    let pick_up = |m: &str| -> Result<RouteDecision, Why> {
        Ok(RouteDecision::PickUp {
            mate_id: m.into(),
            session_id: "se_k1".into(),
        })
    };
    assert_eq!(
        parse(r#"{"mate": "eng", "session": "se_k1"}"#, &backlog),
        pick_up("m_eng")
    );
    // Nobody has it yet, so any mate can pick it up.
    assert_eq!(
        parse(r#"{"mate": "@pm", "session": " se_k1 "}"#, &backlog),
        pick_up("m_pm")
    );
    // A backlog id it didn't list is no session at all.
    for (raw, listed) in [
        (r#"{"mate": "eng", "session": "se_k2"}"#, &backlog[..]),
        (r#"{"mate": "eng", "session": "se_k1"}"#, &[][..]),
    ] {
        assert_eq!(parse(raw, listed), Err(Why::NoSuchSession), "{raw}");
    }
}

#[test]
fn the_8_kb_cap_drops_backlog_lines_before_older_sessions() {
    // Three long backlog titles, each cut to one line of 60 characters,
    // fit beside the prototype's roster.
    let long = |i: usize| {
        hit(
            &format!("se_k{i}"),
            &format!("login\n{}", "redirect ".repeat(300)),
        )
    };
    let mut seats = proto_seats();
    let mut backlog: Vec<BacklogHit> = (0..3).map(long).collect();
    let (system, prompt) = router::prompt(
        "ttyl",
        &mut seats,
        &mut backlog,
        &mut full_hints(),
        &"m".repeat(2_000),
    );
    assert!(system.len() + prompt.len() <= router::MAX_PROMPT_BYTES);
    assert_eq!(backlog.len(), 3);
    for i in 0..3 {
        let line = format!(
            "- se_k{i} · login redirect redirect redirect redirect redirect redirect… · Codex · \
             2025-11-12\n"
        );
        assert!(prompt.contains(&line), "missing {line:?} in\n{prompt}");
    }

    // Beside a roster that doesn't fit, they go first, and the same older
    // sessions go as with no backlog.
    let kept = |backlog: &mut Vec<BacklogHit>| {
        let mut seats = full_seats();
        let (system, prompt) = router::prompt(
            "ttyl",
            &mut seats,
            backlog,
            &mut full_hints(),
            &"m".repeat(500),
        );
        assert!(system.len() + prompt.len() <= router::MAX_PROMPT_BYTES);
        let kept: Vec<String> = seats
            .iter()
            .flat_map(|s| s.earlier.iter().map(|l| l.id.clone()))
            .collect();
        (kept, prompt)
    };
    let mut backlog: Vec<BacklogHit> = (0..3).map(long).collect();
    let (with, prompt) = kept(&mut backlog);
    assert!(backlog.is_empty(), "{backlog:?}");
    assert!(!prompt.contains("se_k0") && !prompt.contains("backlog id"));
    assert_eq!(with, kept(&mut vec![]).0);
}

#[test]
fn every_title_and_role_reaches_the_prompt_as_written_on_one_line() {
    let mut seats = proto_seats();
    seats[0].role = Some("plans {roster}\nand writes specs".into());
    seats[1].current.as_mut().unwrap().title = "fix {message} and {recall}".into();
    let mut backlog = vec![hit("se_k1", "the {project}\n  login loop")];
    let mut hints = vec![Hint {
        who: "eng".into(),
        what: "{message}\nleaked".into(),
    }];
    let (_, prompt) = router::prompt(
        "{shelf} ttyl",
        &mut seats,
        &mut backlog,
        &mut hints,
        "the owner's own words",
    );
    for line in [
        "in project {shelf} ttyl.",
        "- pm: plans {roster} and writes specs. se_a1",
        "se_b2 · fix {message} and {recall} · - | se_b1",
        "- se_k1 · the {project} login loop · Codex",
        "- eng: {message} leaked\n",
    ] {
        assert!(prompt.contains(line), "missing {line:?} in\n{prompt}");
    }
    assert_eq!(
        prompt.matches("the owner's own words").count(),
        1,
        "{prompt}"
    );
}

/// A Codex conversation titled `title`, put in project 1's backlog as an
/// import puts it: the owner asked `asked`, the agent answered. Its
/// session.
pub(super) fn shelved(f: &Fixture, native: &str, title: &str, asked: &str) -> String {
    let source = format!("/nowhere/rollout-{native}.jsonl");
    shelved_on(f, "codex", &source, native, title, asked)
}

/// [`shelved`], a conversation of `agent` that the import read from
/// `source`: a transcript's path, or `acp` for an ACP agent's list.
pub(super) fn shelved_on(
    f: &Fixture,
    agent: &str,
    source: &str,
    native: &str,
    title: &str,
    asked: &str,
) -> String {
    use crate::core::backlog::{put, Entry, History, HistoryState, Said};
    let said = |owner: bool, text: &str, at: i64| Said {
        owner,
        text: text.into(),
        at,
    };
    let entry = Entry {
        workspace: 1,
        agent: agent.into(),
        native_id: native.into(),
        carries: Vec::new(),
        folder: "/src/shop".into(),
        gone: false,
        title: title.into(),
        source: source.into(),
        stamp: "1:1:1:1".into(),
        last_active: LAST,
    };
    let history = History {
        messages: vec![
            said(true, asked, LAST - 3_600_000),
            said(false, "The callback sets the cookie twice.", LAST),
        ],
        state: HistoryState::Full,
    };
    let db = &f.core.lock().db;
    put(db, &entry, &history).unwrap();
    db.query_row(
        "SELECT session_id FROM imports WHERE native_id = ?1",
        [native],
        |r| r.get(0),
    )
    .unwrap()
}

/// The router's answer that mate `mate` picks up session `s`.
pub(super) fn pick(mate: &str, s: &str) -> String {
    format!(r#"{{"mate": "{mate}", "session": "{s}"}}"#)
}

/// Mate `mate`'s box, as the app lists it: who said what.
pub(super) fn box_of(f: &Fixture, mate: &str) -> Vec<(Role, String)> {
    f.core
        .messages(mate, None, 100)
        .unwrap()
        .into_iter()
        .filter(|m| !m.wrap_up)
        .map(|m| (m.role, m.text))
        .collect()
}

pub(super) const PICKED: &str =
    "Picked up “login redirect loop” from the backlog: it ran in Codex until 12 Nov";
pub(super) const ASKED: &str = "the login redirect loops after the oauth callback";
pub(super) const SENT: &str = "the login redirect is back after the deploy";

fn agent(
    id: &str,
    installed: bool,
    keeps_history: bool,
    models: &[(Option<&str>, &str)],
) -> AgentView {
    AgentView {
        catalog: Default::default(),
        id: id.into(),
        label: id.into(),
        maker: String::new(),
        installed,
        effort: false,
        models: models
            .iter()
            .map(|(id, hint)| ModelView {
                id: id.map(Into::into),
                hint: (*hint).into(),
                ..Default::default()
            })
            .collect(),
        keeps_history,
        router: id != "antigravity",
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
        Some(pick("claude", Some("haiku")))
    );
    let no_claude = [claude(false), codex(true), gemini.clone()];
    assert_eq!(
        router::resolve(None, &no_claude, None),
        Some(pick("codex", Some("codex/gpt-5.5-mini")))
    );
    // An agent that keeps history is never Auto's: the lead's agent is.
    let neither = [claude(false), codex(false), gemini.clone(), cursor.clone()];
    assert_eq!(router::auto(&neither), None);
    assert_eq!(
        router::resolve(None, &neither, Some("gemini/gemini-3-pro")),
        Some(pick("gemini", Some("gemini")))
    );
    assert_eq!(
        router::resolve(None, &neither, Some("cursor")),
        Some(pick("cursor", Some("cursor/auto")))
    );
    // A saved pick wins over Auto.
    let saved = pick("gemini", Some("gemini/gemini-3.5-flash-lite"));
    assert_eq!(router::resolve(Some(&saved), &all, None), Some(saved));

    // Antigravity is never picked for the router: a saved pick is ignored,
    // an Antigravity lead falls back to another installed router-eligible
    // agent, and when only Antigravity is installed resolve returns None.
    let agy = agent(
        "antigravity",
        true,
        true,
        &[(Some("antigravity"), "its default model")],
    );
    let agy_pick = pick("antigravity", Some("antigravity"));
    assert_eq!(
        router::resolve(Some(&agy_pick), &[claude(true), agy.clone()], None),
        Some(pick("claude", Some("haiku")))
    );
    assert_eq!(
        router::resolve(
            None,
            &[claude(false), codex(false), agy.clone(), gemini.clone()],
            Some("antigravity"),
        ),
        Some(pick("gemini", Some("gemini")))
    );
    assert_eq!(
        router::resolve(
            None,
            &[claude(false), codex(false), agy],
            Some("antigravity"),
        ),
        None
    );
}

// ---- routing -----------------------------------------------------------

#[tokio::test]
async fn a_project_with_no_mate_starts_one_and_a_lone_mate_takes_it_with_no_call() {
    let f = routed_fixture();
    // Crew is on by default (#868); this is the plain router path, Crew off.
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO workspaces (n, updated_at, crew) VALUES (2, 0, 0)",
            [],
        )
        .unwrap();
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

/// Forces `land_new`: a team is routable at send time (so the router must
/// call out, carrying the requested model on the route), but every mate is
/// gone by the time the call returns, so nothing is left to fall back to.
#[tokio::test]
#[cfg(unix)]
async fn land_new_uses_the_routes_requested_model() {
    let f = routed_fixture();
    let (pm, eng, review) = team(&f);
    answering(&f, r#"{"mate": "nobody"}"#);
    script(
        &f,
        "cat > question.json; echo called >> calls; sleep 0.4; cat answer.json",
    );
    let r = f
        .core
        .send(SendMessage {
            route: Some(1),
            new_model: Some("opus".into()),
            ..to(&[], "spin up billing")
        })
        .unwrap();
    while calls(&f) < 1 {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    f.core.archive(&pm.id).unwrap();
    f.core.archive(&eng.id).unwrap();
    f.core.archive(&review.id).unwrap();
    let route = decided(&f, &r).await;
    assert_eq!(route.rule, RouteRule::New);
    let mate_id = match route.decision {
        Some(RouteDecision::Continue { mate_id }) => mate_id,
        other => panic!("not a Continue: {other:?}"),
    };
    assert_eq!(f.core.get(&mate_id).unwrap().model.as_deref(), Some("opus"));
}

#[tokio::test]
async fn a_bad_model_on_a_routed_send_is_refused_before_a_route_is_opened() {
    let f = routed_fixture();
    let (_pm, _eng, _review) = team(&f);
    let before: i64 = f
        .core
        .lock()
        .db
        .query_row("SELECT COUNT(*) FROM routes", [], |r| r.get(0))
        .unwrap();
    let err = f.core.send(SendMessage {
        route: Some(1),
        new_model: Some("Not-Valid".into()),
        ..to(&[], "spin up billing")
    });
    assert!(matches!(err, Err(CoreError::BadRequest(_))), "{err:?}");
    let after: i64 = f
        .core
        .lock()
        .db
        .query_row("SELECT COUNT(*) FROM routes", [], |r| r.get(0))
        .unwrap();
    assert_eq!(before, after, "a refused model left a route row behind");
}

#[tokio::test]
#[cfg(unix)]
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
#[cfg(unix)]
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

/// Where a route the router couldn't decide went: its rule, its mate and
/// why.
fn fell_back(f: &Fixture, route: &RouteView) -> (RouteRule, String, String) {
    let mate = message_of(f, &route.id).0;
    assert_eq!(
        route.decision,
        Some(RouteDecision::Continue {
            mate_id: mate.clone()
        })
    );
    (route.rule, mate, route.why.clone().unwrap_or_default())
}

#[tokio::test]
#[cfg(unix)]
async fn every_failure_goes_to_the_mate_the_owner_messaged_last_with_why() {
    let f = routed_fixture();
    let (_pm, eng, _review) = team(&f);
    f.core
        .send(to(&[&eng.id], "the CSV totals are off"))
        .unwrap();
    let to_eng = |why: &str| (RouteRule::LastUsed, eng.id.clone(), why.to_owned());
    for (answer, why) in [
        ("I think eng should take this one.", "no JSON in the answer"),
        (r#"{"mate": "ops"}"#, "no such mate"),
        (
            r#"{"mate": "eng", "session": "se_nope"}"#,
            "no such session for that mate",
        ),
    ] {
        answering(&f, answer);
        let route = decided(&f, &routed(&f, 1, "set up Stripe webhooks")).await;
        assert_eq!(fell_back(&f, &route), to_eng(why), "{answer}");
    }
    // The call fails.
    script(
        &f,
        "cat > /dev/null; echo 'ttyl-sdk ask: out of quota' >&2; exit 1",
    );
    let route = decided(&f, &routed(&f, 1, "ship it")).await;
    assert_eq!(fell_back(&f, &route), to_eng("error: out of quota"));
    // No answer by the deadline.
    f.core
        .router_deadline_ms
        .store(200, std::sync::atomic::Ordering::Relaxed);
    script(&f, "cat > /dev/null; sleep 5; echo '{\"text\": \"{}\"}'");
    let r = routed(&f, 1, "ship it again");
    let began = std::time::Instant::now();
    let route = decided(&f, &r).await;
    assert!(began.elapsed() < Duration::from_secs(3));
    assert_eq!(fell_back(&f, &route), to_eng("timeout"));
}

#[tokio::test]
#[cfg(unix)]
async fn with_no_mate_messaged_a_failure_goes_to_the_lead_and_then_stays_there() {
    let f = routed_fixture();
    let (_pm, eng, _review) = team(&f);
    // The owner's pick of a lead is the lead.
    f.core
        .patch_workspace(
            1,
            ttyl_api::api::PatchWorkspace {
                lead: Some(Some(eng.id.clone())),
            },
        )
        .unwrap();
    answering(&f, r#"{"mate": "ops"}"#);
    let route = decided(&f, &routed(&f, 1, "set up Stripe webhooks")).await;
    assert_eq!(
        fell_back(&f, &route),
        (RouteRule::Lead, eng.id.clone(), "no such mate".into())
    );
    // That message was the owner's last: the next failure follows it.
    let route = decided(&f, &routed(&f, 1, "and the refunds")).await;
    assert_eq!(
        fell_back(&f, &route),
        (RouteRule::LastUsed, eng.id.clone(), "no such mate".into())
    );
}

#[tokio::test]
#[cfg(unix)]
async fn a_failure_skips_a_last_messaged_mate_that_moved_or_closed() {
    let f = routed_fixture();
    let (pm, eng, review) = team(&f);
    with_role(&f, "docs", "writes the docs");
    f.core.send(to(&[&review.id], "review #12")).unwrap();
    f.core.send(to(&[&eng.id], "fix #12")).unwrap();
    answering(&f, r#"{"mate": "ops"}"#);
    // eng moved to another project: review was messaged last of the rest.
    f.core
        .patch(
            &eng.id,
            PatchMate {
                workspace: Some(2),
                ..Default::default()
            },
        )
        .unwrap();
    let route = decided(&f, &routed(&f, 1, "who broke the build?")).await;
    assert_eq!(
        fell_back(&f, &route),
        (
            RouteRule::LastUsed,
            review.id.clone(),
            "no such mate".into()
        )
    );
    // review closed, and the owner never messaged pm or docs: the lead
    // takes it.
    f.core.archive(&review.id).unwrap();
    let route = decided(&f, &routed(&f, 1, "who broke the build now?")).await;
    assert_eq!(
        fell_back(&f, &route),
        (RouteRule::Lead, pm.id.clone(), "no such mate".into())
    );
}

#[tokio::test]
#[cfg(unix)]
async fn a_pick_that_closed_while_the_router_decided_goes_to_the_last_messaged_mate() {
    let f = routed_fixture();
    let (_pm, eng, review) = team(&f);
    f.core.send(to(&[&review.id], "review #12")).unwrap();
    answering(&f, r#"{"mate": "eng"}"#);
    script(
        &f,
        "cat > question.json; echo called >> calls; sleep 0.4; cat answer.json",
    );
    let r = routed(&f, 1, "fix the flaky test");
    while calls(&f) < 1 {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    f.core.archive(&eng.id).unwrap();
    let route = decided(&f, &r).await;
    assert_eq!(
        fell_back(&f, &route),
        (
            RouteRule::LastUsed,
            review.id.clone(),
            "eng closed while the router decided".into()
        )
    );
}

#[tokio::test]
#[cfg(unix)]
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
#[cfg(unix)]
async fn with_ask_on_an_undecided_route_waits_for_the_owner() {
    let f = routed_fixture();
    let (_pm, eng, _review) = team(&f);
    let view = f
        .core
        .set_router(PatchRouter {
            ask: Some(true),
            ..Default::default()
        })
        .unwrap();
    assert!(view.ask);
    assert!(view.pick.is_none(), "turning ask on kept Auto");

    answering(&f, r#"{"mate": "ops"}"#);
    let r = routed(&f, 1, "set up Stripe webhooks");
    let id = r.route.as_ref().unwrap().id.clone();
    let asking = loop {
        let v = crate::core::routes::view(&f.core.lock().db, &id).unwrap();
        if v.state != RouteState::Deciding {
            break v;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    assert_eq!(asking.state, RouteState::Asking);
    assert_eq!(asking.why.as_deref(), Some("no such mate"));
    assert!(asking.decision.is_none());
    assert_eq!(asking.text.as_deref(), Some("set up Stripe webhooks"));
    assert_eq!(f.core.asking().unwrap().len(), 1);
    assert!(f.core.proposals().unwrap().is_empty());

    // The next message routes while that one waits.
    answering(&f, r#"{"mate": "review"}"#);
    let next = decided(&f, &routed(&f, 1, "look at the PR")).await;
    assert_eq!(next.rule, RouteRule::Router);

    // The owner picks eng.
    let to_eng = f.core.reassign_route(&id, &eng.id).unwrap();
    assert_eq!(to_eng.rule, RouteRule::Owner);
    assert_eq!(message_of(&f, &to_eng.id).0, eng.id);
    assert!(f.core.asking().unwrap().is_empty());

    // Off again, a failure goes to the mate the owner gave that one to.
    f.core
        .set_router(PatchRouter {
            ask: Some(false),
            ..Default::default()
        })
        .unwrap();
    answering(&f, r#"{"mate": "ops"}"#);
    let route = decided(&f, &routed(&f, 1, "ship it")).await;
    assert_eq!(route.rule, RouteRule::LastUsed);
    assert_eq!(message_of(&f, &route.id).0, eng.id);
}

#[tokio::test]
#[cfg(unix)]
async fn a_sleeping_lead_stays_asleep_and_the_saved_pick_decides() {
    let f = routed_fixture();
    let (pm, eng, _review) = team(&f);
    f.core.sleep_now(&pm.id);
    assert!(f.core.get(&pm.id).unwrap().asleep);
    f.core
        .set_router(PatchRouter {
            pick: Some(Some(RouterPick {
                agent: "gemini".into(),
                model: Some("gemini/gemini-3.5-flash-lite".into()),
            })),
            ..Default::default()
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
        .set_router(PatchRouter {
            pick: Some(None),
            ..Default::default()
        })
        .unwrap()
        .pick
        .is_none());
    let wrong = f.core.set_router(PatchRouter {
        pick: Some(Some(RouterPick {
            agent: "claude".into(),
            model: Some("codex/gpt-5.5".into()),
        })),
        ..Default::default()
    });
    assert!(matches!(wrong, Err(CoreError::BadRequest(_))));
    // A bad pick sent with "Ask me which mate" changes neither.
    let both = f.core.set_router(PatchRouter {
        pick: Some(Some(RouterPick {
            agent: "nope".into(),
            model: None,
        })),
        ask: Some(true),
    });
    assert!(matches!(both, Err(CoreError::BadRequest(_))));
    let view = f.core.router();
    assert!(!view.ask, "a refused PATCH turned ask on");
    assert!(view.pick.is_none());

    // Antigravity can't be picked as the router, and a legacy saved pick is ignored.
    let agy = f.core.set_router(PatchRouter {
        pick: Some(Some(RouterPick {
            agent: "antigravity".into(),
            model: Some("antigravity".into()),
        })),
        ..Default::default()
    });
    assert!(matches!(agy, Err(CoreError::BadRequest(_))));
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO meta (key, value) VALUES ('router', '{\"agent\":\"antigravity\",\"model\":\"antigravity\"}')
             ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            [],
        )
        .unwrap();
    assert!(f.core.router().pick.is_none());
}

#[tokio::test]
#[cfg(unix)]
async fn an_antigravity_lead_never_runs_a_router_call_when_no_other_agent_is_installed() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let agy_bin = bin.join("agy");
    std::fs::write(&agy_bin, "#!/bin/sh\nexit 0\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&agy_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let data_dir = dir.path().join("data");
    let catalog = crate::agents::Catalog::new(
        &data_dir,
        vec![bin],
        "/nonexistent/claude".into(),
        false,
        Vec::new(),
    );
    let core = Core::new_with_agents(
        Config {
            data_dir,
            profiles_dir: dir.path().join("profiles"),
            memory_dir: dir.path().join("memory"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        Arc::new(Scripted(dir.path().join("quick.sh"))),
        crate::db::open_memory().unwrap(),
        catalog,
    )
    .unwrap();
    core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
    std::fs::create_dir_all(quick(&core)).unwrap();
    let f = Fixture { core, _dir: dir };
    script(
        &f,
        "cat > question.json; echo called >> calls; echo 'no answer set' >&2; exit 1",
    );

    let lead = f
        .core
        .create(CreateMate {
            workspace: Some(1),
            name: Some("pm".into()),
            model: Some("antigravity".into()),
            ..Default::default()
        })
        .unwrap();
    f.core
        .create(CreateMate {
            workspace: Some(1),
            name: Some("eng".into()),
            model: Some("antigravity".into()),
            ..Default::default()
        })
        .unwrap();
    answering(&f, r#"{"mate": "eng"}"#);
    // With only Antigravity mates and no installed router-capable agent,
    // routing skips the quick call and falls back cleanly to the lead.
    let route = decided(&f, &routed(&f, 1, "check the deploy")).await;
    assert_eq!(calls(&f), 0);
    assert_eq!(route.rule, RouteRule::Lead);
    assert_eq!(message_of(&f, &route.id).0, lead.id);
    assert_eq!(
        route.why.as_deref(),
        Some("error: no router agent is available")
    );
    // Mate-less internal quick_ask calls also reject Antigravity directly.
    let direct = f
        .core
        .quick_ask(
            "default",
            1,
            crate::core::quick::Ask {
                prompt: "hi".into(),
                system: "sys".into(),
                model: Some("antigravity".into()),
                deadline: Duration::from_secs(5),
                warm: false,
            },
        )
        .await;
    assert!(matches!(direct, Err(CoreError::BadRequest(_))));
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

// ---- picking up from the backlog (docs/PROJECTS-PHASE-5.md, 5.6) --------

#[tokio::test]
#[cfg(unix)]
async fn a_backlog_hit_is_listed_and_a_pick_up_lands_its_message_after_the_history() {
    let f = routed_fixture();
    let (_pm, eng, _review) = team(&f);
    let s = shelved(&f, "th_login", "login redirect loop", ASKED);
    // eng is in a session of its own.
    let mut chan = connect(&f.core, &eng.id);
    f.core.send(to(&[&eng.id], "run the tests")).unwrap();
    reply(&f.core, &eng.id, chan.0, "All green.");

    answering(&f, &pick("eng", &s));
    let route = decided(&f, &routed(&f, 1, SENT)).await;
    assert_eq!(route.rule, RouteRule::Router);
    assert_eq!(
        route.decision,
        Some(RouteDecision::PickUp {
            mate_id: eng.id.clone(),
            session_id: s.clone()
        })
    );
    // The chip's words.
    assert_eq!(
        (
            route.session_title.as_deref(),
            route.picked_up_from.as_deref()
        ),
        (Some("login redirect loop"), Some("codex"))
    );
    // The router saw it in the backlog, and nowhere else.
    let (_, prompt, _) = asked(&f);
    assert!(
        prompt.contains(&format!(
            "nobody's yet (id · title · agent · last active):\n- {s} · login redirect loop · \
             Codex · 2025-11-12\n\n"
        )),
        "{prompt}"
    );
    assert_eq!(prompt.matches(&s).count(), 1, "{prompt}");

    // eng has the session, and the message waits there after its history.
    assert_eq!(
        message_of(&f, &route.id),
        (eng.id.clone(), SENT.into(), Some(s.clone()))
    );
    let view = f.core.mate_sessions(&eng.id).unwrap();
    let picked = view.iter().find(|v| v.id == s).unwrap();
    assert_eq!(picked.state, SessionState::Waiting);
    // Until eng moves in, its box is its own session's, with the message
    // waiting at the end.
    assert_eq!(
        box_of(&f, &eng.id),
        [
            (Role::User, "run the tests".into()),
            (Role::Mate, "All green.".into()),
            (Role::User, SENT.into()),
        ]
    );
    // It wraps its own up and moves in: the history and the brief, the
    // note, then the message.
    wrap_up_with(&f, &eng.id, &mut chan, "Ran the tests.").await;
    until_in(&f, &eng.id, &s).await;
    // The box now reads in the order eng worked: its own session, its
    // wrap-up, then the picked-up history and the message after it.
    let shown = box_of(&f, &eng.id);
    let n = shown.len();
    assert_eq!(
        &shown[n - 4..],
        [
            (Role::System, PICKED.into()),
            (Role::User, ASKED.into()),
            (Role::Mate, "The callback sets the cookie twice.".into()),
            (Role::User, SENT.into()),
        ],
        "{shown:?}"
    );
    let (_c, mut rx) = connect(&f.core, &eng.id);
    let heard: Vec<String> = events(&mut rx).into_iter().map(|(c, _)| c).collect();
    assert!(
        heard[0].contains(&format!("ttyl: {PICKED}\n\nOwner: {ASKED}")),
        "{heard:?}"
    );
    assert!(
        heard
            .iter()
            .any(|h| h.starts_with("This session ran in Codex, outside ttyl")),
        "{heard:?}"
    );
    assert_eq!(heard.last().map(String::as_str), Some(SENT), "{heard:?}");
}

#[tokio::test]
#[cfg(unix)]
async fn a_backlog_id_it_didnt_list_or_one_a_mate_took_meanwhile_goes_to_the_lead() {
    let f = routed_fixture();
    let (pm, eng, review) = team(&f);
    let csv = shelved(
        &f,
        "th_csv",
        "CSV totals",
        "the CSV export totals are off by one",
    );
    let login = shelved(&f, "th_login", "login redirect loop", ASKED);
    let lead = |route: &RouteView| {
        (
            route.rule,
            route.why.clone().unwrap_or_default(),
            message_of(&f, &route.id).0,
        )
    };
    let backlog = |f: &Fixture| -> Vec<String> {
        f.core
            .workspace_sessions_in(1, Some(SessionState::Backlog), None, 10)
            .unwrap()
            .into_iter()
            .map(|s| s.id)
            .collect()
    };

    // Recall didn't find the CSV session for this message.
    answering(&f, &pick("eng", &csv));
    let route = decided(&f, &routed(&f, 1, SENT)).await;
    assert!(!asked(&f).1.contains(&csv));
    assert_eq!(
        lead(&route),
        (
            RouteRule::Lead,
            "no such session for that mate".into(),
            pm.id.clone()
        )
    );

    // The owner gave the login session to review while the router decided.
    answering(&f, &pick("eng", &login));
    script(
        &f,
        "cat > question.json; echo called >> calls; sleep 0.4; cat answer.json",
    );
    let r = routed(&f, 1, SENT);
    while calls(&f) < 2 {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    f.core.pick_up(&login, &review.id).unwrap();
    let route = decided(&f, &r).await;
    // The first one went to pm, so pm was messaged last.
    assert_eq!(
        lead(&route),
        (
            RouteRule::LastUsed,
            "that session left the backlog while the router decided".into(),
            pm.id.clone()
        )
    );
    assert_eq!(backlog(&f), [csv]);
    assert!(f
        .core
        .mate_sessions(&eng.id)
        .unwrap()
        .iter()
        .all(|v| v.id != login));
}

#[tokio::test(flavor = "multi_thread")]
#[cfg(unix)]
async fn a_clear_for_a_sleeping_mate_wakes_it_into_the_new_session() {
    let f = routed_fixture();
    let (_pm, eng, _review) = team(&f);
    let (conn, mut rx) = connect(&f.core, &eng.id);
    f.core
        .send(to(&[&eng.id], "fix the iOS reconnect"))
        .unwrap();
    events(&mut rx);
    reply(&f.core, &eng.id, conn, "Opened #327.");
    let old = current_session(&f, &eng.id);
    f.core.wait_started(&eng.id, Duration::from_secs(10));
    f.core.age(&eng.id, 120_000);
    f.core
        .hibernate_older_than(now_ms(), 60_000, 60_000, 0, usize::MAX);
    wrap_up_with(&f, &eng.id, &mut (conn, rx), "iOS reconnect fixed").await;
    assert!(f.core.get(&eng.id).unwrap().asleep);
    f.core.channel_closed(&eng.id, conn);

    answering(
        &f,
        r#"{"mate": "eng", "session": "new", "title": "Collapsible steps"}"#,
    );
    let r = routed(&f, 1, "make the steps collapsible");
    let route = decided(&f, &r).await;
    let fresh = message_of(&f, &route.id).2.unwrap();
    assert_ne!(fresh, old);
    // The tick and the worker's connect: whatever it takes, it gets there.
    for _ in 0..50 {
        f.core.tick();
        if current_session(&f, &eng.id) == fresh {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let (_c, mut rx) = connect(&f.core, &eng.id);
    for _ in 0..20 {
        f.core.tick();
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let got: Vec<String> = events(&mut rx).into_iter().map(|e| e.0).collect();
    assert_eq!(current_session(&f, &eng.id), fresh, "{got:?}");
    assert!(
        got.iter().any(|t| t.contains("make the steps collapsible")),
        "{got:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[cfg(unix)]
async fn send_now_on_a_message_waiting_in_another_session_takes_the_mate_there() {
    let f = routed_fixture();
    let (_pm, eng, _review) = team(&f);
    let mut chan = connect(&f.core, &eng.id);
    f.core.send(to(&[&eng.id], "a long job")).unwrap();
    events(&mut chan.1);

    answering(
        &f,
        r#"{"mate": "eng", "session": "new", "title": "Collapsible steps"}"#,
    );
    let route = decided(&f, &routed(&f, 1, "make the steps collapsible")).await;
    let msg: String = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT msg_id FROM routes WHERE id = ?1",
            [&route.id],
            |r| r.get(0),
        )
        .unwrap();
    let fresh = message_of(&f, &route.id).2.unwrap();
    // Behind the running turn, waiting for its session: queued, not sent.
    let view = f.core.get(&eng.id).unwrap();
    assert!(view.queued.iter().any(|q| q.id == msg));

    f.core.send_now(&eng.id, &msg).unwrap();
    let stopped = std::iter::from_fn(|| chan.1.try_recv().ok())
        .any(|fr| matches!(fr, DaemonFrame::Stop { .. }));
    assert!(stopped, "the running turn stops");
    wrap_up_with(&f, &eng.id, &mut chan, "started the long job").await;
    until_in(&f, &eng.id, &fresh).await;
    let (_c, mut rx) = connect(&f.core, &eng.id);
    let got: Vec<String> = events(&mut rx).into_iter().map(|e| e.0).collect();
    assert!(
        got.iter().any(|t| t.contains("make the steps collapsible")),
        "{got:?}"
    );
}

#[tokio::test]
#[cfg(unix)]
async fn a_switch_back_while_busy_lands_in_the_route_log_with_who_got_it() {
    const BACK: &str = "the login redirect is back after the deploy";
    let f = routed_fixture();
    let (_pm, eng, _review) = team(&f);
    // eng fixed a login redirect loop in a session it has since cleared.
    let (conn, mut rx) = connect(&f.core, &eng.id);
    f.core.send(to(&[&eng.id], "login redirect loop")).unwrap();
    reply(&f.core, &eng.id, conn, "Fixed in #57.");
    let old = current_session(&f, &eng.id);
    f.core.switch_session(&eng.id, None).unwrap();
    answer_wrap_up(&f.core, &eng.id, conn, &mut rx, "fixed the redirect, #57");
    // Now it works on CSV export, mid-turn when the router sends it back.
    let mut chan = connect(&f.core, &eng.id);
    f.core.send(to(&[&eng.id], "add a CSV export")).unwrap();
    answering(&f, &format!(r#"{{"mate": "eng", "session": "{old}"}}"#));
    let route = decided(&f, &routed(&f, 1, BACK)).await;
    assert!(matches!(
        route.decision,
        Some(RouteDecision::SwitchBack { .. })
    ));
    // It finishes the turn it was in, wraps up, then moves back.
    reply(&f.core, &eng.id, chan.0, "CSV export is in.");
    // Idle now: the daemon's tick moves it on.
    f.core.switch_due(Some(&eng.id));
    wrap_up_with(&f, &eng.id, &mut chan, "added the CSV export").await;
    until_in(&f, &eng.id, &old).await;

    // The box reads in the order eng worked: the CSV session to its end,
    // its wrap-up, then the message that sent it back.
    let all = f.core.messages(&eng.id, None, 100).unwrap();
    let at = |text: &str| all.iter().position(|m| m.text == text).unwrap();
    let last_wrap = all.iter().rposition(|m| m.wrap_up).unwrap();
    assert!(
        at("CSV export is in.") < last_wrap && last_wrap < at(BACK),
        "{all:#?}"
    );

    // The route log has it, newest first, with who got it.
    let log = f.core.route_log(1, None, 10).unwrap();
    assert_eq!(log[0].sent, BACK);
    assert_eq!(log[0].route.decision, route.decision);
    assert_eq!(
        log[0].route.session_title.as_deref(),
        Some("login redirect loop")
    );
    assert!(log[0].msg_id.is_some());
    let older = f.core.route_log(1, Some(log[0].created_at), 10).unwrap();
    assert!(older.iter().all(|e| e.created_at < log[0].created_at));
}

// ---- live timings (issue #494) -----------------------------------------

/// Starts no mate, and runs the real worker for quick calls.
struct RealWorker(crate::engine::CommandEngine);

impl Engine for RealWorker {
    fn start(&self, _spec: &LaunchSpec) -> anyhow::Result<()> {
        Ok(())
    }
    fn stop(&self, _mate_id: &str) {}
    fn alive(&self, _mate_id: &str) -> Option<bool> {
        None
    }
    fn quick_command(&self) -> Option<std::process::Command> {
        self.0.quick_command()
    }
}

/// A live-check mate: its name, its role, and its sessions newest first, as
/// title and outcome; the first is its current one.
type LiveMate = (
    &'static str,
    &'static str,
    [(&'static str, &'static str); 5],
);

/// Each mate of the live check's project.
const LIVE_TEAM: &[LiveMate] = &[
    (
        "lead",
        "plans the sprint, reviews pull requests and triages new issues",
        [
            ("Sprint 2 plan", "-"),
            (
                "Triage Monday issues",
                "6 issues filed, 2 closed as duplicates",
            ),
            (
                "Review the projects design doc",
                "approved with notes on the backlog",
            ),
            ("Release 0.9 checklist", "shipped on Tuesday"),
            ("Sprint 1 retro", "notes in the project's memory"),
        ],
    ),
    (
        "desktop-ui",
        "the desktop app's React UI and its Tauri shell",
        [
            ("Session picker polish", "-"),
            ("Restore inline AI status", "status line moved inline, #466"),
            ("Composer focus ring", "fixed the ring on dark themes"),
            (
                "Dithered loading in the switcher",
                "waiting on the artboard",
            ),
            ("Keyboard shortcuts sheet", "added the sheet, #402"),
        ],
    ),
    (
        "agents-runtime",
        "ttyld, the SDK worker and the Claude, Codex and ACP agents",
        [
            ("Warm spare worker for wakes", "-"),
            ("Share one Codex app-server", "pooled across mates, #480"),
            (
                "Sleep idle mates after 5 minutes",
                "LRU of 3 loaded mates, #490",
            ),
            ("Raise the open-file limit", "launchd limit raised, #486"),
            ("ACP session close", "closes when the agent can"),
        ],
    ),
    (
        "release-ci",
        "release builds, notarization, the updater and CI",
        [
            ("Fix PR 467 check errors", "-"),
            ("Notarize the worker binary", "notarized, stapled"),
            ("Path-filtered CI jobs", "skips jobs a change can't touch"),
            ("Windows build in CI", "builds; tests still flaky"),
            ("Updater manifest", "signed manifest on each tag"),
        ],
    ),
    (
        "docs",
        "the docs site, guides and release notes",
        [
            ("Routing guide", "-"),
            ("Release notes for 0.9", "published"),
            (
                "Translate the onboarding pages",
                "Portuguese and Spanish done",
            ),
            ("Mate CLI reference", "documented ttyl handoff and friends"),
            ("Landing page refresh", "new hero and screenshots"),
        ],
    ),
    (
        "ios",
        "the iPhone app and TtylKit",
        [
            ("Approval cards on the lock screen", "-"),
            ("Dithered honeycomb background", "kept the motion set, #158"),
            ("Pairing with a QR code", "pairs in under 5 s"),
            (
                "Offline queue for replies",
                "queues and resends on reconnect",
            ),
            ("TestFlight build 42", "sent to testers"),
        ],
    ),
    (
        "design",
        "artboards, icons and the look of every screen",
        [
            ("Faces on call seats", "-"),
            ("Dark theme contrast pass", "raised contrast on muted text"),
            ("App icon variants", "light, dark and tinted done"),
            ("Onboarding look and feel step", "artboards approved"),
            ("Empty states", "drawn for projects and backlog"),
        ],
    ),
    (
        "qa",
        "regression checks across Claude, Codex and ACP mates",
        [
            ("Wake and sleep cycles on ACP", "-"),
            ("Codex wake regression", "4 clean cycles"),
            ("Windows mates never answer", "bugs 1 and 3 reproduced"),
            ("Approval asked twice", "reproduced on desktop only"),
            ("Pasted screenshot EPERM", "reproduced, see #488"),
        ],
    ),
];

/// What the live check routes, in turn: work for one mate's current
/// session, an earlier one, or new work.
const LIVE_MESSAGES: &[&str] = &[
    "The router timed out again when I sent a message to the project. Can we keep a warm worker for it?",
    "The release build failed notarization on the last tag, can someone look?",
    "In the session picker the selected row loses its highlight after a rename.",
    "Write a guide page for the new routing settings, with a screenshot of the picker.",
    "Codex mates stop answering after they finish a turn. Dig into why.",
    "What's left on the memory epic? Put it in the sprint plan.",
];

/// The live check's project 1: [`LIVE_TEAM`] and a few subjects in its
/// memory. Its router prompts run about 4.5 KB, near the middle of the
/// owner's 2.4 to 8.3 KB on 2026-12-08.
fn live_project(core: &Core) {
    for (i, (name, role, sessions)) in LIVE_TEAM.iter().enumerate() {
        let m = in_ws(core, name, None, 1);
        core.patch(
            &m.id,
            PatchMate {
                role: Some((*role).into()),
                ..Default::default()
            },
        )
        .unwrap();
        let current = core.get(&m.id).unwrap().session.unwrap();
        let inner = core.lock();
        let db = &inner.db;
        db.execute(
            "UPDATE sessions SET title = ?2 WHERE id = ?1",
            params![current, sessions[0].0],
        )
        .unwrap();
        for (j, (title, outcome)) in sessions.iter().enumerate().skip(1) {
            let at = now_ms() - (j as i64) * 86_400_000;
            db.execute(
                "INSERT INTO sessions (id, workspace, mate_id, title, state, agent, outcome,
                     created_at, updated_at)
                 VALUES (?1, 1, ?2, ?3, 'done', 'claude', ?4, ?5, ?5)",
                params![format!("se_{i}{j}"), m.id, title, outcome, at],
            )
            .unwrap();
        }
    }
    let memory = core.config().memory_dir.join("projects/1/memory");
    std::fs::create_dir_all(&memory).unwrap();
    for (file, text) in [
        (
            "routing.md",
            "# Routing\nThe router picks a mate for each message sent to the project. \
             It runs one quick call on the fastest model and falls back to the lead.",
        ),
        (
            "releases.md",
            "# Releases\nTags build, notarize and publish the updater manifest. \
             Notarization needs the worker binary signed first.",
        ),
        (
            "memory-epic.md",
            "# Memory epic\nMore than 9 mates on one Mac: cap by memory, sleep idle \
             mates, share agent processes, react to memory pressure.",
        ),
    ] {
        std::fs::write(memory.join(file), text).unwrap();
    }
}

/// The live check and timings (issue #494): `TTYL_ROUTER_RUNS` routed
/// messages (10 by default) to [`live_project`], each decided by the router
/// on the real worker and agent, in a throwaway folder. The pick is
/// `TTYL_ROUTER_PICK` (`claude haiku`, `codex`, `gemini`), else Auto. The
/// worker is `TTYL_WORKER` (the release app's `ttyl-worker sdk`), else this
/// checkout's `bun channel/src/sdk-main.ts`. Each call gets 120 s; one past
/// the router's own 10 s counts as late. One line per call (label, agent,
/// model, run, ms, bytes in, warm, state, why, answer), then a summary:
///
/// ```text
/// TTYL_ROUTER_PICK="claude haiku" TTYL_ROUTER_RUNS=10 \
/// cargo test --release -p ttyld --lib router::live -- --ignored --nocapture
/// ```
///
/// To compare two builds call by call, run each with its own
/// `TTYL_ROUTER_LOCKSTEP` folder and `TTYL_ROUTER_LABEL`: call `i` waits for
/// `go.<i>` there and writes `done.<i>` once decided. Without it,
/// `TTYL_ROUTER_GAP_MS` pauses between calls.
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn live() {
    let var = |k: &str| std::env::var(k).ok().filter(|v| !v.trim().is_empty());
    let worker: Vec<String> = match var("TTYL_WORKER") {
        Some(w) => w.split_whitespace().map(str::to_owned).collect(),
        None => {
            let main = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../channel/src/sdk-main.ts");
            vec![
                "bun".into(),
                main.canonicalize().unwrap().display().to_string(),
            ]
        }
    };
    let engine = crate::engine::CommandEngine::new(worker[0].clone(), worker[1..].to_vec())
        .with_env(
            "TTYL_CLAUDE",
            &var("TTYL_CLAUDE").unwrap_or_else(|| "claude".into()),
        );
    let dir = tempfile::tempdir().unwrap();
    let core = Core::new(
        Config {
            data_dir: dir.path().join("data"),
            profiles_dir: dir.path().join("profiles"),
            memory_dir: dir.path().join("memory"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        Arc::new(RealWorker(engine)),
        crate::db::open_memory().unwrap(),
    )
    .unwrap();
    core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
    core.router_deadline_ms
        .store(120_000, std::sync::atomic::Ordering::Relaxed);
    live_project(&core);
    if let Some(pick) = var("TTYL_ROUTER_PICK") {
        let mut words = pick.split_whitespace();
        let pick = RouterPick {
            agent: words.next().unwrap().into(),
            model: words.next().map(Into::into),
        };
        core.set_router(PatchRouter {
            pick: Some(Some(pick)),
            ask: None,
        })
        .unwrap();
    }
    let runs: usize = var("TTYL_ROUTER_RUNS").map_or(10, |r| r.parse().unwrap());
    let gap = Duration::from_millis(var("TTYL_ROUTER_GAP_MS").map_or(0, |g| g.parse().unwrap()));
    let lockstep = var("TTYL_ROUTER_LOCKSTEP").map(PathBuf::from);
    let label = var("TTYL_ROUTER_LABEL").unwrap_or_else(|| "router".into());
    let f = Fixture { core, _dir: dir };
    let last = |kind: &str| -> serde_json::Value {
        let detail: String = f
            .core
            .lock()
            .db
            .query_row(
                "SELECT detail FROM audit_log WHERE kind = ?1 ORDER BY id DESC LIMIT 1",
                [kind],
                |r| r.get(0),
            )
            .unwrap();
        serde_json::from_str(&detail).unwrap()
    };
    let mut times = Vec::new();
    let (mut failed, mut late) = (0, 0);
    for i in 0..runs {
        if let Some(ls) = &lockstep {
            while !ls.join(format!("go.{i}")).exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }
        let sent = routed(&f, 1, LIVE_MESSAGES[i % LIVE_MESSAGES.len()]);
        let id = sent.route.expect("no router call").id;
        let until = std::time::Instant::now() + Duration::from_secs(180);
        let route = loop {
            let r = crate::core::routes::view(&f.core.lock().db, &id).unwrap();
            if r.state != RouteState::Deciding {
                break r;
            }
            assert!(std::time::Instant::now() < until, "{id} never decided");
            tokio::time::sleep(Duration::from_millis(10)).await;
        };
        let (call, quick) = (last("router"), last("quick_call"));
        let ms = call["ms"].as_u64().unwrap();
        let why = call["why"].as_str().unwrap_or("-");
        failed += usize::from(call["why"].is_string());
        late += usize::from(ms > router::DEADLINE.as_millis() as u64);
        times.push(ms);
        // Whether the call found a worker started ahead (issue #494).
        println!(
            "{label}\t{}\t{}\t{i}\t{ms}\t{}\t{}\t{:?}\t{why}\t{}",
            call["agent"].as_str().unwrap_or("-"),
            call["model"].as_str().unwrap_or("-"),
            quick["bytes_in"],
            quick["warm"],
            route.state,
            call["answer"]
                .as_str()
                .unwrap_or("-")
                .replace(['\t', '\n'], " "),
        );
        match &lockstep {
            Some(ls) => std::fs::write(ls.join(format!("done.{i}")), ms.to_string()).unwrap(),
            None => tokio::time::sleep(gap).await,
        }
    }
    times.sort_unstable();
    let rank = |p: f64| times[((p * times.len() as f64).ceil() as usize).max(1) - 1];
    println!(
        "{label}: n={runs} p50={} p95={} min={} max={} ms, failed {failed}, over 10 s {late}",
        rank(0.5),
        rank(0.95),
        times[0],
        times[times.len() - 1],
    );
}

#[tokio::test]
#[cfg(unix)]
async fn a_pick_names_a_model_bare_or_qualified_and_is_stored_qualified() {
    let f = routed_fixture();
    let set = |agent: &str, model: Option<&str>| {
        f.core.set_router(PatchRouter {
            pick: Some(Some(RouterPick {
                agent: agent.into(),
                model: model.map(Into::into),
            })),
            ..Default::default()
        })
    };
    let stored = |agent: &str, model: Option<&str>| {
        let p = set(agent, model).unwrap().pick.unwrap();
        (p.agent, p.model)
    };
    let some = |a: &str, m: &str| (a.to_owned(), Some(m.to_owned()));
    // The panel sends the agent's own id; Settings sends the qualified one.
    assert_eq!(
        stored("codex", Some("gpt-5.5")),
        some("codex", "codex/gpt-5.5")
    );
    assert_eq!(
        stored("codex", Some("codex/gpt-5.5")),
        some("codex", "codex/gpt-5.5")
    );
    assert_eq!(
        stored("gemini", Some("gemini-3.5-flash-lite")),
        some("gemini", "gemini/gemini-3.5-flash-lite")
    );
    // The agent's default, and Claude's ids as they are.
    assert_eq!(stored("codex", Some("codex")), some("codex", "codex"));
    assert_eq!(stored("codex", None), ("codex".to_owned(), None));
    assert_eq!(stored("claude", Some("haiku")), some("claude", "haiku"));
    assert_eq!(
        stored("claude", Some("claude-opus-5-5")),
        some("claude", "claude-opus-5-5")
    );
    // OpenCode's nested ids keep their agent head, bare or not.
    assert_eq!(
        stored("opencode", Some("opencode/anthropic/claude-sonnet-4")),
        some("opencode", "opencode/anthropic/claude-sonnet-4")
    );
    assert_eq!(
        stored("opencode", Some("anthropic/claude-sonnet-4")),
        some("opencode", "opencode/anthropic/claude-sonnet-4")
    );
    for (agent, model) in [("opencode", "opus"), ("cursor", "claude-opus-5-5")] {
        let qualified = format!("{agent}/{model}");
        assert_eq!(stored(agent, Some(model)), some(agent, &qualified));
        assert_eq!(stored(agent, Some(&qualified)), some(agent, &qualified));
    }
    let previous = f.core.router().pick;
    // A model of another agent is no pick, and changes nothing.
    for (agent, model) in [
        ("codex", "claude-opus-5-5"),
        ("codex", "codex/claude-opus-5-5"),
        ("codex", "opus"),
        ("codex", "codex/opus"),
        ("codex", "gemini/gemini-3"),
        ("gemini", "codex/gpt-5.5"),
        ("claude", "codex/gpt-5.5"),
    ] {
        assert!(
            matches!(set(agent, Some(model)), Err(CoreError::BadRequest(_))),
            "{agent} took {model}"
        );
    }
    assert_eq!(f.core.router().pick, previous);
}
