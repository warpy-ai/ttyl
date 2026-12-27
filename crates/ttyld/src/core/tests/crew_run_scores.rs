//! Scoring finished runs (#592).

use super::crew_queue::team_on;
use super::*;
use crate::core::crew_rubrics::{parse as parse_rubrics, DEFAULT_RUBRICS};
use crate::core::crew_run_scores::{applicable, cut_diff, line, parse, pick, prompt, Record};

const MIN: i64 = 60_000;

fn rubrics() -> Vec<ttyl_api::api::CrewRubric> {
    parse_rubrics(DEFAULT_RUBRICS, None).unwrap()
}

fn record() -> Record {
    Record {
        tag: "LIN-48".into(),
        task: "Add the share sheet".into(),
        stages: vec!["review".into()],
        steps: vec![("review".into(), "rev: LGTM".into())],
        merges: vec![],
        tasks: vec![],
        prs: vec![],
        pulls: vec![],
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
    let text = line(&parts);
    assert!(
        text.starts_with("scored 0.70 · pass (eng-pr, passing 0.70)"),
        "{text}"
    );
    assert!(text.contains("review 0.75 pass"), "{text}");
    assert!(
        text.ends_with("low: The PR says what and why 0.20 (No why in the PR.)"),
        "{text}"
    );
    let good = parse(&ANSWER.replace("0.2,", "0.9,"), &rubrics());
    assert!(!line(&good).contains("low:"));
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

fn claims(f: &Fixture, run: &str, stages: &[&str]) {
    let inner = f.core.lock();
    for (i, stage) in stages.iter().enumerate() {
        inner
            .db
            .execute(
                "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                                          lease_until, claimed_at, renewed_at, ended_at, reason,
                                          from_id, from_label, task, handed_at)
                 VALUES (?1, 1, ?2, ?3, 'eng', 'm', 'completed', 1, 0, ?4, ?4, ?4, 'ok', '', '', 't', ?4)",
                rusqlite::params![format!("c{i}"), run, stage, 1000 + i as i64],
            )
            .unwrap();
    }
}

#[test]
fn a_long_run_keeps_its_last_stages_and_shows_the_judge_the_newest_steps() {
    let f = fixture();
    team_on(&f);
    task(&f, "t1", "r_long", "completed", 5 * MIN);
    let mut stages = vec!["implement"; 14];
    stages.push("review");
    claims(&f, "r_long", &stages);
    let job = {
        let inner = f.core.lock();
        pick(&inner.db, &inner.data_dir, 1, now_ms()).unwrap()
    };
    assert!(job.record.stages.contains(&"review".to_owned()));
    assert_eq!(job.record.steps.len(), 12);
    assert_eq!(job.record.steps.last().unwrap().0, "review");
    assert!(job.rubrics.iter().any(|r| r.applies_to == "review"));
}

#[test]
fn a_failed_run_that_samples_to_nothing_is_set_aside_not_picked_again() {
    let f = fixture();
    team_on(&f);
    task(&f, "t1", "r_a", "completed", 5 * MIN);
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO crew_run_scores (workspace, run, ordinal, state, tries, at)
             VALUES (1, 'r_a', 0, 'failed', 1, ?1)",
            [now_ms() - 11 * MIN],
        )
        .unwrap();
    let dir = f.core.lock().data_dir.join("crew");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join("1.rubrics.yml"),
        "sampling: off\nrubrics:\n  eng-pr:\n    target: run\n    criteria:\n      - id: scope\n        label: Scope\n",
    )
    .unwrap();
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
}

#[test]
fn a_half_grade_is_tried_again() {
    let f = fixture();
    team_on(&f);
    task(&f, "t1", "r_a", "completed", 5 * MIN);
    let mut job = {
        let inner = f.core.lock();
        pick(&inner.db, &inner.data_dir, 1, now_ms()).unwrap()
    };
    job.rubrics = rubrics();
    let mut parts = parse(ANSWER, &job.rubrics);
    parts.pop();
    let said = {
        let inner = f.core.lock();
        crate::core::crew_run_scores::store_for_test(&inner.db, 1, &job, parts)
    };
    assert!(said.is_none());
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
    assert_eq!(state, "failed");
}

#[test]
fn a_criterion_answered_twice_leaves_its_rubric_out() {
    let twice = r#"{"rubrics": {"eng-review": [{"id": "real", "score": 0.8},
        {"id": "real", "score": 0.1}, {"id": "missed", "score": 0.7}]}}"#;
    assert!(parse(twice, &rubrics()).is_empty());
}

/// The review of #1075 scored 0.00 for want of evidence, not for bad work.
#[test]
fn what_the_judge_cannot_tell_is_left_ungraded_not_scored_zero() {
    let some = ANSWER.replace(r#""score": 1.4"#, r#""score": null"#);
    let parts = parse(&some, &rubrics());
    let run = &parts[0];
    assert_eq!(run.criteria.len(), 2);
    assert_eq!(run.ungraded, ["Tests cover the change"]);
    assert!((run.score - (0.9 + 0.2) / 2.0).abs() < 1e-9);
    let text = line(&parts);
    assert!(
        text.ends_with(" · not graded: Tests cover the change"),
        "{text}"
    );
}

#[test]
fn a_run_with_nothing_to_grade_is_set_aside_without_a_score() {
    let f = fixture();
    team_on(&f);
    task(&f, "t1", "r_a", "completed", 5 * MIN);
    let job = {
        let inner = f.core.lock();
        pick(&inner.db, &inner.data_dir, 1, now_ms()).unwrap()
    };
    let raw = r#"{"rubrics": {"eng-pr": [{"id": "scope", "score": null},
        {"id": "tests", "score": null}, {"id": "handoff", "score": null}]}}"#;
    let parts = parse(raw, &job.rubrics);
    assert_eq!(parts.len(), 1, "null is an answer, not a missing one");
    assert!(!parts[0].pass);
    let inner = f.core.lock();
    assert_eq!(
        crate::core::crew_run_scores::store_for_test(&inner.db, 1, &job, parts),
        None
    );
    let state: String = inner
        .db
        .query_row(
            "SELECT state FROM crew_run_scores WHERE run = 'r_a'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(state, "skipped");
}

