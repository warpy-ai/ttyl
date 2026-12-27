//! A mate's second worker (core/second.rs).

use super::crew_queue::{busy, free, queued, review_profile, said, taken_by, team_on};
use super::*;
use crate::core::captain::Give;
use crate::core::captain_crew::{By, Close};
use crate::core::{captain_sense, router_chat, second};

const MB: u64 = 1 << 20;

/// `eng` hands work to stage `review`, which `rev` alone works, and `rev` is
/// busy. Each mate may have `tasks` tasks.
struct Bench {
    f: Fixture,
    eng: String,
    ec: u64,
    rev: String,
    rc: u64,
    _rx: Vec<mpsc::UnboundedReceiver<DaemonFrame>>,
}

fn allow(f: &Fixture, tasks: u32) -> Result<ttyl_api::api::WorkspaceUpdate> {
    f.core.put_workspace(
        1,
        PutWorkspace {
            mate_tasks: Some(tasks),
            ..Default::default()
        },
    )
}

fn bench_in(f: Fixture, tasks: u32) -> Bench {
    team_on(&f);
    review_profile(&f);
    let eng = named(&f.core, "eng", None).id;
    let rev = named(&f.core, "rev", Some("review")).id;
    for id in [&eng, &rev] {
        f.core.wait_started(id, std::time::Duration::from_secs(10));
    }
    let (ec, erx) = connect(&f.core, &eng);
    let (rc, rrx) = connect(&f.core, &rev);
    if tasks > 1 {
        allow(&f, tasks).unwrap();
    }
    busy(&f, &rev);
    Bench {
        f,
        eng,
        ec,
        rev,
        rc,
        _rx: vec![erx, rrx],
    }
}

fn bench(tasks: u32) -> Bench {
    bench_in(fixture(), tasks)
}

impl Bench {
    fn hand(&self, task: &str) {
        said(&self.f, &self.eng, self.ec, "review", task);
        self.f.core.drain_queues();
    }

    /// The mate called `name`, once it is up.
    fn up(&self, name: &str) -> (String, u64, mpsc::UnboundedReceiver<DaemonFrame>) {
        let id = self.id(name).unwrap_or_else(|| panic!("no {name}"));
        self.f
            .core
            .wait_started(&id, std::time::Duration::from_secs(10));
        let (conn, rx) = connect(&self.f.core, &id);
        (id, conn, rx)
    }

    fn id(&self, name: &str) -> Option<String> {
        let all = self.f.core.list();
        let hit = all.iter().find(|m| m.name.as_deref() == Some(name));
        hit.map(|m| m.id.clone())
    }

    fn sql(&self, sql: &str) {
        self.f.core.lock().db.execute_batch(sql).unwrap();
    }

    fn holds(&self, id: &str) -> bool {
        crate::core::crew_waits::holds_any(&self.f.core.lock().db, id)
    }

    fn complete(&self, id: &str, conn: u64) {
        self.f.core.channel_frame(
            id,
            conn,
            ChannelFrame::Complete {
                req: 7,
                epoch: None,
                note: None,
                outcome: None,
            },
        );
    }

    /// `rev-b` is up, did "PR 1" and has nothing left.
    fn done(&self) -> (String, u64, mpsc::UnboundedReceiver<DaemonFrame>) {
        self.hand("PR 1");
        let (b, conn, rx) = self.up("rev-b");
        self.complete(&b, conn);
        free(&self.f, &b, conn);
        assert!(!self.holds(&b));
        (b, conn, rx)
    }
}

#[tokio::test]
async fn a_mate_takes_one_task_unless_the_workspace_says_more() {
    let b = bench(1);
    b.hand("PR 1");
    assert_eq!(queued(&b.f), ["PR 1"]);
    assert_eq!(b.f.core.list().len(), 2);
    assert_eq!(b.f.core.workspaces()[0].mate_tasks, 1);

    for bad in [0, 4] {
        assert!(allow(&b.f, bad).is_err());
    }
    let ws = allow(&b.f, 2).unwrap().workspace;
    assert_eq!(ws.mate_tasks, 2);
    // Saving something else keeps it.
    let named = PutWorkspace {
        name: Some("shop".into()),
        ..Default::default()
    };
    let ws = b.f.core.put_workspace(1, named).unwrap().workspace;
    assert_eq!(ws.mate_tasks, 2);

    // The phone's way in changes that number and nothing else.
    let ws = b.f.core.set_mate_tasks(1, 3).unwrap();
    assert_eq!((ws.mate_tasks, ws.name.as_deref()), (3, Some("shop")));
    assert!(b.f.core.set_mate_tasks(1, 4).is_err());
    assert!(b.f.core.set_mate_tasks(9, 2).is_err());
    assert_eq!(b.f.core.workspaces().len(), 1);
}

