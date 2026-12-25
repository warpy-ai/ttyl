//! The Crew Feed engine (#667): scoring, tiers, folding and delivery.

use super::*;
use crate::core::crew_feed::{
    breakdown, judge, judge_owner, Ctx, Ev, Verdict, DIGEST_SLOTS, OWNER, URGENT_FROM,
};

fn ev(kind: &str, mate: Option<&str>, run: Option<&str>, detail: &str) -> Ev {
    Ev {
        seq: 1,
        at: 0,
        kind: kind.into(),
        mate_id: mate.map(Into::into),
        run: run.map(Into::into),
        detail: detail.into(),
    }
}

fn eng() -> Ctx {
    let mut c = Ctx {
        id: "m-eng".into(),
        name: Some("eng".into()),
        ..Ctx::default()
    };
    c.runs.insert("LIN-42".into());
    c.stages.insert("implement".into());
    c.files.insert("lib/bar.tsx".into());
    c.refs.insert("LIN-42".into());
    c.words.insert("previews".into());
    c
}

fn scored(v: Verdict) -> (f64, String) {
    match v {
        Verdict::Scored(s, r) => (s, r.text),
        other => panic!("not scored: {other:?}"),
    }
}

#[test]
fn a_file_clash_in_another_run_is_urgent() {
    let (s, why) = scored(judge(
        &ev(
            "status",
            Some("m-eng2"),
            Some("LIN-9"),
            "editing Bar.tsx for the paste handler",
        ),
        &eng(),
    ));
    assert!(s >= 0.9, "{s}");
    assert!(why.starts_with("a file clash with your lane"), "{why}");
}

#[test]
fn a_handoff_is_never_urgent_to_a_mate_that_only_shares_its_file() {
    // Work waiting for somebody else: nobody is on the file yet.
    let (s, why) = scored(judge(
        &ev(
            "handoff",
            None,
            Some("LIN-9"),
            "to stage implement, queued: run Bar.tsx through the previews",
        ),
        &eng(),
    ));
    assert!((0.6..URGENT_FROM).contains(&s), "{s}");
    assert_eq!(why, "touches files your lanes edit");
    // On its own run and by name, it got the message itself.
    let (s, _) = scored(judge(
        &ev(
            "handoff",
            Some("m-rev"),
            Some("LIN-42"),
            "to stage implement (eng): LIN-42 Bar.tsx needs a timeout",
        ),
        &eng(),
    ));
    assert!((0.6..URGENT_FROM).contains(&s), "{s}");
}

#[test]
fn a_lane_clash_event_is_urgent_with_its_own_detail() {
    // Targeted at this mate (core/crew_touches.rs, #585): read as its own
    // doing, like `claim_lost`, not matched against its files or run.
    let (s, why) = scored(judge(
        &ev(
            "lane_clash",
            Some("m-eng"),
            None,
            "rev's lane also touches lib/bar.tsx",
        ),
        &eng(),
    ));
    assert!(s >= URGENT_FROM, "{s}");
    assert_eq!(why, "rev's lane also touches lib/bar.tsx");
}

#[test]
fn a_mention_on_your_run_is_urgent_and_elsewhere_is_not() {
    let (s, why) = scored(judge(
        &ev(
            "reply",
            Some("m-rev"),
            Some("LIN-42"),
            "eng, the preview needs a timeout",
        ),
        &eng(),
    ));
    assert!(s >= 0.9, "{s}");
    assert_eq!(why, "mentions you, on your run");
    let (s, why) = scored(judge(
        &ev(
            "reply",
            Some("m-rev"),
            Some("LIN-7"),
            "eng, could you look at this",
        ),
        &eng(),
    ));
    assert!(s < 0.6, "{s}");
    assert_eq!(why, "mentions you");
}

#[test]
fn what_is_not_about_the_mate_is_dropped_by_the_free_filter() {
    assert_eq!(
        judge(
            &ev(
                "status",
                Some("m-pm"),
                Some("LIN-9"),
                "writing the triage note"
            ),
            &eng()
        ),
        Verdict::Filtered
    );
}

#[test]
fn the_mates_own_doing_is_skipped_unless_it_went_wrong() {
    let c = eng();
    assert_eq!(
        judge(&ev("status", Some("m-eng"), Some("LIN-42"), "on it"), &c),
        Verdict::Skip
    );
    // Its own CI states are never news: pr-watch wakes the mate itself.
    for d in [
        "o/r#612 passing",
        "o/r#612 running",
        "o/r#612 failing: build",
    ] {
        assert_eq!(judge(&ev("ci", Some("m-eng"), None, d), &c), Verdict::Skip);
    }
    let (s, why) = scored(judge(
        &ev("claim_lost", Some("m-eng"), Some("LIN-42"), "x"),
        &c,
    ));
    assert!(s >= 0.9, "{s}");
    assert!(why.contains("lost"));
}

