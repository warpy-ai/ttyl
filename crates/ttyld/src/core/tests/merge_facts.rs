//! What a merge card says of its pull request (core/merge_facts.rs, #733).

use super::*;
use crate::github::{Github, GithubConfig};
use ttyl_api::api::{CrewScore, MergeView, PrState, PullCheckRun, PullDetail, PullEvent};

/// Receivers kept open while a test runs.
type Conns = (
    mpsc::UnboundedReceiver<DaemonFrame>,
    mpsc::UnboundedReceiver<DaemonFrame>,
);

/// A review mate on a run, asking the owner to merge each of `prs`.
fn asked(f: &Fixture, prs: &[&str]) -> (MateView, Option<String>, Conns) {
    let pm = named(&f.core, "pm", None);
    let review = named(&f.core, "review", None);
    let (pc, prx) = connect(&f.core, &pm.id);
    let (rc, mut rrx) = connect(&f.core, &review.id);
    f.core.send(to(&[&pm.id], "take LIN-42")).unwrap();
    handoff(&f.core, &pm.id, pc, "review", "Review o/r#7").unwrap();
    let run = events(&mut rrx)[0].1.run.clone();
    for pr in prs {
        let ok = request_merge(&f.core, &review.id, rc, pr);
        assert!(matches!(ok, Some(DaemonFrame::Ack { ok: true, .. })));
    }
    (review, run, (prx, rrx))
}

fn pull(checks: Vec<PullCheckRun>, timeline: Vec<PullEvent>) -> PullDetail {
    PullDetail {
        repo: "o/r".into(),
        number: 7,
        url: "https://github.com/o/r/pull/7".into(),
        title: "Faster cold start for ttyld".into(),
        body: String::new(),
        body_html: None,
        state: PrState::Open,
        author: None,
        head: "feat".into(),
        base: "main".into(),
        head_sha: "abc".into(),
        merge_sha: None,
        created_at: None,
        updated_at: None,
        additions: 212,
        deletions: 40,
        changed_files: 6,
        commits: 3,
        mergeable: Some(true),
        mergeable_state: Some("clean".into()),
        checks,
        files: vec![],
        timeline,
        can_act: true,
    }
}

fn check(status: &str, conclusion: Option<&str>) -> PullCheckRun {
    PullCheckRun {
        name: "ci".into(),
        status: status.into(),
        conclusion: conclusion.map(Into::into),
        url: None,
    }
}

fn approved() -> Vec<PullEvent> {
    vec![PullEvent {
        kind: "review".into(),
        author: Some("rev".into()),
        state: Some("approved".into()),
        ..Default::default()
    }]
}

fn shown(rx: &mut broadcast::Receiver<StreamEvent>) -> Vec<MergeView> {
    let mut out = Vec::new();
    while let Ok(ev) = rx.try_recv() {
        if let StreamEvent::Merge { merge } = ev {
            out.push(merge);
        }
    }
    out
}

#[tokio::test]
async fn a_merge_card_fills_in_what_github_says_and_shows_each_change() {
    let f = fixture();
    let (_review, _run, _conns) = asked(&f, &["o/r#7"]);
    let m = f.core.merges().unwrap().remove(0);
    assert_eq!(m.title, None);
    assert_eq!((m.additions, m.deletions, m.files), (None, None, None));
    assert_eq!((m.review_state, m.ci_state), (None, None));
    assert_eq!(m.score, None);

    let mut rx = f.core.event_sender().subscribe();
    let running = pull(vec![check("in_progress", None)], approved());
    f.core.record_merge_facts(&running);
    let cards = shown(&mut rx);
    assert_eq!(cards.len(), 1, "the owner sees the card fill in");
    let m = &cards[0];
    assert_eq!(m.title.as_deref(), Some("Faster cold start for ttyld"));
    assert_eq!(
        (m.additions, m.deletions, m.files),
        (Some(212), Some(40), Some(6))
    );
    assert_eq!(m.review_state.as_deref(), Some("approved"));
    assert_eq!(m.ci_state.as_deref(), Some("pending"));
    assert_eq!(&f.core.merges().unwrap()[0], m);

    // The same answer again shows nothing new; the checks finishing does.
    f.core.record_merge_facts(&running);
    assert!(shown(&mut rx).is_empty());
    let green = pull(vec![check("completed", Some("success"))], approved());
    f.core.record_merge_facts(&green);
    let cards = shown(&mut rx);
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0].ci_state.as_deref(), Some("green"));

    // Another pull request's answer leaves the card alone.
    let mut other = running.clone();
    other.number = 8;
    f.core.record_merge_facts(&other);
    assert!(shown(&mut rx).is_empty());

    // An answered card keeps what it showed.
    f.core.decline_merge(&m.id, None).unwrap();
    shown(&mut rx);
    f.core.record_merge_facts(&running);
    assert!(shown(&mut rx).is_empty());
    let m = f.core.merges().unwrap().remove(0);
    assert_eq!(m.state, MergeState::Declined);
    assert_eq!(m.ci_state.as_deref(), Some("green"));
}