#[tokio::test]
async fn a_busy_mates_second_worker_takes_the_next_task_up_to_the_limit() {
    let b = bench(2);
    b.hand("PR 1");
    let (id, conn, mut rx) = b.up("rev-b");
    assert_eq!(taken_by(&b.f, "PR 1").as_ref(), Some(&id));
    assert!(b.holds(&id));
    assert!(events(&mut rx).iter().any(|(c, _)| c.contains("PR 1")));

    let v = b.f.core.get(&id).unwrap();
    let mate = b.f.core.get(&b.rev).unwrap();
    assert!(v.second_worker && !mate.second_worker);
    assert_eq!(v.parent.as_ref(), Some(&b.rev));
    assert_eq!((&v.profile, v.slot), (&mate.profile, mate.slot));
    assert!(v.number >= 10);

    // Two is its most: the third waits, and goes to whichever is done first.
    b.hand("PR 2");
    assert_eq!(queued(&b.f), ["PR 2"]);
    b.complete(&id, conn);
    free(&b.f, &id, conn);
    b.f.core.drain_queues();
    assert_eq!(taken_by(&b.f, "PR 2").as_ref(), Some(&id));
    assert_eq!(b.f.core.list().len(), 3);
}

#[tokio::test]
async fn a_free_mate_comes_before_a_second_worker() {
    let b = bench(2);
    let (id, _conn, _rx) = b.done();
    free(&b.f, &b.rev, b.rc);
    b.hand("PR 2");
    assert_eq!(taken_by(&b.f, "PR 2").as_ref(), Some(&b.rev));
    // And another mate of the role before one starts.
    busy(&b.f, &id);
    let two = named(&b.f.core, "review-2", None).id;
    let (_c, _rx) = connect(&b.f.core, &two);
    b.hand("PR 3");
    assert_eq!(taken_by(&b.f, "PR 3").as_ref(), Some(&two));
}

#[tokio::test]
async fn it_works_its_mates_stage_and_counts_as_that_mate() {
    let b = bench(2);
    b.hand("PR 1");
    let (id, conn, _rx) = b.up("rev-b");
    {
        let inner = b.f.core.lock();
        let has = |id: &str| {
            crate::core::crew_queue::has_role(&inner.db, inner.live.get(id), id, "review")
        };
        assert!(has(&b.rev) && has(&id) && !has(&b.eng));
        // Its row alone, as after it closed, says the same.
        assert!(crate::core::crew_queue::has_role(
            &inner.db, None, &id, "review"
        ));
        assert_eq!(second::mate_of(&inner.db, &id), b.rev);
        assert_eq!(second::mate_of(&inner.db, &b.rev), b.rev);
    }
    // What it hands to its own stage isn't its mate's to take, nor its own.
    free(&b.f, &b.rev, b.rc);
    handoff(&b.f.core, &id, conn, "review", "look again").unwrap();
    let on = taken_by(&b.f, "look again");
    assert!(on.as_ref() != Some(&b.rev) && on.as_ref() != Some(&id));
    // It replies in its own box, not to its mate.
    reply(&b.f.core, &id, conn, "Looks good.");
    let told = b.f.core.messages(&b.rev, None, 20).unwrap();
    assert!(!told.iter().any(|m| m.text.contains("Looks good.")));
    assert!(!told.iter().any(|m| m.text.contains("Your helper")));
}

#[tokio::test]
async fn work_that_lapsed_with_one_waits_for_someone_else() {
    let b = bench(2);
    b.sql("UPDATE workspaces SET mate_tasks = 1");
    b.hand("PR 1");
    b.sql("UPDATE workspaces SET mate_tasks = 2");
    {
        let inner = b.f.core.lock();
        inner
            .db
            .execute("UPDATE crew_queue SET avoid_id = ?1", [&b.rev])
            .unwrap();
    }
    b.f.core.drain_queues();
    assert_eq!(b.f.core.list().len(), 2);
    b.sql("UPDATE crew_queue SET enqueued_at = 0");
    b.f.core.drain_queues();
    assert!(b.id("rev-b").is_some());
}