#[test]
fn a_ref_in_the_task_and_shared_words_score_between() {
    let (s, why) = scored(judge(
        &ev(
            "handoff",
            Some("m-pm"),
            Some("LIN-9"),
            "LIN-42 needs the schema",
        ),
        &eng(),
    ));
    assert!((0.6..0.9).contains(&s), "{s}");
    assert_eq!(why, "LIN-42 is in your task");
    let (s, why) = scored(judge(
        &ev(
            "status",
            Some("m-pm"),
            Some("LIN-9"),
            "offline mode previews",
        ),
        &eng(),
    ));
    assert!(s < 0.6, "{s}");
    assert_eq!(why, "keyword match on your task");
}

fn team_on(f: &Fixture) {
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO workspaces (n, context, updated_at, team, crew) VALUES (1, '', 0, 1, 1)
             ON CONFLICT(n) DO UPDATE SET team = 1, crew = 1",
            [],
        )
        .unwrap();
}

fn log(f: &Fixture, kind: &str, mate: Option<&str>, run: Option<&str>, detail: &str) {
    let inner = f.core.lock();
    crate::core::crew_events::record(&inner.db, 1, kind, mate, run, detail);
}

/// An `eng` that holds run `LIN-42` (a handoff by name) and a feed that
/// already scored everything before this.
fn eng_on_run(f: &Fixture) -> (MateView, MateView) {
    let pm = named(&f.core, "pm", None);
    let eng = named(&f.core, "eng", None);
    let (pc, _pm_rx) = connect(&f.core, &pm.id);
    let _ = pc;
    (pm, eng)
}

#[tokio::test]
async fn the_feed_sorts_events_into_urgent_digest_and_held() {
    let f = fixture();
    team_on(&f);
    let (pm, eng) = eng_on_run(&f);
    // A first read sets the cursor.
    f.core.crew_feed(1, &eng.id, None, 0).unwrap();
    log(
        &f,
        "reply",
        Some(&pm.id),
        None,
        "eng, the preview needs a timeout",
    );
    log(&f, "status", Some(&pm.id), None, "writing the triage note");
    let feed = f.core.crew_feed(1, &eng.id, None, 10).unwrap();
    // No run of its own: the mention alone is 0.5, so held as low.
    assert!(feed.urgent.is_empty(), "{feed:?}");
    assert_eq!(feed.held.total, 2);
    let codes: Vec<_> = feed
        .held
        .by_reason
        .iter()
        .map(|c| c.code.as_str())
        .collect();
    assert_eq!(codes, ["filtered", "low"]);
    assert_eq!(feed.held.items.len(), 2);
    assert_eq!(feed.digest.of as usize, DIGEST_SLOTS);
    // Counts only on the stream shape.
    assert!(f
        .core
        .crew_feed(1, &eng.id, None, 0)
        .unwrap()
        .held
        .items
        .is_empty());
}

#[tokio::test]
async fn updates_on_one_pull_request_fold_into_the_newest() {
    let f = fixture();
    team_on(&f);
    let (_pm, eng) = eng_on_run(&f);
    f.core.crew_feed(1, &eng.id, None, 0).unwrap();
    // A pull request the mate names in its task is its own concern.
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                lease_until, claimed_at, renewed_at, from_id, from_label, task, handed_at)
             VALUES ('c1', 1, 'LIN-42', 'implement', 'eng', ?1, 'claimed', 1, 0, 0, 0, 'x', 'x',
                     'rework #614 for the previews', 0)",
            [&eng.id],
        )
        .unwrap();
    for i in 0..4 {
        log(
            &f,
            "ci",
            Some("other"),
            Some("LIN-42"),
            &format!("o/r#614 run {i} pending"),
        );
    }
    let feed = f.core.crew_feed(1, &eng.id, None, 10).unwrap();
    let folded = feed
        .held
        .by_reason
        .iter()
        .find(|c| c.code == "folded")
        .expect("folded");
    assert_eq!(folded.count, 3);
    assert_eq!(folded.label, "folded: 4 CI updates on #614 became 1 line");
    // The newest keeps its line, in the digest or as low.
    let kept = feed
        .digest
        .items
        .iter()
        .chain(
            feed.held
                .items
                .iter()
                .filter(|i| i.held.as_deref() == Some("low")),
        )
        .find(|i| i.folded == 3)
        .expect("kept item");
    assert!(kept.detail.contains("run 3"));
}

