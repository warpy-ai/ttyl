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