#[tokio::test]
async fn it_closes_when_quiet_and_not_while_it_holds_something() {
    let b = bench(2);
    let (id, _conn, _rx) = b.done();
    let now = now_ms();
    b.f.core.close_finished_helpers(now);
    assert!(b.f.core.get(&id).is_ok(), "work that comes back finds it");

    let later = now + 11 * 60_000;
    // A task that waits on something still is its own.
    b.sql(
        "UPDATE crew_claims SET state = 'claimed', wait_kind = 'merge'
         WHERE mate_id = (SELECT id FROM mates WHERE second = 1)",
    );
    b.f.core.close_finished_helpers(later);
    assert!(b.f.core.get(&id).is_ok());
    b.sql("UPDATE crew_claims SET state = 'completed', wait_kind = NULL");
    b.f.core.close_finished_helpers(later);
    assert!(b.f.core.get(&id).is_err());
    assert!(b.f.core.get(&b.rev).is_ok());

    // The run that comes back prefers the mate itself.
    let run: String = {
        let inner = b.f.core.lock();
        inner
            .db
            .query_row("SELECT run FROM handoffs WHERE to_id = ?1", [&id], |r| {
                r.get(0)
            })
            .unwrap()
    };
    let two = named(&b.f.core, "review-2", None).id;
    let (_c, _rx) = connect(&b.f.core, &two);
    free(&b.f, &b.rev, b.rc);
    let inner = b.f.core.lock();
    let (_, prefer) = crate::core::crew_queue::classify(&inner, &run, "review");
    assert_eq!(prefer.as_ref(), Some(&id));
    let to = crate::core::crew_queue::pick_free(
        &inner,
        1,
        "review",
        &run,
        &b.eng,
        None,
        prefer.as_deref(),
        now + 60_000,
        now,
        &Default::default(),
    );
    assert_eq!(to.as_ref(), Some(&b.rev));
}

#[tokio::test]
async fn one_that_lost_its_worker_closes_after_its_task_went_back() {
    let b = bench(2);
    b.hand("PR 1");
    let (id, conn, _rx) = b.up("rev-b");
    b.f.core.channel_closed(&id, conn);
    b.f.core.age(&id, 60 * 60_000);
    {
        let mut inner = b.f.core.lock();
        inner.live.get_mut(&id).unwrap().disconnected_since = Some(now_ms() - 60 * 60_000);
        b.f.core.refresh(&mut inner, &id, false);
    }
    assert_eq!(b.f.core.get(&id).unwrap().status, Status::Error);
    let later = now_ms() + 11 * 60_000;
    b.f.core.close_finished_helpers(later);
    assert!(b.f.core.get(&id).is_ok(), "it still holds the task");
    b.sql("UPDATE crew_claims SET state = 'canceled' WHERE state = 'claimed'");
    b.f.core.close_finished_helpers(later);
    assert!(b.f.core.get(&id).is_err());
}

#[tokio::test]
async fn one_that_may_take_no_more_work_closes_once_it_is_done() {
    for off in [
        "UPDATE workspaces SET mate_tasks = NULL",
        "its mate runs on something else",
    ] {
        let b = bench(2);
        b.hand("PR 1");
        let (id, conn, _rx) = b.up("rev-b");
        if off.starts_with("UPDATE") {
            b.sql(off);
        } else {
            b.f.core.lock().live.get_mut(&b.rev).unwrap().rec.model = Some("haiku".into());
        }
        // It finishes what it holds first.
        b.f.core.close_finished_helpers(now_ms());
        assert!(b.f.core.get(&id).is_ok(), "{off}");
        b.complete(&id, conn);
        free(&b.f, &id, conn);
        b.hand("PR 2");
        assert_ne!(taken_by(&b.f, "PR 2").as_ref(), Some(&id), "{off}");
        b.f.core.close_finished_helpers(now_ms());
        assert!(b.f.core.get(&id).is_err(), "{off}");
    }
}

#[tokio::test]
async fn closing_the_mate_closes_it_and_its_task_ends_like_any_mates() {
    let b = bench(2);
    b.hand("PR 1");
    let (id, _conn, _rx) = b.up("rev-b");
    b.f.core.archive(&b.rev).unwrap();
    assert!(b.f.core.get(&id).is_err());
    b.f.core.tick_claims(now_ms());
    b.f.core.tick_claims(now_ms());
    assert!(!b.holds(&id));
    assert!(queued(&b.f).is_empty());
}

