//! The Captain as an agent (core/captain.rs), with a stub quick call: it
//! reads the crew, acts in rounds, shapes the map within its mode, and looks
//! by itself when something is off.
#![cfg(unix)]

use super::crew_queue::{queued, team_on};
use super::router::{calls, routed_fixture};
use super::router_chat::{coding_card, coding_fixture, sequence};
use super::*;
use crate::core::captain::{EdgeEdit, Give, MapEdit, Shaped, StageEdit};
use crate::core::captain_crew::{By, Close, Start};
use ttyl_api::api::{MapMode, MapProposalAnswer, PutCrewMapSettings};

const HOUR: i64 = 3_600_000;

/// Workspace 1 with crew on, its map in `mode`, and mates `lead`, `eng` and
/// `review`.
fn crew(mode: MapMode) -> Fixture {
    let f = routed_fixture();
    team_on(&f);
    for name in ["lead", "eng", "review"] {
        named(&f.core, name, None);
    }
    f.core
        .put_crew_map_settings(
            1,
            PutCrewMapSettings {
                mode: Some(mode),
                unpin: vec![],
            },
        )
        .unwrap();
    // The first scan is over: what follows is the Captain's.
    let now = now_ms();
    f.core.tick_crew_maps(now);
    let fp: Option<String> = one(&f, "SELECT map_fp_new FROM workspaces WHERE n = 1");
    f.core
        .lock()
        .db
        .execute(
            "UPDATE workspaces SET map_fp = ?1, map_fp_new = NULL, map_fp_at = NULL",
            [fp],
        )
        .unwrap();
    f
}

fn one<T: rusqlite::types::FromSql>(f: &Fixture, sql: &str) -> T {
    f.core.lock().db.query_row(sql, [], |r| r.get(0)).unwrap()
}

fn run_sql(f: &Fixture, sql: &str) {
    f.core.lock().db.execute_batch(sql).unwrap();
}

/// The prompt of the Captain's `i`th call.
fn heard(f: &Fixture, i: usize) -> String {
    let path = f
        .core
        .config()
        .data_dir
        .join(format!("quick/question.{i}.json"));
    let q: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    q["prompt"].as_str().unwrap().to_owned()
}

/// `(stage, role)` of the map in use.
fn stages(f: &Fixture) -> Vec<(String, String)> {
    let map = f.core.crew_map_file(1).unwrap();
    map.stages.into_iter().map(|s| (s.stage, s.role)).collect()
}

fn pair(a: &str, b: &str) -> (String, String) {
    (a.into(), b.into())
}

fn role(stage: &str, role: &str) -> MapEdit {
    MapEdit {
        why: "The record says so".into(),
        set: vec![StageEdit {
            stage: stage.into(),
            role: Some(role.into()),
            ..Default::default()
        }],
        ..Default::default()
    }
}

fn refused(f: &Fixture, edit: &MapEdit, asked: bool) -> String {
    match f.core.shape_map(1, edit, asked) {
        Shaped::Refused(why) => why,
        other => panic!("not refused: {other:?}"),
    }
}

/// The Captain looks by itself, if it has to, and is done.
async fn watch(f: &Fixture, now: i64) {
    f.core.tick_captain(now);
    for _ in 0..500 {
        if f.core.lock().captain_out.is_empty() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("the Captain never came back");
}

/// A task that has waited `hours` in triage for a pm nobody is.
fn stranded(f: &Fixture, id: &str, hours: i64) {
    let at = now_ms() - hours * HOUR;
    run_sql(
        f,
        &format!(
            "INSERT INTO crew_tasks (id, workspace, run, stage, role, state, from_id, from_label,
                 task, handed_at, created_at)
             VALUES ('{id}', 1, 'r{id}', 'triage', 'pm', 'ready', 'router', 'Router',
                     'Balance the late game', {at}, {at});
             INSERT INTO crew_queue (id, workspace, stage, role, run, from_id, from_label, task,
                 priority, prefer_until, enqueued_at, handed_at, task_id)
             VALUES ('q{id}', 1, 'triage', 'pm', 'r{id}', 'router', 'Router',
                     'Balance the late game', 0, 0, {at}, {at}, '{id}');"
        ),
    );
}