#[test]
fn the_judge_gets_every_task_with_what_was_handed_on_and_the_runs_pull_requests() {
    let f = fixture();
    team_on(&f);
    task(&f, "t1", "r_a", "completed", 6 * MIN);
    task(&f, "t2", "r_a", "completed", 5 * MIN);
    claims(&f, "r_a", &["review"]);
    {
        let db = &f.core.lock().db;
        db.execute(
            "UPDATE crew_tasks SET task = 'Review Acme/App#42' WHERE id = 't1'",
            [],
        )
        .unwrap();
        // `#7` is a pull request of the run's mate, `#9` only an issue.
        db.execute(
            "UPDATE crew_tasks SET task = 'Fix #7 (closes #9)',
                    context = 'Finding: the lock is dropped early. See acme/app#42.' WHERE id = 't2'",
            [],
        )
        .unwrap();
        db.execute(
            "INSERT INTO mate_prs (mate_id, repo, number, created_at) VALUES ('m', 'acme/app', 7, 1)",
            [],
        )
        .unwrap();
    }
    let inner = f.core.lock();
    let mut job = pick(&inner.db, &inner.data_dir, 1, now_ms()).unwrap();
    assert_eq!(
        job.record.prs,
        [("Acme/App".to_owned(), 42), ("acme/app".to_owned(), 7)]
    );
    job.record.pulls = vec!["acme/app#7: couldn't be read from GitHub".into()];
    let p = prompt(&job.record, &job.rubrics);
    assert!(p.contains("1. [implement] Review Acme/App#42\n"), "{p}");
    assert!(p.contains("Finding: the lock is dropped early."), "{p}");
    assert!(p.contains("acme/app#7: couldn't be read"), "{p}");
    assert!(p.contains("the score is null"), "{p}");
}

#[cfg(unix)]
#[test]
fn a_pull_request_is_read_with_its_checks_reviews_and_diff() {
    use crate::core::crew_run_scores::pulls;
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir().unwrap();
    let gh = dir.path().join("gh");
    std::fs::write(
        &gh,
        r#"#!/bin/sh
case "$1/$2/$3/$5" in
  pr/view/42/acme/app)
    echo '{"title":"Add the share sheet","body":"Why: people ask.","state":"OPEN",
      "files":[{"path":"a.rs","additions":3,"deletions":1}],
      "statusCheckRollup":[{"__typename":"CheckRun","name":"Linux","conclusion":"SUCCESS"},
        {"__typename":"StatusContext","context":"site","state":"PENDING"},
        {"__typename":"CheckRun","name":"Mac","conclusion":"","status":"IN_PROGRESS"}],
      "reviews":[{"state":"COMMENTED","body":"The lock is dropped early."},{"state":"APPROVED","body":""}]}'
    echo 'A new release of gh is available' >&2 ;;
  pr/diff/42/acme/app) printf 'diff --git a/a.rs b/a.rs\n+fn share() {}\n' ;;
  *) exit 1 ;;
esac
"#,
    )
    .unwrap();
    std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).unwrap();
    let got = pulls(
        Some(&gh),
        &[("acme/app".to_owned(), 42), ("acme/app".to_owned(), 9)],
    );
    for part in [
        "acme/app#42 (OPEN): Add the share sheet",
        "Why: people ask.",
        "Checks: Linux SUCCESS, site PENDING, Mac RUNNING",
        "Review (COMMENTED): The lock is dropped early.",
        "- a.rs +3 -1",
        "+fn share() {}",
    ] {
        assert!(got[0].contains(part), "{part}: {}", got[0]);
    }
    assert_eq!(got[1], "acme/app#9: couldn't be read from GitHub");
    assert!(pulls(None, &[("acme/app".to_owned(), 42)])[0].contains("couldn't be read"));
}

#[test]
fn a_long_first_file_does_not_hide_the_ones_after_it() {
    let file = |name: &str, lines: usize| {
        format!(
            "diff --git a/{name} b/{name}\n{}",
            "+é line\n".repeat(lines)
        )
    };
    let cut = cut_diff(&format!("{}{}", file("big.rs", 9_000), file("test.rs", 2)));
    assert!(cut.contains("the rest of this file's diff is not shown"));
    assert!(cut.ends_with("diff --git a/test.rs b/test.rs\n+é line\n+é line\n"));
    let many: String = (0..60).map(|i| file(&format!("f{i}.rs"), 900)).collect();
    let cut = cut_diff(&many);
    assert!(cut.contains("more files not shown]"));
    assert!(cut.chars().count() < 25_000);
    assert_eq!(cut_diff(""), "");
}