#[tokio::test]
async fn the_digest_keeps_five_slots_and_the_rest_waits() {
    let f = fixture();
    team_on(&f);
    let (_pm, eng) = eng_on_run(&f);
    f.core.crew_feed(1, &eng.id, None, 0).unwrap();
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                lease_until, claimed_at, renewed_at, from_id, from_label, task, handed_at)
             VALUES ('c1', 1, 'LIN-42', 'implement', 'eng', ?1, 'claimed', 1, 0, 0, 0, 'x', 'x',
                     'LIN-42 previews', 0)",
            [&eng.id],
        )
        .unwrap();
    for i in 0..8 {
        log(
            &f,
            "handoff",
            Some("other"),
            Some("LIN-9"),
            &format!("LIN-42 piece {i}"),
        );
    }
    let feed = f.core.crew_feed(1, &eng.id, None, 10).unwrap();
    assert_eq!(feed.digest.used as usize, DIGEST_SLOTS);
    assert_eq!(feed.digest.items.len(), DIGEST_SLOTS);
    let slots = feed
        .held
        .by_reason
        .iter()
        .find(|c| c.code == "slots")
        .unwrap();
    assert_eq!(slots.count, 3);
}

#[tokio::test]
async fn an_urgent_reaches_the_mate_once_and_the_digest_rides_its_next_turn() {
    let f = fixture();
    team_on(&f);
    let (pm, eng) = eng_on_run(&f);
    let (_ec, mut rx) = connect(&f.core, &eng.id);
    f.core.crew_feed(1, &eng.id, None, 0).unwrap();
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                lease_until, claimed_at, renewed_at, from_id, from_label, task, handed_at)
             VALUES ('c1', 1, 'LIN-42', 'implement', 'eng', ?1, 'claimed', 1, 0, 0, 0, 'x', 'x',
                     'LIN-42 previews', 0)",
            [&eng.id],
        )
        .unwrap();
    log(
        &f,
        "handoff",
        Some(&pm.id),
        Some("LIN-9"),
        "LIN-42 needs the schema",
    );
    log(
        &f,
        "reply",
        Some(&pm.id),
        Some("LIN-42"),
        "eng, the preview needs a timeout",
    );
    f.core.feed_tick();
    f.core.feed_tick();
    let mut urgent = 0;
    let mut digest_seen = false;
    while let Ok(frame) = rx.try_recv() {
        if let DaemonFrame::Event { content, .. } = frame {
            if content.contains("Crew feed, urgent") {
                urgent += 1;
                assert!(content.contains("mentions you, on your run"), "{content}");
            }
            if content.contains("Crew feed, urgent") {
                digest_seen |= content.contains("Crew feed digest");
            }
        }
    }
    assert_eq!(urgent, 1, "an urgent goes once");
    // It is the mate's next turn, so the digest rides with it, after the text.
    assert!(digest_seen);
    let feed = f.core.crew_feed(1, &eng.id, None, 0).unwrap();
    assert_eq!(feed.urgent.len(), 1);
    assert!(feed.urgent.iter().all(|i| i.delivered));
    assert_eq!(feed.digest.used, 0, "the digest went out once");
    // The feed shows what reached the mate, how far it read and why the top item scored (H7, B4).
    let sent = feed.sent.as_ref().expect("what reached the mate");
    assert!(sent.text.starts_with("Crew feed, urgent."), "{}", sent.text);
    assert!(
        sent.text.contains("the preview needs a timeout"),
        "{}",
        sent.text
    );
    assert!(feed.read_to > 0);
    let factors: Vec<_> = feed.why_top.iter().map(|x| x.factor.as_str()).collect();
    assert_eq!(factors, ["mention", "run"], "{:?}", feed.why_top);

    // A new digest item waits for the next message, which carries it after its text.
    log(
        &f,
        "handoff",
        Some(&pm.id),
        Some("LIN-9"),
        "LIN-42 needs the copy",
    );
    assert_eq!(
        f.core.crew_feed(1, &eng.id, None, 0).unwrap().digest.used,
        1
    );
    f.core.send(to(&[&eng.id], "how is it going?")).unwrap();
    let mut got = None;
    while let Ok(frame) = rx.try_recv() {
        if let DaemonFrame::Event { content, .. } = frame {
            got = Some(content);
        }
    }
    let got = got.expect("a message");
    assert!(got.starts_with("how is it going?"), "{got}");
    assert!(got.contains("Crew feed digest (1 of 5 slots"), "{got}");
    assert!(got.contains("LIN-42 needs the copy"), "{got}");
    assert!(
        got.contains("never start a task you only read about here"),
        "{got}"
    );
    let feed = f.core.crew_feed(1, &eng.id, None, 0).unwrap();
    assert_eq!(feed.digest.used, 0);
    // The digest that rode the turn is now the last thing sent.
    let sent = feed.sent.expect("the digest");
    assert!(
        sent.text.starts_with("Crew feed digest (1 of 5 slots"),
        "{}",
        sent.text
    );
}