#[tokio::test]
async fn with_no_room_on_the_machine_the_task_stays_queued() {
    let b = bench(1);
    b.hand("PR 1");
    allow(&b.f, 2).unwrap();
    for _ in 0..7 {
        let v = new(&b.f.core);
        busy(&b.f, &v.id);
        b.f.core
            .wait_started(&v.id, std::time::Duration::from_secs(10));
    }
    busy(&b.f, &b.eng);
    b.f.core.drain_queues();
    assert_eq!(queued(&b.f), ["PR 1"]);
    assert_eq!(b.f.core.list().len(), 9);
    // Its mate isn't put to sleep for it, nor is one left half started.
    assert!(!b.f.core.get(&b.rev).unwrap().asleep);
}

#[tokio::test]
async fn it_counts_as_a_running_session_and_a_helper_does_not() {
    let b = bench(2);
    b.hand("PR 1");
    let (id, conn, _rx) = b.up("rev-b");
    // Idle, it is the one that makes room.
    b.complete(&id, conn);
    free(&b.f, &id, conn);
    busy(&b.f, &b.eng);
    b.f.core.age(&id, 60_000);
    for _ in 0..6 {
        let v = new(&b.f.core);
        busy(&b.f, &v.id);
        b.f.core
            .wait_started(&v.id, std::time::Duration::from_secs(10));
    }
    assert!(!b.f.core.get(&id).unwrap().asleep, "nine run");
    assert!(!new(&b.f.core).asleep);
    assert!(b.f.core.get(&id).unwrap().asleep);
}

#[tokio::test]
async fn its_mates_budget_and_memory_cap_are_its_own() {
    let b = bench(2);
    b.hand("PR 1");
    let (id, _conn, _rx) = b.up("rev-b");
    let mut inner = b.f.core.lock();
    inner
        .db
        .execute(
            "INSERT INTO budgets (scope, key, budget_usd) VALUES ('mate', ?1, 10.0)",
            [&b.rev],
        )
        .unwrap();
    b.f.core.record_spend(&mut inner, &b.rev, 6.0, now_ms());
    b.f.core.record_spend(&mut inner, &id, 5.0, now_ms());
    let held = |inner: &Inner, id: &str| inner.is_mate_budget_paused(&inner.live[id]);
    assert!(held(&inner, &b.rev) && held(&inner, &id));
    assert!(!held(&inner, &b.eng));
    drop(inner);
    b.f.core.resume_budget(Some(&id), None).unwrap();
    let mut inner = b.f.core.lock();
    assert!(!held(&inner, &b.rev) && !held(&inner, &id));

    inner.footprints.insert(b.rev.clone(), 600 * MB);
    inner.footprints.insert(id.clone(), 500 * MB);
    let bytes = |id: &str| {
        let used = Core::mem_use_of(&inner, &inner.live[id]).unwrap();
        used.footprint_bytes / MB
    };
    assert_eq!((bytes(&b.rev), bytes(&id)), (1100, 500));
}