#[tokio::test]
async fn a_request_can_add_a_stage_and_send_its_work_there_and_undo_takes_it_back() {
    let f = crew(MapMode::Auto);
    let web = named(&f.core, "web", None);
    let before = stages(&f);
    sequence(
        &f,
        &[r##"{"reply": "Site work has its own stage now.",
            "map": {"why": "You keep asking for site work", "set": [{"stage": "site", "after": "triage",
                "role": "web", "in": "a site task", "to": [{"stage": "review", "when": "it is ready"}]},
                {"stage": "triage", "to": [{"stage": "site", "when": "it is about the site"},
                {"stage": "implement"}, {"stage": "end"}]}]},
            "tasks": [{"task": "Redo the pricing page", "stage": "site"}]}"##],
    );
    let chat = f
        .core
        .router_say(1, "redo pricing; site work goes to web")
        .await
        .unwrap();
    assert_eq!(calls(&f), 1, "{:?}", chat.messages);
    assert_eq!(stages(&f)[1], pair("site", "web"));
    // Edges it names again keep the conditions it left out.
    let text = f.core.crew_map_file(1).unwrap().text;
    assert!(text.contains("when: the spec is ready"), "{text}");
    let applied = chat
        .messages
        .iter()
        .find(|m| m.state.as_deref() == Some("map_applied"))
        .expect("the change is a card with an undo");
    assert!(
        applied.text.starts_with("You keep asking for site work."),
        "{}",
        applied.text
    );
    // The task went straight there, not to the first stage.
    let stage: String = one(&f, "SELECT stage FROM crew_tasks");
    assert_eq!(stage, "site");
    let _ = web;

    f.core.undo_crew_map(1).unwrap();
    assert_eq!(stages(&f), before);
    // What the Captain reads next says so.
    sequence(&f, &[r##"{"reply": "ok"}"##]);
    std::fs::remove_file(f.core.config().data_dir.join("quick/calls")).unwrap();
    f.core.router_say(1, "hm").await.unwrap();
    assert!(
        heard(&f, 1).contains("THE OWNER UNDID IT: You keep asking"),
        "{}",
        heard(&f, 1)
    );
}

#[tokio::test]
async fn in_propose_mode_the_change_waits_on_a_card_and_the_reply_says_so() {
    let f = crew(MapMode::Propose);
    let before = stages(&f);
    sequence(
        &f,
        &[
            r##"{"reply": "Done!", "map": {"why": "The lead sorts the work", "set": [{"stage": "triage", "role": "lead"}]}}"##,
        ],
    );
    let chat = f.core.router_say(1, "let the lead triage").await.unwrap();
    assert_eq!(stages(&f), before);
    let reply = chat
        .messages
        .iter()
        .find(|m| m.text.starts_with("Done!"))
        .unwrap();
    assert!(
        reply.text.contains("nothing changes until you accept it"),
        "{}",
        reply.text
    );
    let card = chat
        .messages
        .iter()
        .find(|m| m.state.as_deref() == Some("map_proposal"))
        .unwrap();
    f.core
        .answer_map_proposal(1, &card.id, MapProposalAnswer::Accept)
        .unwrap();
    assert_eq!(stages(&f)[0], pair("triage", "lead"));
}

#[tokio::test]
async fn a_refused_change_goes_back_to_the_captain_with_the_reason() {
    let f = crew(MapMode::Auto);
    sequence(
        &f,
        &[
            r##"{"reply": "Changed.", "map": {"why": "x", "set": [{"stage": "triage", "role": "nobody"}]}}"##,
            r##"{"reply": "The lead triages now.", "map": {"why": "The lead is free", "set": [{"stage": "triage", "role": "lead"}]}}"##,
        ],
    );
    let chat = f.core.router_say(1, "fix triage").await.unwrap();
    let second = heard(&f, 2);
    assert!(second.contains("The map did NOT change"), "{second}");
    assert!(second.contains("lead"), "it names the roles there are");
    assert_eq!(stages(&f)[0], pair("triage", "lead"));
    let said: Vec<&str> = chat.messages.iter().map(|m| m.text.as_str()).collect();
    assert!(said.contains(&"The lead triages now."), "{said:?}");
    assert!(
        !said.iter().any(|t| t.contains("stays as it is")),
        "{said:?}"
    );
}

#[tokio::test]
async fn it_looks_at_the_past_before_it_answers_and_never_forever() {
    let f = crew(MapMode::Auto);
    stranded(&f, "t1", 5);
    sequence(
        &f,
        &[
            r##"{"look": [{"stage": "triage"}, {"search": "late game"}]}"##,
            r##"{"look": [{"run": "rt1"}]}"##,
            r##"{"look": [{"run": "rt1"}]}"##,
            r##"{"reply": "It waits for a pm.", "look": [{"run": "rt1"}]}"##,
        ],
    );
    let chat = f.core.router_say(1, "why is balance stuck?").await.unwrap();
    let first = heard(&f, 1);
    assert!(
        first.contains("triage: 1 queued (oldest 5 h), 0 in hand; nobody works as pm"),
        "{first}"
    );
    let second = heard(&f, 2);
    assert!(
        second.contains("The stage triage:\n- t1 triage ready"),
        "{second}"
    );
    assert!(
        second.contains("Sessions and memory about \"late game\""),
        "{second}"
    );
    assert_eq!(calls(&f), 4);
    assert_eq!(chat.messages.last().unwrap().text, "It waits for a pm.");
}

#[tokio::test]
async fn work_nobody_takes_wakes_it_and_it_gives_the_stage_to_a_mate_there_is() {
    let f = crew(MapMode::Auto);
    stranded(&f, "t1", 5);
    sequence(
        &f,
        &[
            r##"{"reply": "Balance work waited 5 h for a pm; the lead triages now.",
           "map": {"why": "Nobody here is a pm", "set": [{"stage": "triage", "role": "lead"}]},
           "tasks": [{"task": "never queued by itself"}]}"##,
        ],
    );
    let now = now_ms();
    watch(&f, now).await;
    assert!(heard(&f, 1).contains("whose mates (pm) can't take it now"));
    assert_eq!(stages(&f)[0], pair("triage", "lead"));
    let chat = f.core.router_chat(1).unwrap();
    assert!(chat
        .messages
        .iter()
        .any(|m| m.text.starts_with("Balance work waited")));
    assert_eq!(one::<u32>(&f, "SELECT COUNT(*) FROM crew_tasks"), 1);
    // The work follows the map to the mate that has the stage now.
    f.core.tick_waits(now);
    f.core.drain_queues();
    assert!(queued(&f).is_empty());

    // Nothing is off any more: no call, however long it stays so.
    watch(&f, now + 3 * HOUR).await;
    assert_eq!(calls(&f), 1);
}

/// `lead` works triage and holds a task there; three more wait behind it:
/// the queue the owner showed on 2026-12-24.
fn lead_is_busy(f: &Fixture) -> i64 {
    f.core.shape_map(1, &role("triage", "lead"), true);
    if let Some(card) = f
        .core
        .router_chat(1)
        .unwrap()
        .messages
        .iter()
        .find(|m| m.state.as_deref() == Some("map_proposal"))
    {
        f.core
            .answer_map_proposal(1, &card.id, MapProposalAnswer::Accept)
            .unwrap();
    }
    let lead: String = one(f, "SELECT id FROM mates WHERE name = 'lead'");
    let now = now_ms();
    run_sql(
        f,
        &format!(
            "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                 lease_until, claimed_at, renewed_at, from_id, from_label, task, handed_at)
             VALUES ('c1', 1, 'r1', 'triage', 'lead', '{lead}', 'claimed', 1, {0}, {now}, {now},
                     'router', 'Router', 'Rework the Captain', {now})",
            now + HOUR
        ),
    );
    for t in ["t1", "t2", "t3"] {
        stranded(f, t, 1);
    }
    run_sql(
        f,
        "UPDATE crew_queue SET role = 'lead'; UPDATE crew_tasks SET role = 'lead'",
    );
    now
}

fn waits(f: &Fixture) -> Vec<String> {
    let inner = f.core.lock();
    let map = factory::crew_map(&inner.db, &inner.data_dir, 1).map;
    let found = crate::core::captain_sense::waiting(&inner, 1, &map, now_ms());
    found.into_iter().map(|(k, _)| k).collect()
}

fn holder(f: &Fixture, task: &str) -> Option<String> {
    f.core
        .lock()
        .db
        .query_row(
            "SELECT m.name FROM crew_claims c JOIN mates m ON m.id = c.mate_id
             WHERE c.task_id = ?1 AND c.state = 'claimed'",
            [task],
            |r| r.get(0),
        )
        .optional()
        .unwrap()
}

#[tokio::test]
async fn while_the_lead_works_free_mates_get_the_tasks_behind_it_and_nobody_is_asked() {
    // Whatever the map mode: handing out work is no map change.
    for mode in [MapMode::Auto, MapMode::Propose, MapMode::Manual] {
        let f = crew(mode);
        named(&f.core, "ios", None);
        let now = lead_is_busy(&f);
        assert_eq!(waits(&f).len(), 3);
        // It leaves two behind at first, and is sent back for them.
        sequence(
            &f,
            &[
                r##"{"reply": "The rest needs the lead.", "give": [{"task": "t1", "mate": "eng"}]}"##,
                r##"{"reply": "eng, review and ios took the tasks behind the lead.",
                    "give": [{"task": "t2", "mate": "review"}, {"task": "t3", "mate": "#4"}]}"##,
            ],
        );
        watch(&f, now).await;
        let second = heard(&f, 2);
        assert!(second.contains("But these still wait:\n- `t2`"), "{second}");
        let who = ["t1", "t2", "t3"].map(|t| holder(&f, t).unwrap_or_default());
        assert_eq!(who, ["eng", "review", "ios"], "{mode:?}");
        assert!(queued(&f).is_empty());
        let note: String = one(&f, "SELECT context FROM crew_claims WHERE task_id = 't1'");
        assert!(note.contains("Do the whole task yourself"), "{note}");
        // The owner hears of it once, and gets no card to answer.
        f.core.propose_mates(now + HOUR);
        let chat = f.core.router_chat(1).unwrap().messages;
        assert!(chat.iter().all(|m| m.state.as_deref() != Some("proposal")));
        let told = |t: &str| chat.iter().filter(|m| m.text.contains(t)).count();
        assert_eq!((told("took the tasks"), told("The rest needs")), (1, 0));
    }
}