#[tokio::test]
async fn a_merge_card_carries_the_newest_grade_of_its_run_or_pull_request() {
    let f = fixture();
    let (review, run, _conns) = asked(&f, &["o/r#7"]);
    let run = run.expect("the handoff started a run");
    let ws = f.core.get(&review.id).unwrap().workspace;
    let grade = |subject: &str, score: u8, scorer: &str| CrewScore {
        subject: subject.into(),
        scorer: scorer.into(),
        score,
        reason: "why".into(),
        ..Default::default()
    };
    // Another workspace's grade of the run, and a grade of another pull
    // request, aren't this card's.
    f.core.put_crew_score(ws + 1, grade(&run, 5, "")).unwrap();
    f.core.put_crew_score(ws, grade("pr:8", 5, "")).unwrap();
    let m = f.core.merges().unwrap().remove(0);
    assert_eq!((m.score, m.scorer), (None, None));

    f.core.put_crew_score(ws, grade(&run, 4, "")).unwrap();
    let m = f.core.merges().unwrap().remove(0);
    assert_eq!(m.score, Some(0.8));
    assert_eq!(m.scorer.as_deref(), Some("evals"));

    // A newer grade of the pull request itself wins, wherever the card is read.
    std::thread::sleep(Duration::from_millis(5));
    f.core
        .put_crew_score(ws, grade("pr:7", 5, "eng-pr"))
        .unwrap();
    let m = f.core.merges().unwrap().remove(0);
    assert_eq!(m.score, Some(1.0));
    assert_eq!(m.scorer.as_deref(), Some("eng-pr"));
    let runs = f.core.runs(10, false, None).unwrap();
    let card = &runs.iter().find(|r| r.id == run).unwrap().merges[0];
    assert_eq!(
        (card.score, card.scorer.as_deref()),
        (Some(1.0), Some("eng-pr"))
    );
    std::thread::sleep(Duration::from_millis(5));
    f.core.put_crew_score(ws, grade("o/r#7", 3, "")).unwrap();
    assert_eq!(f.core.merges().unwrap()[0].score, Some(0.6));
}

/// A pretend api.github.com with an approved PR and a merged PR.
async fn fake_github() -> String {
    use axum::routing::get;
    use axum::{Json, Router};
    use serde_json::json;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new()
        .route(
            "/repos/o/r/pulls/7",
            get(|| async {
                Json(json!({
                    "number": 7, "title": "Faster cold start for ttyld", "state": "open",
                    "draft": false, "merged": false, "merged_at": null,
                    "html_url": "https://github.com/o/r/pull/7",
                    "head": { "ref": "feat", "sha": "abc" }, "base": { "ref": "main" },
                    "additions": 212, "deletions": 40, "changed_files": 6, "commits": 3
                }))
            }),
        )
        .route(
            "/repos/o/r/pulls/7/reviews",
            get(|| async {
                Json(json!([{
                    "user": { "login": "rev" }, "state": "APPROVED", "body": "",
                    "submitted_at": "2026-12-15T10:00:00Z"
                }]))
            }),
        )
        .route(
            "/repos/o/r/commits/abc/check-runs",
            get(|| async {
                Json(json!({ "check_runs": [
                    { "name": "ci", "status": "completed", "conclusion": "success" }
                ] }))
            }),
        )
        .route(
            "/repos/o/web/pulls/2",
            get(|| async { Json(json!({ "state": "closed", "merged": true })) }),
        );
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    base
}