#[tokio::test]
async fn it_has_its_mates_memory_and_its_sessions_are_in_its_mates_journal() {
    let b = bench(2);
    let (id, _conn, _rx) = b.done();
    let folder = |id: &str| {
        let inner = b.f.core.lock();
        let rec = inner.live[id].rec.clone();
        b.f.core.memory_of(&inner, &rec, 1).unwrap().mate.unwrap()
    };
    let its = folder(&b.rev);
    assert_eq!(folder(&id), its);

    b.f.core.archive(&id).unwrap();
    folder(&b.rev);
    let journal = std::fs::read_to_string(its.join("JOURNAL.md")).unwrap();
    assert!(journal.contains("PR 1"), "{journal}");
    // Recall finds it as the mate's.
    let inner = b.f.core.lock();
    crate::core::recall::sync(&inner.db, &b.f.core.config().memory_dir).unwrap();
    let whose: String = inner
        .db
        .query_row(
            "SELECT mate_id FROM recall_docs WHERE kind = 'journal' AND title LIKE 'PR 1%'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(whose, b.rev);
}

#[tokio::test]
async fn it_is_no_helper_of_its_mate() {
    let b = bench(2);
    b.hand("PR 1");
    let (_id, _conn, _rx) = b.up("rev-b");
    for k in 0..ttyl_api::MAX_HELPERS {
        let name = format!("h{k}");
        helper_frame(&b.f.core, &b.rev, b.rc, start("look", Some(&name))).unwrap();
    }
    let close = ChannelFrame::CloseHelper {
        req: 3,
        helper: "rev-b".into(),
    };
    let no = helper_frame(&b.f.core, &b.rev, b.rc, close).unwrap_err();
    assert!(no.contains("no helper `rev-b`"), "{no}");
}

#[tokio::test]
async fn the_captain_sees_both_tasks_and_gives_a_busy_mate_one_more() {
    let b = bench(2);
    // Work of another stage, which `rev` doesn't work: nothing starts for it.
    b.hand("PR 1");
    let (id, conn, _rx) = b.up("rev-b");
    let line = |b: &Bench| {
        let inner = b.f.core.lock();
        let map = crate::core::crew::CrewMap::default_map();
        let all = captain_sense::digest(&inner, 1, &map, now_ms());
        let hit = all.lines().find(|l| l.contains("rev (profile"));
        hit.unwrap().to_owned()
    };
    let said = line(&b);
    assert!(said.contains("2 of 2 tasks"), "{said}");
    assert!(
        said.contains("rev-b beside it is on `PR 1` (review)"),
        "{said}"
    );

    b.hand("PR 2");
    let task: String = {
        let inner = b.f.core.lock();
        inner
            .db
            .query_row("SELECT task_id FROM crew_queue", [], |r| r.get(0))
            .unwrap()
    };
    let give = Give {
        task,
        mate: "rev".into(),
    };
    let no = b.f.core.give_task(1, &give).unwrap_err();
    assert!(no.contains("isn't free"), "{no}");
    let close = Close {
        mate: "rev".into(),
        why: "quiet".into(),
        asked: true,
    };
    free(&b.f, &b.rev, b.rc);
    let no = b.f.core.close_mate(1, &close, By::Owner(&[])).unwrap_err();
    assert!(no.contains("rev-b"), "{no}");

    // With its second worker done, that one gets it.
    busy(&b.f, &b.rev);
    b.complete(&id, conn);
    free(&b.f, &id, conn);
    let did = b.f.core.give_task(1, &give).unwrap();
    assert!(did.contains("rev-b"), "{did}");
    assert_eq!(taken_by(&b.f, "PR 2").as_ref(), Some(&id));
    assert!(b
        .f
        .core
        .crew_debug(1, 0)
        .unwrap()
        .stages
        .iter()
        .any(|s| { s.stage == "review" && s.mates.iter().any(|m| m.mate_id == id && m.busy) }));
}

#[tokio::test]
async fn the_captain_starts_a_second_worker_to_give_it_a_task() {
    let b = bench(1);
    b.hand("PR 1");
    allow(&b.f, 2).unwrap();
    let task: String = {
        let inner = b.f.core.lock();
        inner
            .db
            .query_row("SELECT task_id FROM crew_queue", [], |r| r.get(0))
            .unwrap()
    };
    let give = Give {
        task,
        mate: "rev".into(),
    };
    let did = b.f.core.give_task(1, &give).unwrap();
    assert!(did.contains("rev-b"), "{did}");
    assert_eq!(taken_by(&b.f, "PR 1"), b.id("rev-b"));
    assert!(queued(&b.f).is_empty());
}

#[test]
fn the_captains_rules_change_only_with_the_setting() {
    let one = "A mate takes one task at a time.";
    assert!(router_chat::system(false, 1).contains(one));
    let two = router_chat::system(true, 2);
    assert!(!two.contains(one) && two.contains("up to 2 tasks at once"));
}

#[tokio::test]
async fn a_restart_of_ttyld_keeps_it_beside_its_mate_with_its_task() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = Config {
        data_dir: dir.path().join("data"),
        profiles_dir: dir.path().join("profiles"),
        memory_dir: dir.path().join("memory"),
        channel_command: vec!["bun".into(), "x.ts".into()],
    };
    std::fs::create_dir_all(&cfg.data_dir).unwrap();
    let path = cfg.data_dir.join("mate.db");
    let open = || {
        let db = crate::db::open(&path).unwrap();
        let core = Core::new(cfg.clone(), Arc::new(ManualEngine), db).unwrap();
        core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
        core
    };
    let (id, rev) = {
        let f = Fixture {
            core: open(),
            _dir: tempfile::tempdir().unwrap(),
        };
        let b = bench_in(f, 2);
        b.hand("PR 1");
        let (id, _conn, _rx) = b.up("rev-b");
        (id, b.rev.clone())
    };
    let core = open();
    let v = core.get(&id).unwrap();
    assert!(v.second_worker && !v.asleep);
    assert_eq!(v.parent.as_ref(), Some(&rev));
    let inner = core.lock();
    assert!(crate::core::crew_waits::holds_any(&inner.db, &id));
    assert_eq!(second::open(&inner, &rev).len(), 1);
}