#[tokio::test]
async fn the_owner_is_asked_only_when_the_captain_cant_run() {
    let cards = |f: &Fixture| -> u32 {
        one(
            f,
            "SELECT COUNT(*) FROM router_chat WHERE state = 'proposal'",
        )
    };
    // The Captain looked and still left it: it will look again, by itself.
    let f = crew(MapMode::Auto);
    let now = lead_is_busy(&f);
    sequence(&f, &[r##"{"reply": ""}"##, r##"{"reply": ""}"##]);
    watch(&f, now).await;
    f.core.propose_mates(now);
    assert_eq!(cards(&f), 0);
    watch(&f, now + 2 * 60_000).await;
    assert_eq!(calls(&f), 2, "the same wait doesn't call it again");

    // Its agent doesn't answer: the card is the way out.
    let f = crew(MapMode::Auto);
    let now = lead_is_busy(&f);
    watch(&f, now).await;
    f.core.propose_mates(now);
    assert_eq!(cards(&f), 1);

    // When it answers again it does the work, and the card closes once
    // nothing waits there.
    std::fs::remove_file(f.core.config().data_dir.join("quick/calls")).unwrap();
    sequence(
        &f,
        &[
            r##"{"reply": "", "give": [{"task": "t1", "mate": "eng"}, {"task": "t2", "mate": "eng"}]}"##,
            r##"{"reply": "", "give": [{"task": "t2", "mate": "review"}]}"##,
        ],
    );
    watch(&f, now + HOUR).await;
    let second = heard(&f, 2);
    assert!(second.contains("eng isn't free"), "{second}");
    assert_eq!(holder(&f, "t2").as_deref(), Some("review"));
    assert_eq!(cards(&f), 1, "one still waits");
    run_sql(&f, "DELETE FROM crew_queue");
    crate::core::router_chat::close_proposals(&f.core.lock().db, 1);
    assert_eq!(cards(&f), 0);
}

#[test]
fn work_calls_it_only_while_someone_else_could_take_it() {
    let f = crew(MapMode::Auto);
    lead_is_busy(&f);
    // An hour is four doublings of the two minutes, and a bit.
    assert_eq!(waits(&f)[0], "wait:t1:4");
    // A run the owner holds stays.
    run_sql(
        &f,
        "INSERT INTO crew_run_holds (workspace, run, held_at) VALUES (1, 'rt1', 0)",
    );
    assert_eq!(waits(&f).len(), 2);
    let give = |mate: &str, task: &str| {
        f.core.give_task(
            1,
            &crate::core::captain::Give {
                task: task.into(),
                mate: mate.into(),
            },
        )
    };
    assert!(give("eng", "t1").unwrap_err().contains("holds"));
    assert!(give("lead", "t2").unwrap_err().contains("isn't free"));
    assert!(give("ghost", "t2").unwrap_err().contains("no mate `ghost`"));
    // Nobody else is free: there is nothing it could do.
    give("eng", "t2").unwrap();
    give("review", "t3").unwrap();
    run_sql(&f, "DELETE FROM crew_run_holds");
    assert!(waits(&f).is_empty());
    // The lead is done: it takes the task from its own queue.
    run_sql(
        &f,
        "UPDATE crew_claims SET state = 'completed' WHERE id = 'c1'",
    );
    assert!(waits(&f).is_empty());
}

#[tokio::test]
async fn the_same_trouble_calls_it_once_and_a_failed_call_is_tried_again() {
    let f = crew(MapMode::Auto);
    stranded(&f, "t1", 5);
    // No answer at all: the script of the fixture fails.
    let now = now_ms();
    watch(&f, now).await;
    assert_eq!(calls(&f), 1);
    watch(&f, now + 5 * 60_000).await;
    assert_eq!(calls(&f), 1);
    std::fs::remove_file(f.core.config().data_dir.join("quick/calls")).unwrap();
    let said = f.core.router_chat(1).unwrap().messages.len();
    sequence(&f, &[r##"{"reply": ""}"##, r##"{"reply": ""}"##]);
    watch(&f, now + 2 * HOUR).await;
    assert_eq!(calls(&f), 2, "asked, and sent back once");
    watch(&f, now + 2 * HOUR + 10 * 60_000).await;
    assert_eq!(calls(&f), 2);
    // An empty reply says nothing in the chat.
    assert_eq!(f.core.router_chat(1).unwrap().messages.len(), said);
}

#[tokio::test]
async fn queued_work_moves_to_the_stage_it_belongs_in() {
    let f = crew(MapMode::Auto);
    stranded(&f, "t1", 1);
    sequence(
        &f,
        &[
            r##"{"reply": "Moved.", "move": [{"task": "t1", "stage": "implement"}, {"task": "gone", "stage": "implement"}]}"##,
            r##"{"reply": "eng has it."}"##,
        ],
    );
    f.core.router_say(1, "eng can just do t1").await.unwrap();
    let second = heard(&f, 2);
    assert!(
        second.contains("`t1` moved from `triage` to `implement`."),
        "{second}"
    );
    assert!(
        second.contains("Not moved: `gone` isn't queued"),
        "{second}"
    );
    assert_eq!(
        one::<String>(&f, "SELECT stage FROM crew_tasks"),
        "implement"
    );
    // eng was free, so it took it at once.
    assert!(queued(&f).is_empty());
}

#[test]
fn by_itself_it_changes_the_map_once_a_day_and_never_back_to_what_was_undone() {
    let f = crew(MapMode::Auto);
    let edit = role("triage", "lead");
    assert!(matches!(
        f.core.shape_map(1, &edit, false),
        Shaped::Applied(_)
    ));
    assert!(refused(&f, &role("triage", "eng"), false).contains("last day"));
    // The owner isn't held to that.
    assert!(matches!(
        f.core.shape_map(1, &role("triage", "eng"), true),
        Shaped::Applied(_)
    ));
    f.core.undo_crew_map(1).unwrap();
    run_sql(&f, "UPDATE captain_changes SET at = 0");
    assert!(refused(&f, &role("triage", "eng"), false).contains("turned down"));
    assert_eq!(f.core.shape_map(1, &edit, false), Shaped::Same);
}

#[test]
fn it_leaves_pinned_lines_guards_and_work_in_hand_alone() {
    let f = crew(MapMode::Auto);
    // The owner sets who reviews, and a guard on the way out.
    let text = "stages:\n  triage:\n    role: lead\n    to:\n      - stage: implement\n  \
                implement:\n    role: eng\n    to:\n      - stage: review\n  review:\n    \
                role: review\n    to:\n      - stage: end\n        guard: ci_green\n";
    let saved = f.core.save_crew_map(1, text);
    let Ok(_) = saved else { panic!("{saved:?}") };
    run_sql(&f, "UPDATE workspaces SET map_pins = '[\"review.role\"]'");
    let pins = f.core.crew_map_settings(1).unwrap().pins;
    assert_eq!(pins.len(), 1, "{pins:?}");

    // A pinned line stays whatever it wants; asked, the owner sees it first.
    assert_eq!(
        f.core.shape_map(1, &role("review", "eng"), false),
        Shaped::Same
    );
    assert!(matches!(
        f.core.shape_map(1, &role("review", "eng"), true),
        Shaped::Card(_)
    ));
    run_sql(
        &f,
        "UPDATE router_chat SET state = 'map_declined' WHERE state = 'map_proposal'",
    );

    // Work can't get around the guard.
    let around = MapEdit {
        why: "faster".into(),
        set: vec![StageEdit {
            stage: "implement".into(),
            to: Some(
                ["review", "end"]
                    .map(|to| EdgeEdit {
                        stage: to.into(),
                        ..Default::default()
                    })
                    .into(),
            ),
            ..Default::default()
        }],
        ..Default::default()
    };
    let why = refused(&f, &around, false);
    assert!(why.contains("without the guard"), "{why}");
    assert!(matches!(
        f.core.shape_map(1, &around, true),
        Shaped::Card(_)
    ));
    run_sql(
        &f,
        "UPDATE router_chat SET state = 'map_declined' WHERE state = 'map_proposal'",
    );

    // It can't start a mate, so a stage for one that isn't there is refused.
    assert!(refused(&f, &role("triage", "pm"), false).contains("no open mate works as `pm`"));

    // A stage with work in hand stays until it is done.
    run_sql(
        &f,
        "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
             lease_until, claimed_at, renewed_at, from_id, from_label, task, handed_at)
         VALUES ('c1', 1, 'r1', 'triage', 'lead', 'm', 'claimed', 1, 0, 0, 0, 'm', 'm', 't', 0)",
    );
    let gone = MapEdit {
        why: "not needed".into(),
        remove: vec!["triage".into()],
        ..Default::default()
    };
    assert!(refused(&f, &gone, true).contains("1 task(s) in hand"));
}

#[tokio::test]
async fn a_new_mate_calls_the_captain_back_to_a_map_it_shaped() {
    let f = crew(MapMode::Auto);
    assert!(matches!(
        f.core.shape_map(1, &role("triage", "lead"), false),
        Shaped::Applied(_)
    ));
    let map = stages(&f);
    named(&f.core, "docs", None);
    let now = now_ms();
    f.core.tick_crew_maps(now);
    f.core.tick_crew_maps(now + 20_000);
    // A scan would have drawn the map afresh.
    assert_eq!(stages(&f), map);
    sequence(
        &f,
        &[r##"{"reply": "docs has no stage yet: what should it do?"}"##],
    );
    watch(&f, now + 20_000).await;
    assert!(heard(&f, 1).contains("A mate was added, removed or renamed."));
    assert!(heard(&f, 1).contains("in no stage of the map"));
    assert!(one::<Option<String>>(&f, "SELECT captain_due FROM workspaces").is_none());
}

#[tokio::test]
async fn it_codes_one_thing_itself_and_hands_the_rest_to_a_free_mate_in_one_turn() {
    let dir = tempfile::tempdir().unwrap();
    let f = coding_fixture(dir.path());
    named(&f.core, "eng", None);
    sequence(
        &f,
        &[
            r##"{"reply": "", "look": [{"search": "flag"}], "code": {"work": "Add the flag"},
                "tasks": [{"task": "Write the guide", "mate": "eng"}]}"##,
            r##"{"reply": "I add the flag, eng writes the guide."}"##,
        ],
    );
    let chat = f
        .core
        .router_say(1, "flag and guide, please")
        .await
        .unwrap();
    assert!(chat
        .messages
        .iter()
        .any(|m| m.text.starts_with("I add the flag, eng writes")));
    // What it kept for itself outlives the look, and it isn't told to again.
    let second = heard(&f, 2);
    assert!(
        second.contains("You already took this on yourself")
            && second.contains("- Add the flag")
            && second.contains("- Write the guide"),
        "{second}"
    );
    let who: String = one(
        &f,
        "SELECT m.name FROM crew_claims c JOIN mates m ON m.id = c.mate_id
         WHERE c.task = 'Write the guide' AND c.state = 'claimed'",
    );
    assert_eq!(who, "eng");
    let card = coding_card(&f.core, 1).await;
    assert_eq!(card.state.as_deref(), Some("running"));
    assert_eq!(
        one::<u32>(
            &f,
            "SELECT COUNT(*) FROM crew_tasks WHERE task = 'Add the flag'"
        ),
        0
    );
    // Its own coding mate is no pair of hands for the crew.
    let inner = f.core.lock();
    let coder = card.mate_id.unwrap();
    let label = inner.live[&coder].label();
    assert!(!crate::core::captain_sense::free(&inner, 1).contains(&label));
}

#[tokio::test]
async fn a_look_of_its_own_starts_no_coding_turn() {
    let dir = tempfile::tempdir().unwrap();
    let f = coding_fixture(dir.path());
    for name in ["lead", "eng", "review"] {
        named(&f.core, name, None);
    }
    let now = lead_is_busy(&f);
    sequence(
        &f,
        &[
            r##"{"reply": "Handed on.", "code": {"work": "Do t1"}, "give": [{"task": "t1", "mate": "eng"},
                {"task": "t2", "mate": "review"}]}"##,
            r##"{"reply": "Handed on."}"##,
        ],
    );
    watch(&f, now).await;
    assert_eq!(holder(&f, "t1").as_deref(), Some("eng"));
    let q: serde_json::Value = serde_json::from_slice(
        &std::fs::read(f.core.config().data_dir.join("quick/question.1.json")).unwrap(),
    )
    .unwrap();
    assert!(!q["system"]
        .as_str()
        .unwrap()
        .contains("your own coding session"));
    let chat = f.core.router_chat(1).unwrap().messages;
    assert!(chat.iter().all(|m| m.coding_turn.is_none()));
}

#[test]
fn a_stage_that_exists_moves_where_after_says_and_the_owner_reads_so() {
    let f = crew(MapMode::Auto);
    let names = |f: &Fixture| -> Vec<String> { stages(f).into_iter().map(|(s, _)| s).collect() };
    let before = names(&f);
    assert_eq!(before[..2], ["triage", "implement"], "{before:?}");
    let edit = |after: &str| MapEdit {
        why: "Requests come in ready to build".into(),
        set: vec![StageEdit {
            stage: "implement".into(),
            after: Some(after.into()),
            to: Some(
                ["review", "triage", "end"]
                    .map(|s| EdgeEdit {
                        stage: s.into(),
                        ..Default::default()
                    })
                    .into(),
            ),
            ..Default::default()
        }],
        ..Default::default()
    };
    assert!(refused(&f, &edit("nowhere"), true).contains("no such stage"));
    assert!(refused(&f, &edit("implement"), true).contains("no such stage"));
    let said = match f.core.shape_map(1, &edit("start"), true) {
        Shaped::Applied(l) | Shaped::Card(l) => l,
        other => panic!("{other:?}"),
    };
    assert!(said.contains("starts work in `implement`"), "{said}");
    assert_eq!(names(&f)[..2], ["implement", "triage"]);
    assert_eq!(names(&f).len(), before.len());
}

#[test]
fn a_mate_that_stopped_with_its_task_open_is_not_called_busy() {
    let f = crew(MapMode::Auto);
    let lead: String = one(&f, "SELECT id FROM mates WHERE name = 'lead'");
    let digest = |f: &Fixture| {
        let inner = f.core.lock();
        let map = crate::core::crew::CrewMap::default_map();
        crate::core::captain_sense::digest(&inner, 1, &map, now_ms())
    };
    let (conn, _rx) = connect(&f.core, &lead);
    super::crew_queue::free(&f, &lead, conn);
    let line = |d: &str| {
        d.lines()
            .find(|l| l.contains("lead (profile"))
            .unwrap()
            .to_owned()
    };
    assert!(line(&digest(&f)).contains("free"), "{}", line(&digest(&f)));
    run_sql(
        &f,
        &format!(
            "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, epoch, state,
                 from_id, from_label, task, handed_at, claimed_at, lease_until, renewed_at)
             VALUES ('c1', 1, 'r1', 'triage', 'lead', '{}', 1, 'claimed', 'router', 'Router',
                     'Write the README', 0, 0, 0, 0)",
            lead
        ),
    );
    let l = line(&digest(&f));
    assert!(
        l.contains("not working") && l.contains("Write the README"),
        "{l}"
    );
    assert!(!l.contains("busy"), "{l}");
}

