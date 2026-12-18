//! Scoring finished runs (#592).

use super::crew_queue::team_on;
use super::*;
use crate::core::crew_rubrics::{parse as parse_rubrics, DEFAULT_RUBRICS};
use crate::core::crew_run_scores::{applicable, line, parse, pick, prompt, Record};

const MIN: i64 = 60_000;

fn rubrics() -> Vec<ttyl_api::api::CrewRubric> {
    parse_rubrics(DEFAULT_RUBRICS, None).unwrap()
}

fn record() -> Record {
    Record {
        tag: "LIN-48".into(),
        task: "Add the share sheet".into(),
        steps: vec![("review".into(), "rev: LGTM".into())],
        merges: vec![],
    }
}

fn task(f: &Fixture, id: &str, run: &str, state: &str, ended_ago: i64) {
    let at = now_ms() - ended_ago;
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO crew_tasks (id, workspace, run, stage, role, state, from_id, from_label,
                                     task, handed_at, created_at, ended_at)
             VALUES (?1, 1, ?2, 'implement', 'r', ?3, 'm', 'm', 'do it', ?4, ?4, ?4)",
            params![id, run, state, at],
        )
        .unwrap();
}

fn pick_one(f: &Fixture) -> Option<String> {
    let inner = f.core.lock();
    pick(&inner.db, &inner.data_dir, 1, now_ms()).map(|j| j.run)
}

const ANSWER: &str = r#"Sure:
{"rubrics": {
  "eng-pr": [
    {"id": "scope", "score": 0.9, "hint": "Only the share sheet changed.\nMore."},
    {"id": "tests", "score": 1.4, "hint": "Covered."},
    {"id": "handoff", "score": 0.2, "hint": "No why in the PR."}],
  "eng-review": [
    {"id": "real", "score": 0.8},
    {"id": "missed", "score": 0.7, "hint": "ok"}]}}"#;

#[test]
fn the_answer_becomes_a_part_per_rubric_with_clamped_scores() {
    let parts = parse(ANSWER, &rubrics());
    assert_eq!(parts.len(), 2);
    let run = &parts[0];
    assert_eq!((run.rubric.as_str(), run.stage.as_str()), ("eng-pr", ""));
    assert_eq!(run.criteria[0].hint, "Only the share sheet changed.");
    assert_eq!(run.criteria[1].score, 1.0);
    assert!((run.score - (0.9 + 1.0 + 0.2) / 3.0).abs() < 1e-9);
    assert!(run.pass);
    assert_eq!(parts[1].stage, "review");
    assert!((parts[1].score - 0.75).abs() < 1e-9);
}

#[test]
fn a_rubric_missing_a_criterion_is_not_graded_and_junk_grades_nothing() {
    let half = r#"{"rubrics": {"eng-pr": [{"id": "scope", "score": 0.9}],
        "eng-review": [{"id": "real", "score": 0.8}, {"id": "missed", "score": 0.7}]}}"#;
    let parts = parse(half, &rubrics());
    assert_eq!(parts.len(), 1);
    assert_eq!(parts[0].rubric, "eng-review");
    for bad in [
        "",
        "no json here",
        "{\"rubrics\": 3}",
        "{\"rubrics\": {\"x\": []}}",
    ] {
        assert!(parse(bad, &rubrics()).is_empty(), "{bad}");
    }
}

#[test]
fn the_line_names_the_verdict_and_the_weakest_low_criterion() {
    let parts = parse(ANSWER, &rubrics());
    let text = line("LIN-48", &parts);
    assert!(
        text.starts_with("LIN-48 scored 0.70 · pass (eng-pr, passing 0.70)"),
        "{text}"
    );
    assert!(text.contains("review 0.75 pass"), "{text}");
    assert!(
        text.ends_with("low: The PR says what and why 0.20 (No why in the PR.)"),
        "{text}"
    );
    let good = parse(&ANSWER.replace("0.2,", "0.9,"), &rubrics());
    assert!(!line("LIN-48", &good).contains("low:"));
}