async fn mock_github(f: &Fixture) -> Arc<Github> {
    let api = fake_github().await;
    let github = Github::new(
        GithubConfig {
            client_id: None,
            app_slug: None,
            web: api.clone(),
            api,
            clone_base: f._dir.path().join("remote").display().to_string(),
            clone_root: f._dir.path().join("repos"),
            checkouts_root: f._dir.path().join("checkouts"),
        },
        Arc::new(crate::secrets::MemoryStore::default()),
        f.core.event_sender(),
    );
    f.core.set_github(github.clone());
    github
}

#[tokio::test]
async fn a_merge_card_shows_at_once_and_fills_in_once_github_answers() {
    let f = fixture();
    mock_github(&f).await;
    let mut rx = f.core.event_sender().subscribe();
    // o/r#9 isn't on GitHub: its card stays as the mate filed it.
    let (_review, _run, _conns) = asked(&f, &["o/r#9", "o/r#7"]);
    let first = shown(&mut rx);
    assert_eq!(first.len(), 2, "both cards show before GitHub answers");
    assert!(first.iter().all(|m| m.title.is_none()));

    let card = |n: u64| {
        f.core
            .merges()
            .unwrap()
            .into_iter()
            .find(|m| m.number == n)
            .unwrap()
    };
    let filled = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let m = card(7);
            if m.title.is_some() {
                return m;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("GitHub's answer fills the card in");
    assert_eq!(filled.title.as_deref(), Some("Faster cold start for ttyld"));
    assert_eq!(
        (filled.additions, filled.deletions, filled.files),
        (Some(212), Some(40), Some(6))
    );
    assert_eq!(filled.review_state.as_deref(), Some("approved"));
    assert_eq!(filled.ci_state.as_deref(), Some("green"));
    assert!(shown(&mut rx)
        .iter()
        .any(|m| m.number == 7 && m.title.is_some()));

    let missing = card(9);
    assert_eq!(missing.state, MergeState::Open);
    assert_eq!((missing.title, missing.ci_state), (None, None));
}

/// A merge the owner approved can end with nobody to record it (#795): the
/// request was dropped after GitHub answered. The poller closes the card from
/// GitHub's word, once, and gives back one that never finished.
#[tokio::test]
async fn a_card_stuck_merging_is_settled_from_github() {
    let f = fixture();
    let (_review, _run, _conns) = asked(&f, &["o/r#7", "o/r#8"]);
    let cards = f.core.merges().unwrap();
    let (stuck, hung) = (cards[0].id.clone(), cards[1].id.clone());
    f.core.begin_merge(&stuck).unwrap();
    f.core.begin_merge(&hung).unwrap();
    assert_eq!(f.core.merges().unwrap()[0].state, MergeState::Merging);

    // GitHub merged it: the card closes with the commit it landed as.
    let mut merged = pull(vec![], vec![]);
    merged.state = PrState::Merged;
    merged.merge_sha = Some("57ab0bb4".into());
    let mut rx = f.core.event_sender().subscribe();
    f.core.reconcile_card(&stuck, &merged, now_ms());
    let m = f.core.merges().unwrap().remove(0);
    assert_eq!(m.state, MergeState::Merged);
    assert_eq!(m.note.as_deref(), Some("57ab0bb4"));
    assert_eq!(shown(&mut rx).len(), 1);
    // Told once: the next poll, or the merge call finishing late, change nothing.
    f.core.reconcile_card(&stuck, &merged, now_ms());
    f.core.finish_merge(&stuck, Ok("57ab0bb4".into())).unwrap();
    assert!(shown(&mut rx).is_empty());

    // Not merged: a merge still fresh is left to finish; one that never did
    // goes back to the owner with a note.
    let mut open = pull(vec![], vec![]);
    open.number = 8;
    f.core.reconcile_card(&hung, &open, now_ms());
    assert_eq!(f.core.merges().unwrap()[1].state, MergeState::Merging);
    f.core.reconcile_card(&hung, &open, now_ms() + 6 * 60_000);
    let m = f.core.merges().unwrap().remove(1);
    assert_eq!(m.state, MergeState::Open);
    assert!(m.note.as_deref().is_some_and(|n| n.contains("Try again")));
}

/// The merge call can fail after the poller already saw GitHub's merge
/// (#795): the card stays merged and nobody is told twice.
#[tokio::test]
async fn a_late_failure_does_not_reopen_a_card_the_poller_settled() {
    let f = fixture();
    let (_review, _run, _conns) = asked(&f, &["o/r#7"]);
    let id = f.core.merges().unwrap()[0].id.clone();
    f.core.begin_merge(&id).unwrap();
    let mut merged = pull(vec![], vec![]);
    merged.state = PrState::Merged;
    merged.merge_sha = Some("57ab0bb4".into());
    f.core.reconcile_card(&id, &merged, now_ms());
    let mut rx = f.core.event_sender().subscribe();
    f.core.finish_merge(&id, Err("timed out".into())).unwrap();
    let m = f.core.merges().unwrap().remove(0);
    assert_eq!(m.state, MergeState::Merged);
    assert_eq!(m.note.as_deref(), Some("57ab0bb4"));
    assert!(shown(&mut rx).is_empty());
}

#[tokio::test]
async fn a_set_card_stuck_merging_is_settled_from_github() {
    let f = fixture();
    let (review, _run, _conns) = asked(&f, &["o/r#7", "o/web#2"]);
    let mut pr = pull(vec![], vec![]);
    f.core.record_watch(&review.id, &pr, None);
    pr.repo = "o/web".into();
    pr.number = 2;
    f.core.record_watch(&review.id, &pr, None);
    let card = || {
        f.core
            .merges()
            .unwrap()
            .into_iter()
            .find(|m| m.repo == "o/r")
            .unwrap()
    };
    let id = card().id;
    let interrupted = || {
        f.core
            .lock()
            .db
            .execute("UPDATE merges SET state = 'merging' WHERE id = ?1", [&id])
            .unwrap();
    };

    interrupted();
    let cards = f.core.unsettled_cards();
    assert_eq!(cards.len(), 1);
    let mut members = cards[0].set.clone();
    assert_eq!(members.len(), 2);
    members[0].state = PrState::Merged;

    // A live request may still make progress on the other PR.
    f.core.lock().active_set_merges.insert(id.clone());
    assert!(f.core.unsettled_cards().is_empty());
    f.core.reconcile_set_card(&id, &members).unwrap();
    assert_eq!(card().state, MergeState::Merging);
    f.core.lock().active_set_merges.remove(&id);

    f.core.reconcile_set_card(&id, &members).unwrap();
    let partial = card();
    assert_eq!(partial.state, MergeState::Open);
    assert_eq!(partial.note.as_deref(), Some("Still open: o/web#2."));
    assert_eq!(partial.set[0].state, PrState::Merged);

    assert!(f.core.unsettled_cards().is_empty());

    // The remaining PR merges externally while the recovered group is open.
    // The normal poll records the merge and settles the parent and sibling.
    mock_github(&f)
        .await
        .sign_in_for_tests("owner", "test-token");
    let mut rx = f.core.event_sender().subscribe();
    f.core.check_prs().await;
    let settled = card();
    assert_eq!(settled.state, MergeState::Merged);
    assert!(settled
        .set
        .iter()
        .all(|member| member.state == PrState::Merged));
    let updates = shown(&mut rx);
    assert_eq!(updates.len(), 2);
    assert!(updates.iter().all(|m| m.state == MergeState::Merged));
    assert!(f.core.unsettled_cards().is_empty());

    members[1].state = PrState::Open;
    f.core.reconcile_set_card(&id, &members).unwrap();
    assert_eq!(card(), settled);
    assert!(shown(&mut rx).is_empty());
}

/// A pull request closed without merging settles its card, and the poller
/// stops asking about it.
#[tokio::test]
async fn a_card_whose_pull_request_was_closed_unmerged_is_declined() {
    let f = fixture();
    let (_review, _run, _conns) = asked(&f, &["o/r#7"]);
    let id = f.core.merges().unwrap()[0].id.clone();
    // The watch no longer follows it: the card waits on GitHub's word.
    f.core
        .lock()
        .db
        .execute("DELETE FROM mate_prs", [])
        .unwrap();
    assert_eq!(f.core.unsettled_cards().len(), 1);
    f.core.reconcile_state(&id, PrState::Closed, None, now_ms());
    let m = f.core.merges().unwrap().remove(0);
    assert_eq!(m.state, MergeState::Declined);
    assert!(m.note.as_deref().is_some_and(|n| n.contains("closed")));
    assert!(f.core.unsettled_cards().is_empty());
}

/// A second request for a pull request that already merged opens no card and
/// ends the mate's claim (#939).
#[tokio::test]
async fn a_merged_pull_request_gets_no_second_card() {
    let f = fixture();
    let (review, _run, _conns) = asked(&f, &["o/r#7"]);
    let id = f.core.merges().unwrap()[0].id.clone();
    f.core.reconcile_state(&id, PrState::Merged, None, now_ms());
    assert_eq!(f.core.merges().unwrap()[0].state, MergeState::Merged);
    let e = {
        let mut inner = f.core.lock();
        f.core
            .on_request_merge(&mut inner, &review.id, "o/r#7", "Ready again.")
            .unwrap_err()
    };
    assert!(e.contains("already merged"), "{e}");
    assert_eq!(f.core.merges().unwrap().len(), 1, "no second card");
    let open: i64 = f
        .core
        .lock()
        .db
        .query_row(
            "SELECT COUNT(*) FROM crew_claims WHERE mate_id = ?1 AND state = 'claimed'",
            [&review.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(open, 0, "its claim ends");
}

#[tokio::test]
async fn an_owner_message_after_a_handoff_starts_a_new_run() {
    // Without a live claim, owner chat starts work: a later handoff must not
    // reuse the previous handoff's run (#918 review).
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let review = named(&f.core, "review", None);
    let (pc, _prx) = connect(&f.core, &pm.id);
    let (ec, mut erx) = connect(&f.core, &eng.id);
    let (_rc, mut rrx) = connect(&f.core, &review.id);
    f.core.send(to(&[&pm.id], "take LIN-42")).unwrap();
    handoff(&f.core, &pm.id, pc, "eng", "Build LIN-42").unwrap();
    let first = events(&mut erx)[0].1.run.clone();
    assert!(first.is_some());
    f.core
        .send(to(&[&eng.id], "separately, fix LIN-99"))
        .unwrap();
    handoff(&f.core, &eng.id, ec, "review", "Review LIN-99").unwrap();
    let second = events(&mut rrx)[0].1.run.clone();
    assert!(second.is_some());
    assert_ne!(first, second);
}

#[tokio::test]
async fn a_feed_digest_after_a_handoff_keeps_the_run_without_a_claim() {
    // A Crew feed digest is a handoff with no run; it must not hide the
    // run of the real handoff before it (#918).
    let f = fixture();
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let review = named(&f.core, "review", None);
    let (pc, _prx) = connect(&f.core, &pm.id);
    let (ec, mut erx) = connect(&f.core, &eng.id);
    let (_rc, mut rrx) = connect(&f.core, &review.id);
    f.core.send(to(&[&pm.id], "take LIN-42")).unwrap();
    handoff(&f.core, &pm.id, pc, "eng", "Build LIN-42").unwrap();
    let first = events(&mut erx)[0].1.run.clone();
    assert!(first.is_some());
    {
        let mut inner = f.core.lock();
        f.core
            .deliver_from(&mut inner, &eng.id, "crew feed", "Crew feed, urgent.")
            .unwrap();
    }
    handoff(&f.core, &eng.id, ec, "review", "Review LIN-42").unwrap();
    let second = events(&mut rrx)[0].1.run.clone();
    assert_eq!(first, second);
}
