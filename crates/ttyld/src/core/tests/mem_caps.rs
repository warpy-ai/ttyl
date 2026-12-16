//! Memory caps per mate and per workspace (#825).

use super::pressure::{busy_mate, idle_mate, states};
use super::*;
use ttyl_api::api::{MemCap, MemState, StartHelper};

const MB: u64 = 1 << 20;

fn cap(f: &Fixture, scope: &str, key: &str, soft: Option<u64>, hard: Option<u64>) {
    f.core
        .put_mem_cap(MemCap {
            scope: scope.into(),
            key: key.into(),
            soft_mb: soft,
            hard_mb: hard,
        })
        .unwrap();
}

fn weigh(f: &Fixture, id: &str, mb: u64) {
    f.core.lock().footprints.insert(id.into(), mb * MB);
}

fn helper(f: &Fixture, parent: &str) -> Result<MateView> {
    f.core.start_helper(
        parent,
        StartHelper {
            task: "look into it".into(),
            ..Default::default()
        },
    )
}

#[test]
fn caps_are_validated_listed_and_cleared() {
    let f = fixture();
    let bad = |scope: &str, soft, hard| {
        f.core
            .put_mem_cap(MemCap {
                scope: scope.into(),
                key: "k".into(),
                soft_mb: soft,
                hard_mb: hard,
            })
            .is_err()
    };
    assert!(bad("team", Some(1), None));
    assert!(bad("mate", Some(900), Some(800)));
    assert!(bad("mate", Some(0), None));
    cap(&f, "profile", "default", Some(800), Some(1200));
    assert_eq!(f.core.mem_caps().unwrap().caps.len(), 1);
    cap(&f, "profile", "default", None, None);
    assert!(f.core.mem_caps().unwrap().caps.is_empty());
}

#[tokio::test]
async fn a_mates_row_beats_its_profiles_and_the_view_shows_the_state() {
    let f = fixture();
    let (id, _c, _rx) = idle_mate(&f, "opus");
    let profile = f.core.get(&id).unwrap().profile;
    cap(&f, "profile", &profile, Some(500), Some(1000));
    weigh(&f, &id, 600);
    let m = f.core.get(&id).unwrap().mem.unwrap();
    assert_eq!(
        (m.state, m.soft_mb, m.hard_mb),
        (MemState::Soft, Some(500), Some(1000))
    );
    // The mate's own soft value wins; the hard one still comes from the profile.
    cap(&f, "mate", &id, Some(700), None);
    let m = f.core.get(&id).unwrap().mem.unwrap();
    assert_eq!(
        (m.state, m.soft_mb, m.hard_mb),
        (MemState::Ok, Some(700), Some(1000))
    );
    weigh(&f, &id, 1000);
    assert_eq!(f.core.get(&id).unwrap().mem.unwrap().state, MemState::Hard);
}

#[tokio::test]
async fn a_hard_cap_refuses_new_helpers_and_says_why() {
    let f = fixture();
    let (id, _c, _rx) = idle_mate(&f, "opus");
    cap(&f, "mate", &id, None, Some(1000));
    weigh(&f, &id, 900);
    assert!(helper(&f, &id).is_ok());
    weigh(&f, &id, 1000);
    let err = helper(&f, &id).unwrap_err().to_string();
    assert!(
        err.contains("memory cap") && err.contains("1000 MB"),
        "{err}"
    );
}

#[tokio::test]
async fn a_workspaces_hard_cap_counts_all_its_mates() {
    let f = fixture();
    let (a, _c, _rx) = idle_mate(&f, "opus");
    let (b, _c2, _rx2) = idle_mate(&f, "opus");
    cap(&f, "workspace", "1", None, Some(1500));
    weigh(&f, &a, 700);
    weigh(&f, &b, 700);
    assert!(helper(&f, &a).is_ok());
    weigh(&f, &b, 800);
    let err = helper(&f, &a).unwrap_err().to_string();
    assert!(err.contains("workspace 1 is at its memory cap"), "{err}");
}

#[tokio::test]
async fn a_soft_cap_sleeps_the_idle_mate_over_it_and_not_a_busy_one() {
    let f = fixture();
    let (idle, _c, _rx) = idle_mate(&f, "opus");
    let (other, _c2, _rx2) = idle_mate(&f, "opus");
    let (busy, _c3, _rx3) = busy_mate(&f);
    cap(&f, "mate", &idle, Some(500), None);
    cap(&f, "mate", &busy, Some(500), None);
    weigh(&f, &idle, 600);
    weigh(&f, &other, 600);
    weigh(&f, &busy, 600);
    f.core.enforce_soft_caps(now_ms());
    let ids = [idle.clone(), other.clone(), busy.clone()];
    // The idle one over its cap wraps up to sleep; the one with no cap and
    // the busy one stay.
    assert_eq!(states(&f, &ids), "w..");
}