#[test]
fn only_rubrics_that_fit_the_run_and_the_sampling_apply() {
    let all = rubrics();
    let both = applicable(&all, &["implement", "review"], 0);
    assert_eq!(both.len(), 2);
    let no_review = applicable(&all, &["implement"], 0);
    assert_eq!(no_review.len(), 1);
    assert_eq!(no_review[0].target, "run");
    let sampled = parse_rubrics(
        "sampling: 1 in 2\nrubrics:\n  a:\n    target: run\n    criteria:\n      - id: x\n        label: X\n  m:\n    target: mate\n    for: eng\n    sampling: every\n    criteria:\n      - id: y\n        label: Y\n",
        None,
    )
    .unwrap();
    assert_eq!(applicable(&sampled, &[], 0).len(), 1);
    assert!(applicable(&sampled, &[], 1).is_empty());
    let p = prompt(&record(), &both);
    assert!(p.contains("Rubric `eng-pr` grades the whole run"));
    assert!(p.contains("Rubric `eng-review` grades the review stage"));
    assert!(p.contains("`scope`: Scope matches the issue (Did the change"));
}

#[test]
fn a_finished_quiet_run_is_picked_once_and_stays_graded() {
    let f = fixture();
    team_on(&f);
    task(&f, "t1", "r_done", "completed", 5 * MIN);
    task(&f, "t2", "r_busy", "completed", 5 * MIN);
    task(&f, "t3", "r_busy", "claimed", 5 * MIN);
    task(&f, "t4", "r_fresh", "completed", 1000);
    task(&f, "t5", "r_failed", "failed", 5 * MIN);
    task(&f, "t6", "r_old", "completed", 7 * 3_600_000);
    assert_eq!(pick_one(&f).as_deref(), Some("r_done"));
    // Looked at but not graded (the judge failed): waits out the retry gap.
    {
        let inner = f.core.lock();
        inner
            .db
            .execute(
                "INSERT INTO crew_run_scores (workspace, run, ordinal, state, tries, at)
                 VALUES (1, 'r_done', 0, 'failed', 1, ?1)",
                [now_ms()],
            )
            .unwrap();
    }
    assert_eq!(pick_one(&f), None);
    f.core
        .lock()
        .db
        .execute("UPDATE crew_run_scores SET at = at - 11 * 60000", [])
        .unwrap();
    assert_eq!(pick_one(&f).as_deref(), Some("r_done"));
    f.core
        .lock()
        .db
        .execute(
            "UPDATE crew_run_scores SET tries = 3, at = at - 11 * 60000",
            [],
        )
        .unwrap();
    assert_eq!(pick_one(&f), None);
}

#[test]
fn sampling_off_sets_runs_aside_and_the_score_reads_back() {
    let f = fixture();
    team_on(&f);
    let dir = f.core.lock().data_dir.join("crew");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join("1.rubrics.yml"),
        "sampling: off\nrubrics:\n  eng-pr:\n    target: run\n    criteria:\n      - id: scope\n        label: Scope\n",
    )
    .unwrap();
    task(&f, "t1", "r_a", "completed", 5 * MIN);
    assert_eq!(pick_one(&f), None);
    let state: String = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT state FROM crew_run_scores WHERE run = 'r_a'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(state, "skipped");
    assert!(matches!(
        f.core.crew_run_score(1, "r_a"),
        Err(CoreError::NotFound(_))
    ));
}

#[test]
fn a_graded_run_is_read_back_and_posts_one_router_line() {
    let f = fixture();
    team_on(&f);
    task(&f, "t1", "r_a", "completed", 5 * MIN);
    let mut job = {
        let inner = f.core.lock();
        pick(&inner.db, &inner.data_dir, 1, now_ms()).unwrap()
    };
    assert_eq!(job.sampling, "every");
    assert_eq!(job.rubrics.len(), 1, "no review stage in this run");
    job.rubrics = rubrics();
    let parts = parse(ANSWER, &job.rubrics);
    let said = {
        let inner = f.core.lock();
        crate::core::crew_run_scores::store_for_test(&inner.db, 1, &job, parts)
    };
    assert!(said.is_some());
    let s = f.core.crew_run_score(1, "r_a").unwrap();
    assert_eq!(s.run, "r_a");
    assert_eq!(s.run_score.unwrap().rubric, "eng-pr");
    assert_eq!(s.stages.len(), 1);
    assert_eq!(s.stages[0].stage, "review");
    assert_eq!(pick_one(&f), None);
}