#[test]
fn only_a_mate_of_another_stage_is_told_why_it_got_the_task() {
    for (to, told) in [("pm", false), ("eng", true)] {
        let f = crew(MapMode::Auto);
        named(&f.core, "pm", None);
        stranded(&f, "t1", 1);
        let give = Give {
            task: "t1".into(),
            mate: to.into(),
        };
        f.core.give_task(1, &give).unwrap();
        assert_eq!(holder(&f, "t1").as_deref(), Some(to));
        let note: Option<String> = one(&f, "SELECT context FROM crew_claims WHERE task_id = 't1'");
        assert_eq!(note.unwrap_or_default().contains("was free"), told, "{to}");
    }
}

/// Every mate of [`crew`] has work in hand but `spare`.
fn all_busy_but(f: &Fixture, spare: &[&str]) {
    let now = now_ms();
    let mates: Vec<(String, String)> = {
        let inner = f.core.lock();
        let mut s = inner
            .db
            .prepare("SELECT id, name FROM mates WHERE closed_at IS NULL")
            .unwrap();
        let rows = s.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        rows.map(|r| r.unwrap()).collect()
    };
    for (id, name) in mates.iter().filter(|(_, m)| !spare.contains(&m.as_str())) {
        run_sql(
            f,
            &format!(
                "INSERT OR IGNORE INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                     lease_until, claimed_at, renewed_at, from_id, from_label, task, handed_at)
                 VALUES ('b{id}', 1, 'rb{id}', 'implement', '{name}', '{id}', 'claimed', 1,
                         {0}, {now}, {now}, 'router', 'Router', 'Long work', {now})",
                now + HOUR
            ),
        );
    }
}