/// What a mate reads names who did it, for every mate kind (H7, B4): the
/// urgent message, the digest on its next turn and the text kept as sent.
#[tokio::test]
async fn what_a_mate_reads_names_who_did_it() {
    for model in ["opus", "codex", "opencode"] {
        let f = fixture();
        team_on(&f);
        let perf = named(&f.core, "perf", None);
        let eng = f
            .core
            .create(CreateMate {
                name: Some("eng".into()),
                model: Some(model.into()),
                ..Default::default()
            })
            .unwrap();
        let (_pc, _perf_rx) = connect(&f.core, &perf.id);
        let (_ec, mut rx) = connect(&f.core, &eng.id);
        f.core.crew_feed(1, &eng.id, None, 0).unwrap();
        f.core
            .lock()
            .db
            .execute(
                "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                    lease_until, claimed_at, renewed_at, from_id, from_label, task, handed_at)
                 VALUES ('c1', 1, 'LIN-42', 'implement', 'eng', ?1, 'claimed', 1, 0, 0, 0,
                         'x', 'x', 'LIN-42 previews', 0)",
                [&eng.id],
            )
            .unwrap();
        log(
            &f,
            "reply",
            Some(&perf.id),
            Some("LIN-42"),
            "eng, the preview needs a timeout",
        );
        f.core.feed_tick();
        let mut urgent = None;
        while let Ok(frame) = rx.try_recv() {
            if let DaemonFrame::Event { content, .. } = frame {
                if content.contains("Crew feed, urgent") {
                    urgent = Some(content);
                }
            }
        }
        let urgent = urgent.unwrap_or_else(|| panic!("{model}: an urgent"));
        assert!(
            urgent.contains("perf eng, the preview needs a timeout"),
            "{model}: {urgent}"
        );
        let sent = f.core.crew_feed(1, &eng.id, None, 0).unwrap().sent;
        let sent = sent.unwrap_or_else(|| panic!("{model}: kept as sent"));
        assert!(
            sent.text.contains("perf eng, the preview"),
            "{model}: {}",
            sent.text
        );

        log(
            &f,
            "handoff",
            Some(&perf.id),
            Some("LIN-9"),
            "LIN-42 needs the copy",
        );
        f.core.send(to(&[&eng.id], "how is it going?")).unwrap();
        let mut got = None;
        while let Ok(frame) = rx.try_recv() {
            if let DaemonFrame::Event { content, .. } = frame {
                got = Some(content);
            }
        }
        let got = got.unwrap_or_else(|| panic!("{model}: a message"));
        assert!(got.contains("Crew feed digest"), "{model}: {got}");
        assert!(got.contains("perf LIN-42 needs the copy"), "{model}: {got}");
    }
}

#[test]
fn a_breakdown_names_every_signal_strongest_first() {
    let mut ctx = eng();
    ctx.files.insert("app/share.rs".into());
    let all = breakdown(
        &ev(
            "status",
            Some("m-eng2"),
            Some("LIN-9"),
            "editing app/share.rs for LIN-42 in implement, previews too",
        ),
        Some(&ctx),
    );
    let got: Vec<_> = all.iter().map(|x| (x.factor.as_str(), x.weight)).collect();
    assert_eq!(
        got,
        [
            ("file", 0.94),
            ("reference", 0.65),
            ("stage", 0.3),
            ("words", 0.3)
        ],
        "{all:?}"
    );
    // The mate's own doing has its one reason.
    let own = breakdown(
        &ev(
            "claim_lost",
            Some("m-eng"),
            Some("LIN-42"),
            "the worker stopped",
        ),
        Some(&ctx),
    );
    assert_eq!(own.len(), 1);
    assert_eq!(
        (own[0].factor.as_str(), own[0].code.as_str()),
        ("run", "claim_lost")
    );
}

