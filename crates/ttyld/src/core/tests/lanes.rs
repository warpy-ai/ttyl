//! A mate's extra workers, one per running session (core/lanes.rs, #583).

use super::*;
use crate::core::{crew_claims::bind_session, crew_queue::claim};
use crate::engine::{Engine, LaunchSpec};

/// Records each worker by the key it is started and stopped under.
#[derive(Default)]
struct Keyed {
    up: std::sync::Mutex<Vec<String>>,
    specs: std::sync::Mutex<Vec<LaunchSpec>>,
}

impl Engine for Keyed {
    fn start(&self, spec: &LaunchSpec) -> anyhow::Result<()> {
        self.up.lock().unwrap().push(spec.key());
        self.specs.lock().unwrap().push(spec.clone());
        Ok(())
    }
    fn stop(&self, key: &str) {
        self.up.lock().unwrap().retain(|k| k != key);
    }
    fn alive(&self, key: &str) -> Option<bool> {
        Some(self.up.lock().unwrap().iter().any(|k| k == key))
    }
}

fn setup() -> (Arc<Core>, Arc<Keyed>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let engine = Arc::new(Keyed::default());
    let core = Core::new(
        Config {
            data_dir: dir.path().join("data"),
            profiles_dir: dir.path().join("profiles"),
            memory_dir: dir.path().join("memory"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        engine.clone(),
        crate::db::open_memory().unwrap(),
    )
    .unwrap();
    core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
    core.set_secrets(Arc::new(crate::secrets::MemoryStore::default()));
    (core, engine, dir)
}

/// A second active session of the mate's, which isn't its current one.
fn extra_session(core: &Core, id: &str) -> String {
    let inner = core.lock();
    let rec = inner.live.get(id).unwrap().rec.clone();
    sessions::start(&inner.db, &rec, 1, now_ms(), sessions::Start::Current).unwrap()
}

fn set_state(core: &Core, session: &str, state: &str) {
    core.lock()
        .db
        .execute(
            "UPDATE sessions SET state = ?2 WHERE id = ?1",
            [session, state],
        )
        .unwrap();
}

#[tokio::test]
async fn a_mate_runs_one_worker_per_running_session() {
    let (core, engine, _dir) = setup();
    let a = new(&core);
    core.wait_started(&a.id, std::time::Duration::from_secs(10));
    let (s1, s2) = (extra_session(&core, &a.id), extra_session(&core, &a.id));

    core.start_lane(&a.id, &s1).unwrap();
    core.start_lane(&a.id, &s2).unwrap();
    // Starting a running lane again starts nothing.
    core.start_lane(&a.id, &s1).unwrap();

    let up = engine.up.lock().unwrap().clone();
    assert!(up.contains(&a.id), "the mate's own worker: {up:?}");
    assert!(up.contains(&format!("{}#{s1}", a.id)));
    assert!(up.contains(&format!("{}#{s2}", a.id)));
    assert_eq!(up.len(), 3);
    let mut want = vec![s1.clone(), s2.clone()];
    want.sort();
    assert_eq!(core.lanes_of(&a.id), want);

    // Each lane has its own SDK folder, so its own conversation, and says
    // which session it is.
    let specs = engine.specs.lock().unwrap().clone();
    let lane = specs
        .iter()
        .find(|s| s.lane.as_deref() == Some(&s1))
        .unwrap();
    assert!(
        lane.sdk_home.ends_with(format!("lanes/{s1}/sdk")),
        "{:?}",
        lane.sdk_home
    );
    let own = specs.iter().find(|s| s.lane.is_none()).unwrap();
    assert_ne!(lane.sdk_home, own.sdk_home);
}

#[tokio::test]
async fn a_parked_session_holds_no_worker() {
    let (core, engine, _dir) = setup();
    let a = new(&core);
    core.wait_started(&a.id, std::time::Duration::from_secs(10));
    let s = extra_session(&core, &a.id);
    core.start_lane(&a.id, &s).unwrap();

    // The session parks: the next tick takes its worker away, and the
    // mate's own worker stays.
    set_state(&core, &s, "waiting");
    core.tick();
    assert!(core.lanes_of(&a.id).is_empty());
    assert_eq!(*engine.up.lock().unwrap(), vec![a.id.clone()]);

    // A parked session can't take one.
    let err = core.start_lane(&a.id, &s).unwrap_err();
    assert!(matches!(err, CoreError::Conflict(_)), "{err}");
}

#[tokio::test]
async fn only_another_sessions_of_the_same_mate_gets_a_lane() {
    let (core, engine, _dir) = setup();
    let a = new(&core);
    let b = new(&core);
    core.wait_started(&a.id, std::time::Duration::from_secs(10));
    let own = core.get(&a.id).unwrap().session.unwrap();
    // The current session is served by the mate's own worker.
    assert!(matches!(
        core.start_lane(&a.id, &own),
        Err(CoreError::Conflict(_))
    ));
    // Another mate's session, and one that doesn't exist.
    let other = extra_session(&core, &b.id);
    assert!(matches!(
        core.start_lane(&a.id, &other),
        Err(CoreError::NotFound(_))
    ));
    assert!(matches!(
        core.start_lane(&a.id, "se_nope"),
        Err(CoreError::NotFound(_))
    ));
    assert!(!engine.up.lock().unwrap().iter().any(|k| k.contains('#')));
}

#[tokio::test]
async fn a_mate_cant_run_past_its_lane_cap() {
    use crate::core::lanes::MAX_LANES_PER_MATE;
    let (core, engine, _dir) = setup();
    let a = new(&core);
    core.wait_started(&a.id, std::time::Duration::from_secs(10));
    let sessions: Vec<String> = (0..=MAX_LANES_PER_MATE)
        .map(|_| extra_session(&core, &a.id))
        .collect();
    for s in &sessions[..MAX_LANES_PER_MATE] {
        core.start_lane(&a.id, s).unwrap();
    }
    let err = core
        .start_lane(&a.id, &sessions[MAX_LANES_PER_MATE])
        .unwrap_err();
    assert!(matches!(err, CoreError::Conflict(_)), "{err}");
    assert_eq!(core.lanes_of(&a.id).len(), MAX_LANES_PER_MATE);
    // Restarting one already running is left alone by the cap.
    core.start_lane(&a.id, &sessions[0]).unwrap();
    assert_eq!(engine.up.lock().unwrap().len(), MAX_LANES_PER_MATE + 1);
}

#[tokio::test]
async fn a_lane_settles_another_idle_mate_to_fit_the_running_cap() {
    let (core, engine, _dir) = setup();
    let a = new(&core);
    let b = new(&core);
    let c = new(&core);
    for m in [&a, &b, &c] {
        core.wait_started(&m.id, std::time::Duration::from_secs(10));
    }
    // Normal pressure, but no memory to grow past the floor (3): a fixed
    // cap, not one that tracks whatever running count is handed to it
    // (as a tiny machine under critical pressure would, masking a bug in
    // the count itself).
    core.simulate_memory(crate::host::Memory {
        free: Some(0),
        total: Some(8 << 30),
        pressure: Some(crate::host::Pressure::Normal),
    });
    let s = extra_session(&core, &a.id);

    core.start_lane(&a.id, &s).unwrap();

    // A, B and C were already at the floor; A itself must still count
    // toward it (just not be a settle candidate), or the lane overshoots
    // it by one instead of settling B or C first.
    let settled = [&b, &c]
        .iter()
        .filter(|m| core.get(&m.id).unwrap().asleep)
        .count();
    assert_eq!(settled, 1, "exactly one of the other two should settle");
    assert!(!core.get(&a.id).unwrap().asleep);
    assert!(engine.up.lock().unwrap().contains(&a.id));
    assert!(engine.up.lock().unwrap().contains(&format!("{}#{s}", a.id)));
}

#[tokio::test]
async fn restarting_an_already_alive_lane_settles_nothing() {
    let (core, _engine, _dir) = setup();
    let a = new(&core);
    let b = new(&core);
    core.wait_started(&a.id, std::time::Duration::from_secs(10));
    core.wait_started(&b.id, std::time::Duration::from_secs(10));
    let s = extra_session(&core, &a.id);
    core.start_lane(&a.id, &s).unwrap();

    // Now at a tight cap: a second call for the same, already-alive lane
    // must return early (it already runs), before counting itself and
    // settling the otherwise-idle B for nothing.
    core.simulate_memory(crate::host::Memory {
        free: Some(0),
        total: Some(1 << 30),
        pressure: Some(crate::host::Pressure::Critical),
    });
    core.start_lane(&a.id, &s).unwrap();
    assert!(!core.get(&b.id).unwrap().asleep);
}

#[tokio::test]
async fn a_lane_says_hello_with_its_session_and_the_mates_secret() {
    let (core, _engine, _dir) = setup();
    let a = new(&core);
    core.wait_started(&a.id, std::time::Duration::from_secs(10));
    let s = extra_session(&core, &a.id);
    let (tx, mut rx) = mpsc::unbounded_channel();

    // Nothing to connect to until the lane has started.
    assert!(core
        .channel_lane_hello(&a.id, &s, &secret(&core, &a.id), tx.clone())
        .is_none());
    core.start_lane(&a.id, &s).unwrap();
    assert!(core
        .channel_lane_hello(&a.id, &s, "nope", tx.clone())
        .is_none());
    let conn = core
        .channel_lane_hello(&a.id, &s, &secret(&core, &a.id), tx)
        .unwrap();
    assert!(matches!(rx.try_recv(), Ok(DaemonFrame::Welcome { .. })));
    assert!(core.lane_connected(&a.id, &s));
    // The mate's own channel is untouched.
    assert!(core.lock().live.get(&a.id).unwrap().channel.is_none());

    core.channel_lane_closed(&a.id, &s, conn + 100);
    assert!(
        core.lane_connected(&a.id, &s),
        "a stale close changes nothing"
    );
    core.channel_lane_closed(&a.id, &s, conn);
    assert!(!core.lane_connected(&a.id, &s));
}

/// Each lane's worktree, from the spec its worker started with.
fn lane_worktree(engine: &Keyed, session: &str) -> std::path::PathBuf {
    engine
        .specs
        .lock()
        .unwrap()
        .iter()
        .find(|s| s.lane.as_deref() == Some(session))
        .unwrap()
        .cwd
        .clone()
}

#[tokio::test]
async fn two_running_lanes_hold_separate_worktree_slots() {
    let (core, engine, _dir) = setup();
    let a = new(&core);
    core.wait_started(&a.id, std::time::Duration::from_secs(10));
    let (s1, s2) = (extra_session(&core, &a.id), extra_session(&core, &a.id));

    core.start_lane(&a.id, &s1).unwrap();
    core.start_lane(&a.id, &s2).unwrap();

    let (w1, w2) = (lane_worktree(&engine, &s1), lane_worktree(&engine, &s2));
    assert_ne!(w1, w2, "each lane leases its own slot");
    let own = engine
        .specs
        .lock()
        .unwrap()
        .iter()
        .find(|s| s.lane.is_none())
        .unwrap()
        .cwd
        .clone();
    assert_ne!(w1, own, "a lane never shares the mate's own worktree");
    assert_ne!(w2, own);
}

#[tokio::test]
async fn live_claim_and_its_leased_git_worktree_slot_stay_in_the_claim_workspace() {
    let (core, engine, dir) = setup();
    let repo = dir.path().join("repo");
    std::fs::create_dir(&repo).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    git(&repo, &["commit", "-q", "--allow-empty", "-m", "seed"]);
    core.put_workspace(
        1,
        ttyl_api::api::PutWorkspace {
            dirs: Some(vec![repo.display().to_string()]),
            worktrees: Some(true),
            crew: Some(true),
            ..Default::default()
        },
    )
    .unwrap();
    core.put_workspace(
        2,
        PutWorkspace {
            crew: Some(true),
            ..Default::default()
        },
    )
    .unwrap();
    let mate = core
        .create(CreateMate {
            workspace: Some(2),
            ..Default::default()
        })
        .unwrap();
    core.wait_started(&mate.id, std::time::Duration::from_secs(10));
    core.patch(
        &mate.id,
        PatchMate {
            global: Some(true),
            ..Default::default()
        },
    )
    .unwrap();
    core.invite(1, &mate.id).unwrap();
    let home_before = core.crew_events(2, None, Some(0), 100).unwrap();
    let delivery = factory::Handing {
        source_claim_id: None,
        from: "router".into(),
        from_label: "Router".into(),
        workspace: 1,
        run: "r_slot".into(),
        task: "Lease a worktree".into(),
        context: None,
        at: now_ms(),
    };
    let session = {
        let mut inner = core.lock();
        claim(&inner, &mate.id, &delivery, "implement", "default", None);
        let message = core
            .receive_handoff(&mut inner, &delivery, &mate.id, None, Some("implement"))
            .unwrap();
        bind_session(&inner.db, &mate.id, &delivery.run);
        message.session.unwrap()
    };
    set_state(&core, &session, "active");
    let before = core.crew_events(1, None, Some(0), 100).unwrap();
    let claim = before.events.iter().find(|e| e.kind == "claim").unwrap();
    assert_eq!(claim.detail, "took stage implement, epoch 1");

    let other = extra_session(&core, &mate.id);
    core.start_lane(&mate.id, &other).unwrap();
    core.start_lane(&mate.id, &session).unwrap();
    core.start_lane(&mate.id, &session).unwrap(); // Starting an active lane is idempotent.
    let spec = engine
        .specs
        .lock()
        .unwrap()
        .iter()
        .find(|s| s.lane.as_deref() == Some(&session))
        .unwrap()
        .clone();
    assert!(spec.workspace.ends_with(Path::new("lanes").join("1")));
    let checkout = factory::worktree_path(&spec.workspace, &spec.repos, &repo);
    assert_eq!(spec.cwd, checkout);
    assert!(checkout.join(".git").is_file(), "{checkout:?}");

    let page = core.crew_events(1, None, Some(before.cursor), 100).unwrap();
    let slots: Vec<_> = page
        .events
        .iter()
        .filter(|e| e.kind == "claim_slot")
        .collect();
    assert_eq!(slots.len(), 1);
    assert_eq!(slots[0].mate_id, claim.mate_id);
    assert_eq!(slots[0].run, claim.run);
    assert_eq!(slots[0].detail, "epoch 1, slot B");

    let home = core
        .crew_events(2, None, Some(home_before.cursor), 100)
        .unwrap();
    assert!(!home.events.iter().any(|e| {
        e.run.as_deref() == Some(delivery.run.as_str())
            && matches!(e.kind.as_str(), "claim" | "claim_slot")
    }));
}

#[tokio::test]
async fn a_parked_lanes_outcome_is_recorded_from_its_own_transcript() {
    let (core, _engine, _dir) = setup();
    let a = new(&core);
    core.wait_started(&a.id, std::time::Duration::from_secs(10));
    let s = extra_session(&core, &a.id);
    core.start_lane(&a.id, &s).unwrap();

    // Lanes have no message routing yet (#585): this stands in for a
    // reply on the lane's own worker, in its own session.
    core.lock()
        .db
        .execute(
            "INSERT INTO messages (id, seq, mate_id, role, kind, text, created_at, session_id)
             VALUES ('m_lane_1', 1, ?1, 'mate', 'chat', 'Fixed the flaky lane test.', ?2, ?3)",
            params![a.id, now_ms(), s],
        )
        .unwrap();

    // The session parks on its own: the next tick records its outcome
    // (gap 7, #586) before taking its worker away.
    set_state(&core, &s, "waiting");
    core.tick();

    assert!(core.lanes_of(&a.id).is_empty());
    let saved = core
        .mate_sessions(&a.id)
        .unwrap()
        .into_iter()
        .find(|v| v.id == s)
        .unwrap();
    assert_eq!(saved.outcome.as_deref(), Some("Fixed the flaky lane test."));
}

#[tokio::test]
async fn a_lane_taken_over_as_the_mates_own_session_keeps_its_wrap_up_for_later() {
    let (core, _engine, _dir) = setup();
    let a = new(&core);
    core.wait_started(&a.id, std::time::Duration::from_secs(10));
    let s = extra_session(&core, &a.id);
    core.start_lane(&a.id, &s).unwrap();
    core.lock()
        .db
        .execute(
            "INSERT INTO messages (id, seq, mate_id, role, kind, text, created_at, session_id)
             VALUES ('m_lane_2', 1, ?1, 'mate', 'chat', 'Still working on it.', ?2, ?3)",
            params![a.id, now_ms(), s],
        )
        .unwrap();

    // The session becomes the mate's own current one: it keeps running,
    // so it must not get an outcome yet.
    core.lock()
        .db
        .execute(
            "UPDATE mates SET session_id = ?2 WHERE id = ?1",
            params![a.id, s],
        )
        .unwrap();
    core.tick();

    assert!(core.lanes_of(&a.id).is_empty(), "its lane still parks");
    let saved = core
        .mate_sessions(&a.id)
        .unwrap()
        .into_iter()
        .find(|v| v.id == s)
        .unwrap();
    assert_eq!(saved.outcome, None, "still going, not wrapped up yet");
}

#[tokio::test]
async fn idle_sleep_wraps_up_a_running_lane() {
    let (core, _engine, _dir) = setup();
    let a = new(&core);
    core.wait_started(&a.id, std::time::Duration::from_secs(10));
    let s = extra_session(&core, &a.id);
    core.start_lane(&a.id, &s).unwrap();
    core.lock()
        .db
        .execute(
            "INSERT INTO messages (id, seq, mate_id, role, kind, text, created_at, session_id)
             VALUES ('m_lane_sleep', 1, ?1, 'mate', 'chat', 'Lane done.', ?2, ?3)",
            params![a.id, now_ms(), s],
        )
        .unwrap();

    // Idle sleep parks lanes directly instead of leaving them for
    // `reap_lanes`: it must still record the lane's outcome first.
    core.sleep_now(&a.id);
    core.tick();

    assert!(core.lanes_of(&a.id).is_empty());
    let saved = core
        .mate_sessions(&a.id)
        .unwrap()
        .into_iter()
        .find(|v| v.id == s)
        .unwrap();
    assert_eq!(saved.outcome.as_deref(), Some("Lane done."));
}

#[tokio::test]
async fn closing_a_mate_wraps_up_a_running_lane() {
    let (core, _engine, _dir) = setup();
    let a = new(&core);
    core.wait_started(&a.id, std::time::Duration::from_secs(10));
    let s = extra_session(&core, &a.id);
    core.start_lane(&a.id, &s).unwrap();
    core.lock()
        .db
        .execute(
            "INSERT INTO messages (id, seq, mate_id, role, kind, text, created_at, session_id)
             VALUES ('m_lane_close', 1, ?1, 'mate', 'chat', 'Wrapped before archive.', ?2, ?3)",
            params![a.id, now_ms(), s],
        )
        .unwrap();

    // With no channel connected, `archive` goes straight to `finish_close`
    // without waiting for a wrap-up turn or a tick.
    core.archive(&a.id).unwrap();

    assert!(core.lanes_of(&a.id).is_empty());
    let outcome: Option<String> = core
        .lock()
        .db
        .query_row("SELECT outcome FROM sessions WHERE id = ?1", [&s], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(outcome.as_deref(), Some("Wrapped before archive."));
}

#[tokio::test]
async fn restarting_a_mate_parks_lanes_without_wrapping_them_up() {
    let (core, _engine, _dir) = setup();
    let a = new(&core);
    core.wait_started(&a.id, std::time::Duration::from_secs(10));
    let s = extra_session(&core, &a.id);
    core.start_lane(&a.id, &s).unwrap();
    core.lock()
        .db
        .execute(
            "INSERT INTO messages (id, seq, mate_id, role, kind, text, created_at, session_id)
             VALUES ('m_lane_restart', 1, ?1, 'mate', 'chat', 'Mid-task note.', ?2, ?3)",
            params![a.id, now_ms(), s],
        )
        .unwrap();

    // Restarting a mate stops its lane workers without ending their
    // sessions, so their outcomes stay unset until they actually finish.
    core.mark_dead(&a.id, "boom".into());
    core.restart(&a.id).unwrap();

    assert!(core.lanes_of(&a.id).is_empty());
    let saved = core
        .mate_sessions(&a.id)
        .unwrap()
        .into_iter()
        .find(|v| v.id == s)
        .unwrap();
    assert_eq!(saved.outcome, None);
}

#[tokio::test]
async fn a_parked_lanes_slot_is_warm_for_the_next_lane() {
    let (core, engine, _dir) = setup();
    let a = new(&core);
    core.wait_started(&a.id, std::time::Duration::from_secs(10));
    let s1 = extra_session(&core, &a.id);
    core.start_lane(&a.id, &s1).unwrap();
    let w1 = lane_worktree(&engine, &s1);

    // Parking frees the slot; it isn't removed from disk.
    set_state(&core, &s1, "waiting");
    core.tick();

    let s2 = extra_session(&core, &a.id);
    core.start_lane(&a.id, &s2).unwrap();
    let w2 = lane_worktree(&engine, &s2);
    assert_eq!(w1, w2, "the next lane reuses the freed, warm slot");
}