/// `id` waits `minutes` in review.
fn review_waits(f: &Fixture, id: &str, minutes: i64) {
    stranded(f, id, 0);
    let at = now_ms() - minutes * 60_000;
    run_sql(
        f,
        &format!(
            "UPDATE crew_queue SET stage = 'review', role = 'review', enqueued_at = {at}
             WHERE task_id = '{id}';
             UPDATE crew_tasks SET stage = 'review', role = 'review' WHERE id = '{id}'"
        ),
    );
}

fn start(role: &str) -> Start {
    Start {
        role: role.into(),
        why: "Reviews pile up".into(),
        model: None,
        asked: false,
    }
}

fn close(mate: &str) -> Close {
    Close {
        mate: mate.into(),
        why: "It did nothing for days".into(),
        asked: false,
    }
}

/// [`close`] as the owner asked for it.
fn asked(mate: &str) -> Close {
    Close {
        asked: true,
        ..close(mate)
    }
}

/// The names of the open mates, by number.
fn open(f: &Fixture) -> Vec<String> {
    f.core.list().into_iter().filter_map(|m| m.name).collect()
}

/// Mate `name` was last given something `ms` ago.
fn rested(f: &Fixture, name: &str, ms: i64) {
    let at = now_ms() - ms;
    let id: String = one(f, &format!("SELECT id FROM mates WHERE name = '{name}'"));
    f.core.wait_started(&id, std::time::Duration::from_secs(10));
    run_sql(
        f,
        &format!("UPDATE mates SET created_at = {at} WHERE name = '{name}'"),
    );
    let mut inner = f.core.lock();
    let l = inner
        .live
        .values_mut()
        .find(|l| l.rec.name.as_deref() == Some(name))
        .unwrap();
    l.last_activity_at = at;
    // The lead stays the first mate.
    for l in inner.live.values_mut() {
        l.rec.created_at = at - i64::from(l.rec.number == 1);
    }
}