#[tokio::test]
async fn a_workspace_soft_cap_sleeps_the_idlest_one_at_a_time() {
    let f = fixture();
    let (a, _c, _rx) = idle_mate(&f, "opus");
    let (b, _c2, _rx2) = idle_mate(&f, "opus");
    cap(&f, "workspace", "1", Some(1000), None);
    weigh(&f, &a, 700);
    weigh(&f, &b, 700);
    f.core.enforce_soft_caps(now_ms());
    let s = states(&f, &[a, b]);
    assert_eq!(s.chars().filter(|c| *c == 'w').count(), 1, "{s}");
}

// ---- lanes (#843 review) ------------------------------------------------

#[cfg(unix)]
mod lanes {
    use super::*;
    use crate::engine::{Engine, LaunchSpec};

    /// Every worker, mate or lane, is a process of this test's own.
    #[derive(Default)]
    struct Workers(std::sync::Mutex<Vec<String>>);

    impl Engine for Workers {
        fn start(&self, spec: &LaunchSpec) -> anyhow::Result<()> {
            self.0.lock().unwrap().push(spec.key());
            Ok(())
        }
        fn stop(&self, key: &str) {
            self.0.lock().unwrap().retain(|k| k != key);
        }
        fn alive(&self, key: &str) -> Option<bool> {
            Some(self.0.lock().unwrap().iter().any(|k| k == key))
        }
        fn pid(&self, key: &str) -> Option<u32> {
            self.0
                .lock()
                .unwrap()
                .iter()
                .any(|k| k == key)
                .then(std::process::id)
        }
    }

    fn setup() -> (Arc<Core>, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let core = Core::new(
            Config {
                data_dir: dir.path().join("data"),
                profiles_dir: dir.path().join("profiles"),
                memory_dir: dir.path().join("memory"),
                channel_command: vec!["bun".into(), "channel.ts".into()],
            },
            Arc::new(Workers::default()),
            crate::db::open_memory().unwrap(),
        )
        .unwrap();
        core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
        core.set_secrets(Arc::new(crate::secrets::MemoryStore::default()));
        (core, dir)
    }

    fn idle(core: &Arc<Core>) -> (String, mpsc::UnboundedReceiver<DaemonFrame>) {
        let m = new(core);
        core.wait_started(&m.id, std::time::Duration::from_secs(10));
        let (conn, mut rx) = connect(core, &m.id);
        core.send(to(&[&m.id], "hi")).unwrap();
        reply(core, &m.id, conn, "Hi.");
        read(core, &m.id);
        events(&mut rx);
        (m.id, rx)
    }

    fn session(core: &Core, id: &str) -> String {
        let inner = core.lock();
        let rec = inner.live.get(id).unwrap().rec.clone();
        sessions::start(&inner.db, &rec, 1, now_ms(), sessions::Start::Current).unwrap()
    }

    fn lane(core: &Core, id: &str) {
        let s = session(core, id);
        core.start_lane(id, &s).unwrap();
    }

    fn footprint(core: &Core, id: &str) -> u64 {
        core.sample_footprints();
        core.lock().footprints[id]
    }

    #[tokio::test]
    async fn a_lanes_worker_counts_toward_the_mates_footprint() {
        let (core, _dir) = setup();
        let (id, _rx) = idle(&core);
        let alone = footprint(&core, &id);
        lane(&core, &id);
        let with = footprint(&core, &id);
        assert!(with as f64 > alone as f64 * 1.5, "{alone} -> {with}");
    }

    #[tokio::test]
    async fn a_hard_cap_counts_lanes_so_they_cant_pile_up() {
        let (core, _dir) = setup();
        let (id, _rx) = idle(&core);
        let one = footprint(&core, &id) >> 20;
        core.put_mem_cap(MemCap {
            scope: "mate".into(),
            key: id.clone(),
            soft_mb: None,
            hard_mb: Some(one + one / 2),
        })
        .unwrap();
        lane(&core, &id);
        core.sample_footprints();
        let next = session(&core, &id);
        let err = core.start_lane(&id, &next).unwrap_err().to_string();
        assert!(err.contains("memory cap"), "{err}");
    }

    #[tokio::test]
    async fn a_mate_with_a_lane_is_not_slept_by_a_soft_cap() {
        let (core, _dir) = setup();
        let (id, _rx) = idle(&core);
        let (other, _rx2) = idle(&core);
        lane(&core, &id);
        for m in [&id, &other] {
            core.put_mem_cap(MemCap {
                scope: "mate".into(),
                key: m.clone(),
                soft_mb: Some(1),
                hard_mb: None,
            })
            .unwrap();
            core.lock().footprints.insert(m.clone(), 600 * MB);
        }
        core.enforce_soft_caps(now_ms());
        let inner = core.lock();
        assert!(inner.live[&id].asleep.is_none() && inner.live[&id].wrap_up.is_none());
        assert!(inner.live[&other].wrap_up.is_some() || inner.live[&other].asleep.is_some());
    }
}