#[test]
fn the_owners_feed_keeps_what_needs_a_person() {
    let (s, why) = scored(judge_owner(&ev(
        "ask",
        Some("m-eng"),
        None,
        "approval_request: rm -rf dist",
    )));
    assert!(s >= URGENT_FROM, "{s}");
    assert_eq!(why, "asks you");
    let (s, _) = scored(judge_owner(&ev(
        "merge",
        Some("m-qa"),
        None,
        "merge_request: warpy-ai/ttyl#611",
    )));
    assert!(s >= URGENT_FROM, "{s}");
    assert!(matches!(
        judge_owner(&ev(
            "claim",
            Some("m-eng"),
            Some("LIN-9"),
            "took stage implement, epoch 1"
        )),
        Verdict::Filtered
    ));
    let owner = breakdown(
        &ev("needs_failed", None, Some("LIN-9"), "a slice failed"),
        None,
    );
    assert_eq!(
        (owner[0].factor.as_str(), owner[0].code.as_str()),
        ("owner", "decide")
    );
}

#[tokio::test]
async fn the_owner_has_a_feed_that_is_never_delivered() {
    let f = fixture();
    team_on(&f);
    let (_pm, eng) = eng_on_run(&f);
    f.core.crew_feed(1, OWNER, None, 0).unwrap();
    log(
        &f,
        "ask",
        Some(&eng.id),
        None,
        "approval_request: push to main",
    );
    log(&f, "status", Some(&eng.id), None, "writing tests");
    let feed = f.core.crew_feed(1, OWNER, None, 0).unwrap();
    assert_eq!(feed.urgent.len(), 1, "{feed:?}");
    assert_eq!(feed.urgent[0].reason_code, "asks_you");
    assert_eq!(feed.held.total, 1);
    assert_eq!(feed.why_top[0].factor, "owner");
    assert!(feed.sent.is_none());
}

#[tokio::test]
async fn the_feed_tool_lists_what_was_held_with_why() {
    let f = fixture();
    team_on(&f);
    let (pm, eng) = eng_on_run(&f);
    f.core.crew_feed(1, &eng.id, None, 0).unwrap();
    log(
        &f,
        "status",
        Some(&pm.id),
        Some("LIN-9"),
        "writing the triage note",
    );
    let text = f.core.feed_text(&eng.id, true).unwrap();
    assert!(text.contains("dropped by the free filter"), "{text}");
    assert!(text.contains("[filtered]"), "{text}");
    assert!(
        text.contains("(why: not your run, stage or files)"),
        "{text}"
    );
    let plain = f.core.feed_text(&eng.id, false).unwrap();
    assert!(!plain.contains("(why:"), "{plain}");
}

#[tokio::test]
async fn a_feed_is_empty_while_crew_is_off() {
    let f = fixture();
    let eng = named(&f.core, "eng", None);
    let feed = f.core.crew_feed(1, &eng.id, None, 10).unwrap();
    assert!(feed.urgent.is_empty() && feed.digest.items.is_empty());
    assert_eq!(feed.held.total, 0);
    assert!(f.core.feed_text(&eng.id, false).is_err());
}

#[tokio::test]
async fn a_stale_urgent_goes_to_the_digest_not_the_urgent_list() {
    let f = fixture();
    team_on(&f);
    let (pm, eng) = eng_on_run(&f);
    f.core.crew_feed(1, &eng.id, None, 0).unwrap();
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO crew_claims (id, workspace, run, stage, role, mate_id, state, epoch,
                lease_until, claimed_at, renewed_at, from_id, from_label, task, handed_at)
             VALUES ('c1', 1, 'LIN-42', 'implement', 'eng', ?1, 'claimed', 1, 0, 0, 0, 'x', 'x',
                     'LIN-42 previews', 0)",
            [&eng.id],
        )
        .unwrap();
    log(
        &f,
        "reply",
        Some(&pm.id),
        Some("LIN-42"),
        "eng, the preview needs a timeout",
    );
    assert_eq!(
        f.core.crew_feed(1, &eng.id, None, 0).unwrap().urgent.len(),
        1
    );
    // The mate was away for 20 minutes.
    f.core
        .lock()
        .db
        .execute("UPDATE crew_feed SET at = at - 1200000", [])
        .unwrap();
    let feed = f.core.crew_feed(1, &eng.id, None, 0).unwrap();
    assert!(feed.urgent.is_empty(), "{feed:?}");
    assert_eq!(feed.digest.used, 1);
}