fn crew_lines(f: &Fixture) -> Vec<ttyl_api::api::RouterChatMessage> {
    let mut chat = f.core.router_chat(1).unwrap().messages;
    chat.retain(|m| m.steer.as_ref().is_some_and(|s| s.field == "open"));
    chat
}

#[tokio::test]
async fn with_everyone_busy_it_starts_a_mate_without_asking_and_undo_closes_it() {
    let f = crew(MapMode::Propose);
    all_busy_but(&f, &[]);
    review_waits(&f, "t1", 4);
    sequence(
        &f,
        &[r##"{"reply": "", "start": [{"role": "review", "why": "Reviews pile up"}]}"##],
    );
    // A short wait is no reason.
    let now = now_ms();
    watch(&f, now).await;
    assert_eq!(calls(&f), 0);
    let no = f
        .core
        .start_mate(1, &start("review"), By::Look)
        .unwrap_err();
    assert!(no.contains("nothing needs another `review`"), "{no}");

    run_sql(
        &f,
        "UPDATE crew_queue SET enqueued_at = enqueued_at - 120000",
    );
    f.core.propose_mates(now);
    watch(&f, now + 2 * 60_000).await;
    assert_eq!(open(&f), ["lead", "eng", "review", "review-2"]);
    let asked = heard(&f, 1);
    assert!(asked.contains("no mate is free to take it"), "{asked}");
    assert_eq!(calls(&f), 1, "the mate on its way covers the task");
    // No card asks the owner; one line tells them, and undoes it.
    f.core.propose_mates(now + HOUR);
    let chat = f.core.router_chat(1).unwrap().messages;
    assert!(chat.iter().all(|m| m.state.as_deref() != Some("proposal")));
    let line = crew_lines(&f).pop().unwrap();
    assert_eq!(line.from_label.as_deref(), Some("review-2"));
    assert_eq!(line.to_label.as_deref(), Some("started"));
    assert_eq!(line.text, "Reviews pile up");
    let undone = f.core.undo_steer(1, &line.id).unwrap();
    assert_eq!(undone.state.as_deref(), Some("undone"));
    assert_eq!(open(&f), ["lead", "eng", "review"]);
    assert!(f.core.undo_steer(1, &line.id).is_err());
    // The owner didn't want it: not again today, and the card is back.
    review_waits(&f, "t2", 30);
    let no = f
        .core
        .start_mate(1, &start("review"), By::Look)
        .unwrap_err();
    assert!(no.contains("the owner closed a `review`"), "{no}");
    f.core.propose_mates(now + HOUR);
    let chat = f.core.router_chat(1).unwrap().messages;
    assert!(chat.iter().any(|m| m.state.as_deref() == Some("proposal")));
}

#[tokio::test]
async fn the_card_asks_the_owner_when_the_captain_cant_run_to_start_one() {
    let f = crew(MapMode::Auto);
    all_busy_but(&f, &[]);
    review_waits(&f, "t1", 6);
    let cards = || -> u32 {
        one(
            &f,
            "SELECT COUNT(*) FROM router_chat WHERE state = 'proposal'",
        )
    };
    // The Captain goes first, but its agent doesn't answer.
    let now = now_ms();
    f.core.propose_mates(now);
    watch(&f, now).await;
    assert_eq!((calls(&f), cards()), (1, 0));
    f.core.propose_mates(now + 4 * 60_000);
    assert_eq!(cards(), 1);
}

#[test]
fn by_itself_it_starts_only_what_the_waiting_work_needs() {
    let no = |f: &Fixture, role: &str| f.core.start_mate(1, &start(role), By::Look).unwrap_err();
    // The owner keeps the crew.
    let f = crew(MapMode::Manual);
    all_busy_but(&f, &[]);
    review_waits(&f, "t1", 30);
    assert!(no(&f, "review").contains("the owner decides"));

    // Someone free can take it.
    let f = crew(MapMode::Auto);
    all_busy_but(&f, &["eng"]);
    review_waits(&f, "t1", 30);
    assert!(no(&f, "review").contains("nothing needs"));

    // One mate a task, and no more than three of its own.
    let f = crew(MapMode::Auto);
    all_busy_but(&f, &[]);
    assert!(no(&f, "designer").contains("no stage"));
    for t in ["t1", "t2", "t3", "t4"] {
        review_waits(&f, t, 30);
    }
    for _ in 0..3 {
        f.core.start_mate(1, &start("review"), By::Look).unwrap();
        all_busy_but(&f, &["lead", "eng", "review"]);
    }
    assert!(no(&f, "review").contains("3 mates you started"));
    // The map isn't scanned again for them.
    let same: bool = {
        let inner = f.core.lock();
        let now = crate::core::crew_map_apply::crew_print(&inner.db, 1);
        inner
            .db
            .query_row(
                "SELECT map_fp = ?1 FROM workspaces WHERE n = 1",
                [now],
                |r| r.get(0),
            )
            .unwrap()
    };
    assert!(same);
}

#[tokio::test]
async fn the_owner_asks_for_a_mate_and_it_gets_the_first_task() {
    let f = crew(MapMode::Manual);
    sequence(
        &f,
        &[r##"{"reply": "A second reviewer is on it.",
            "start": [{"role": "review", "why": "You asked for one", "asked": true}],
            "tasks": [{"task": "Review the feed PR", "stage": "review", "mate": "review-2"}]}"##],
    );
    let chat = f
        .core
        .router_say(1, "start another reviewer")
        .await
        .unwrap();
    assert!(open(&f).contains(&"review-2".to_owned()));
    let task = &chat
        .messages
        .iter()
        .flat_map(|m| &m.tasks)
        .next()
        .unwrap()
        .id;
    assert_eq!(holder(&f, task).as_deref(), Some("review-2"));
    // The bounds hold for what it runs on (on a machine without Codex, that does).
    let only = super::bounds::bounds(PermissionMode::AcceptEdits, "low", "high", &["claude"]);
    super::bounds::put(&f, Some(only)).unwrap();
    let mut s = start("review");
    s.model = Some("codex/gpt-5.5".into());
    s.asked = true;
    let no = f.core.start_mate(1, &s, By::Owner(&[])).unwrap_err();
    assert!(no.contains("bounds") || no.contains("installed"), "{no}");
}

#[tokio::test]
async fn work_the_owner_brings_gets_a_mate_at_once_when_nobody_is_free() {
    let brings = r##"{"reply": "On it.", "start": [{"role": "review", "why": "All are busy"}],
        "tasks": [{"task": "Review the feed PR", "stage": "review", "mate": "review-2"}]}"##;
    let f = crew(MapMode::Propose);
    all_busy_but(&f, &[]);
    sequence(&f, &[brings]);
    let chat = f.core.router_say(1, "review the feed PR").await.unwrap();
    let task = &chat
        .messages
        .iter()
        .flat_map(|m| &m.tasks)
        .next()
        .unwrap()
        .id;
    assert_eq!(holder(&f, task).as_deref(), Some("review-2"));
    // It is the Captain's own, so it counts as one and closes sooner.
    let own: bool = one(&f, "SELECT asked = 0 FROM captain_crew");
    assert!(own);

    // A free mate takes it instead, and in Manual the crew is the owner's.
    for (mode, spare, why) in [
        (MapMode::Propose, &["eng"][..], "nothing needs another"),
        (MapMode::Manual, &[][..], "the owner decides"),
    ] {
        let f = crew(mode);
        all_busy_but(&f, spare);
        sequence(&f, &[brings, r##"{"reply": "It is queued."}"##]);
        let chat = f.core.router_say(1, "review the feed PR").await.unwrap();
        assert_eq!(open(&f).len(), 3);
        assert!(heard(&f, 2).contains(why), "{}", heard(&f, 2));
        assert!(chat.messages.iter().any(|m| !m.tasks.is_empty()));
    }
}

#[test]
fn in_an_answer_its_own_ideas_keep_to_the_limits() {
    let f = crew(MapMode::Auto);
    all_busy_but(&f, &[]);
    let tasks = |k: usize| {
        let mut t = crate::core::router_chat::Wanted::from("Review it");
        t.stage = Some("review".into());
        vec![t; k]
    };
    let begin = |s: &Start, k: usize| f.core.start_mate(1, s, By::Owner(&tasks(k)));
    // One mate a task, the one on its way included.
    assert!(begin(&start("review"), 0).is_err());
    begin(&start("review"), 1).unwrap();
    let no = begin(&start("review"), 1).unwrap_err();
    assert!(no.contains("nothing needs another"), "{no}");
    begin(&start("review"), 2).unwrap();
    begin(&start("review"), 3).unwrap();
    let no = begin(&start("review"), 9).unwrap_err();
    assert!(no.contains("3 mates you started"), "{no}");
    // The owner may ask for more.
    let mut s = start("review");
    s.asked = true;
    begin(&s, 0).unwrap();
    // On its own look the mark means nothing.
    assert!(f.core.start_mate(1, &s, By::Look).is_err());

    // It closes the lead when asked, not as an idea of its own.
    let f = crew(MapMode::Auto);
    rested(&f, "lead", 9 * 24 * HOUR);
    let no = f.core.close_mate(1, &close("lead"), By::Owner(&[]));
    assert!(no.is_err_and(|e| e.contains("leads")));
    assert!(f.core.close_mate(1, &asked("lead"), By::Look).is_err());
    f.core
        .close_mate(1, &asked("lead"), By::Owner(&[]))
        .unwrap();
}

#[test]
fn two_pieces_of_work_the_owner_brings_get_a_mate_each() {
    let f = crew(MapMode::Auto);
    all_busy_but(&f, &[]);
    let first = {
        let inner = f.core.lock();
        let map = crate::core::factory::crew_map(&inner.db, &inner.data_dir, 1).map;
        map.stages[0].clone()
    };
    assert_ne!(first.role, "review");
    let mut review = crate::core::router_chat::Wanted::from("Review it");
    review.stage = Some("review".into());
    // The other names no stage, so it enters at the first.
    let tasks = [review, "Build it".into()];
    let by = By::Owner(&tasks);
    f.core.start_mate(1, &start("review"), by).unwrap();
    f.core.start_mate(1, &start(&first.role), by).unwrap();
    assert!(f.core.start_mate(1, &start("review"), by).is_err());
    assert_eq!(open(&f).len(), 5);
}

#[tokio::test]
async fn without_memory_it_starts_none_by_itself_and_says_when_an_asked_one_waits() {
    use crate::host::{Memory, Pressure};
    let f = crew(MapMode::Auto);
    all_busy_but(&f, &[]);
    f.core.simulate_memory(Memory {
        free: Some(1 << 30),
        total: Some(16 << 30),
        pressure: Some(Pressure::Critical),
    });
    {
        // None of them can settle to make room.
        let mut inner = f.core.lock();
        for l in inner.live.values_mut() {
            l.background = vec![ttyl_api::channel::BackgroundCommand {
                id: "bg".into(),
                command: "cargo test".into(),
                started_at: now_ms(),
            }];
        }
    }
    let tasks = [{
        let mut t = crate::core::router_chat::Wanted::from("Review it");
        t.stage = Some("review".into());
        t
    }];
    let by = By::Owner(&tasks);
    let no = f.core.start_mate(1, &start("review"), by).unwrap_err();
    assert!(no.contains("memory"), "{no}");
    assert_eq!(open(&f).len(), 3);
    let mut s = start("review");
    s.asked = true;
    let (_, waits) = f.core.start_mate(1, &s, by).unwrap();
    assert!(waits.is_some_and(|w| w.contains("no room to run")));
    // The owner reads it under the Captain's words.
    sequence(
        &f,
        &[
            r##"{"reply": "Done.", "start": [{"role": "review", "why": "You asked", "asked": true}]}"##,
        ],
    );
    let chat = f.core.router_say(1, "start a reviewer").await.unwrap();
    let said = &chat
        .messages
        .iter()
        .rfind(|m| m.role == "router" && m.steer.is_none());
    let said = &said.unwrap().text;
    assert!(said.contains("review-3 has no room to run"), "{said}");
}

#[tokio::test]
async fn a_mate_it_cant_start_is_said_in_the_reply() {
    let f = crew(MapMode::Auto);
    let bad = r##"{"reply": "Done.", "start": [{"role": "Not A Name!", "why": "You asked", "asked": true}]}"##;
    sequence(&f, &[bad, bad, bad, bad]);
    let chat = f.core.router_say(1, "start one").await.unwrap();
    let last = chat.messages.last().unwrap();
    assert!(last.text.contains("I couldn't start"), "{}", last.text);
    assert_eq!(open(&f).len(), 3);
}

#[tokio::test]
async fn it_closes_a_mate_that_rested_for_days_and_undo_brings_it_back_to_stay() {
    let f = crew(MapMode::Propose);
    named(&f.core, "review-2", None);
    rested(&f, "review-2", 4 * 24 * HOUR);
    sequence(
        &f,
        &[r##"{"reply": "", "close": [{"mate": "review-2", "why": "Four idle days"}]}"##],
    );
    let now = now_ms();
    watch(&f, now).await;
    let asked = heard(&f, 1);
    assert!(asked.contains("review-2 did nothing for 4 days"), "{asked}");
    assert_eq!(open(&f), ["lead", "eng", "review"]);
    let line = crew_lines(&f).pop().unwrap();
    assert_eq!(line.to_label.as_deref(), Some("closed"));

    f.core.undo_steer(1, &line.id).unwrap();
    assert!(open(&f).contains(&"review-2".to_owned()));
    rested(&f, "review-2", 9 * 24 * HOUR);
    let no = f
        .core
        .close_mate(1, &close("review-2"), By::Look)
        .unwrap_err();
    assert!(no.contains("the owner pinned"), "{no}");
}

#[test]
fn by_itself_it_closes_no_mate_the_crew_or_the_owner_needs() {
    let f = crew(MapMode::Auto);
    for m in ["review-2", "web"] {
        named(&f.core, m, None);
    }
    let no = |mate: &str| f.core.close_mate(1, &close(mate), By::Look).unwrap_err();
    for m in ["lead", "eng", "review", "review-2", "web"] {
        rested(&f, m, 9 * 24 * HOUR);
    }
    assert!(no("lead").contains("leads"));
    assert!(no("eng").contains("the only one who works"));
    assert!(no("ghost").contains("there is no mate"));
    run_sql(
        &f,
        "INSERT INTO routines (id, mate, profile, workspace, schedule, prompt, created_at)
         VALUES ('rt', 'web', 'default', 1, '', 'Check the site', 0)",
    );
    assert!(no("web").contains("a routine"), "{}", no("web"));
    run_sql(&f, "DELETE FROM routines");
    rested(&f, "review-2", 2 * 24 * HOUR);
    assert!(no("review-2").contains("not long ago"));
    // One it started itself came for a rush: two hours are enough.
    let id: String = one(&f, "SELECT id FROM mates WHERE name = 'review-2'");
    run_sql(
        &f,
        &format!(
            "INSERT INTO captain_crew (id, workspace, at, asked, started, mate_id, role, line)
             VALUES ('x', 1, 0, 0, 1, '{id}', 'review', 'l')"
        ),
    );
    rested(&f, "review-2", 3 * HOUR);
    // A feed digest is no work.
    run_sql(
        &f,
        &format!(
            "INSERT INTO messages (id, seq, mate_id, role, kind, text, created_at, delivered_at,
                 answered_at, from_label)
             VALUES ('mf', 999, '{id}', 'user', 'handoff', 'news', {0}, {0}, {0}, 'crew feed')",
            now_ms()
        ),
    );
    f.core.close_mate(1, &close("review-2"), By::Look).unwrap();

    // Work in hand stops the owner's word too.
    all_busy_but(&f, &["lead"]);
    let busy = f
        .core
        .close_mate(1, &asked("web"), By::Owner(&[]))
        .unwrap_err();
    assert!(busy.contains("still has a task open"), "{busy}");
    run_sql(&f, "DELETE FROM crew_claims");
    f.core
        .close_mate(1, &asked("#2 eng"), By::Owner(&[]))
        .unwrap();
    assert_eq!(open(&f), ["lead", "review", "web"]);
}