#[test]
fn only_a_red_ci_event_gets_the_red_bonus() {
    let run =
        |kind: &str, d: &str| scored(judge(&ev(kind, Some("m-pm"), Some("LIN-42"), d), &eng())).0;
    let base = run("status", "build is red");
    assert_eq!(
        base,
        run("status", "build is fine"),
        "a non-ci event gets no bonus"
    );
    assert!(run("ci", "o/r#612 red") > run("ci", "o/r#612 fine"));
    assert!(run("ci", "o/r#612 failing") > run("ci", "o/r#612 passing"));
    assert_eq!(
        run("ci", "o/r#612 failing but passing"),
        run("ci", "o/r#612 passing")
    );
}

#[test]
fn a_reason_comes_with_a_code_and_its_arguments() {
    let Verdict::Scored(_, w) = judge(
        &ev(
            "status",
            Some("m-eng2"),
            Some("LIN-9"),
            "editing Bar.tsx for the paste handler",
        ),
        &eng(),
    ) else {
        panic!("not scored")
    };
    assert_eq!(w.code, "file_clash");
    assert_eq!(w.args.len(), 2);
    assert!(w.args[1].to_lowercase().contains("bar.tsx"), "{:?}", w.args);
}

// ---- the fast-model score (#569) ---------------------------------------

#[test]
fn a_model_answer_is_read_through_prose_and_out_of_range_entries() {
    use crate::core::crew_feed_model::parse;
    let raw = "Here you go:\n[{\"i\": 1, \"score\": 0.8, \"why\": \"on your run\"},\
               {\"i\": 1, \"score\": 0.1}, {\"i\": 0, \"score\": 0.5}, {\"i\": 3, \"score\": 0.5},\
               {\"i\": 2, \"score\": 0.2}]\nDone.";
    let got = parse(raw, 2);
    assert_eq!(got.iter().map(|s| s.i).collect::<Vec<_>>(), [1, 2]);
    assert_eq!(got[0].why, "on your run");
    assert!(parse("no json here", 2).is_empty());
    assert!(parse("[{\"i\": \"x\"}]", 2).is_empty());
}

#[tokio::test]
async fn a_model_score_replaces_the_static_one_below_urgent_and_each_row_is_tried_once() {
    use crate::core::crew_feed_model::{apply, pending, prompt, Scored};
    let f = fixture();
    team_on(&f);
    let (pm, eng) = eng_on_run(&f);
    f.core.crew_feed(1, &eng.id, None, 0).unwrap();
    // A mention without a run is 0.5: held as low, so it waits for a model.
    log(
        &f,
        "reply",
        Some(&pm.id),
        None,
        "eng, the preview needs a timeout",
    );
    log(&f, "reply", Some(&pm.id), None, "eng, the docs have a typo");
    f.core.crew_feed(1, &eng.id, None, 0).unwrap();
    let inner = f.core.lock();
    let items = pending(&inner.db, 1, 20).unwrap();
    assert_eq!(items.len(), 2, "{items:?}");
    let text = prompt(&items);
    assert!(
        text.contains("1. mate eng") && text.contains("2. mate eng"),
        "{text}"
    );
    assert!(text.contains("preview needs a timeout"), "{text}");
    // The first is promoted past urgent: it stops just under. The second
    // the model did not answer: it keeps its static score.
    let answers = [Scored {
        i: 1,
        score: 1.0,
        why: "blocks the preview work\nsecond line".into(),
    }];
    assert_eq!(apply(&inner.db, 1, &items, &answers).unwrap(), 1);
    let row = |seq: i64| -> (f64, Option<f64>, String, Option<i64>) {
        inner
            .db
            .query_row(
                "SELECT score, static_score, reason, model_at FROM crew_feed
                 WHERE workspace = 1 AND mate_id = ?1 AND seq = ?2",
                rusqlite::params![eng.id, seq],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap()
    };
    let (s1, st1, why1, at1) = row(items[0].seq);
    assert!(s1 < URGENT_FROM && s1 > 0.8, "{s1}");
    assert_eq!(st1, Some(0.5));
    assert_eq!(why1, "blocks the preview work");
    assert!(at1.is_some());
    let (s2, st2, _, at2) = row(items[1].seq);
    assert_eq!(s2, 0.5);
    assert_eq!(st2, None);
    assert!(at2.is_some(), "tried once");
    assert!(pending(&inner.db, 1, 20).unwrap().is_empty());
}
