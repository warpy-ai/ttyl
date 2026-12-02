//! A project's lead and each mate's role (docs/PROJECTS-PHASE-4.md, 4.1).

use super::*;
use ttyl_api::api::{CreateProfile, PatchWorkspace, StartHelper, WorkspaceView};

fn lead_of(f: &Fixture, n: u32) -> Option<String> {
    crate::core::roster::lead(&f.core.lock(), n).map(|l| l.rec.id.clone())
}

fn pick(f: &Fixture, n: u32, id: Option<&str>) -> Result<WorkspaceView> {
    f.core.patch_workspace(
        n,
        PatchWorkspace {
            lead: Some(id.map(Into::into)),
        },
    )
}

fn set_role(f: &Fixture, id: &str, role: &str) -> Result<MateView> {
    f.core.patch(
        id,
        PatchMate {
            role: Some(role.into()),
            ..Default::default()
        },
    )
}

/// A global `research` homed in workspace 1 and invited into 2.
fn guest_in_2(f: &Fixture) -> MateView {
    let research = in_ws(&f.core, "research", None, 1);
    f.core
        .patch(
            &research.id,
            PatchMate {
                global: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
    f.core.invite(2, &research.id).unwrap()
}

#[tokio::test]
async fn the_default_lead_is_the_first_own_open_mate() {
    let f = fixture();
    // A guest invited in first isn't the default.
    guest_in_2(&f);
    let pm = in_ws(&f.core, "pm", None, 2);
    let eng = in_ws(&f.core, "eng", None, 2);
    assert_eq!(lead_of(&f, 2), Some(pm.id.clone()));
    assert_eq!(f.core.workspace(2).unwrap().lead, None);

    f.core.archive(&pm.id).unwrap();
    assert_eq!(lead_of(&f, 2), Some(eng.id));
    // No mate of its own, no lead.
    assert_eq!(lead_of(&f, 3), None);
}

#[tokio::test]
async fn a_pick_wins_and_an_archived_one_falls_back() {
    let f = fixture();
    let pm = in_ws(&f.core, "pm", None, 1);
    let review = in_ws(&f.core, "review", None, 1);
    let view = pick(&f, 1, Some(&review.id)).unwrap();
    assert_eq!(view.lead.as_deref(), Some(review.id.as_str()));
    assert_eq!(lead_of(&f, 1), Some(review.id.clone()));

    // Archived: the first mate leads, and the view names no pick.
    f.core.archive(&review.id).unwrap();
    assert_eq!(lead_of(&f, 1), Some(pm.id.clone()));
    assert_eq!(f.core.workspace(1).unwrap().lead, None);
    // Reopened: the pick counts again.
    f.core.reopen(&review.id).unwrap();
    assert_eq!(lead_of(&f, 1), Some(review.id.clone()));

    // `null` goes back to the default.
    assert_eq!(pick(&f, 1, None).unwrap().lead, None);
    assert_eq!(lead_of(&f, 1), Some(pm.id));
}

#[tokio::test]
async fn a_guest_can_lead_while_it_is_in_the_roster() {
    let f = fixture();
    let research = guest_in_2(&f);
    let pm = in_ws(&f.core, "pm", None, 2);
    pick(&f, 2, Some(&research.id)).unwrap();
    assert_eq!(lead_of(&f, 2), Some(research.id.clone()));

    f.core.uninvite(2, &research.id).unwrap();
    assert_eq!(lead_of(&f, 2), Some(pm.id));
    assert_eq!(f.core.workspace(2).unwrap().lead, None);
    // Outside the roster it can't be picked.
    let refused = pick(&f, 2, Some(&research.id));
    assert!(
        matches!(refused, Err(CoreError::Conflict(_))),
        "{refused:?}"
    );
}

#[tokio::test]
async fn a_lead_is_an_open_mate_in_the_roster_and_no_helper() {
    let f = fixture();
    let pm = in_ws(&f.core, "pm", None, 2);
    let other = in_ws(&f.core, "scout", None, 3);
    let helper = f
        .core
        .start_helper(
            &pm.id,
            StartHelper {
                task: "check the docs".into(),
                name: None,
                model: None,
                agent_type: None,
            },
        )
        .unwrap();
    let refused = pick(&f, 2, Some(&other.id));
    assert!(
        matches!(refused, Err(CoreError::Conflict(_))),
        "{refused:?}"
    );
    let refused = pick(&f, 2, Some(&helper.id));
    assert!(
        matches!(refused, Err(CoreError::BadRequest(_))),
        "{refused:?}"
    );
    let refused = pick(&f, 2, Some("c_nobody"));
    assert!(
        matches!(refused, Err(CoreError::NotFound(_))),
        "{refused:?}"
    );
    assert_eq!(lead_of(&f, 2), Some(pm.id));
}

#[tokio::test]
async fn a_team_mate_has_its_blurb_as_its_role() {
    let f = fixture();
    f.core
        .create_profile(CreateProfile {
            name: "pm".into(),
            from: None,
        })
        .unwrap();
    let pm = in_ws(&f.core, "pm", Some("pm"), 1);
    let scout = in_ws(&f.core, "scout", None, 1);
    let blurb = factory::ROLES[0].blurb;
    assert_eq!(pm.role.as_deref(), Some(blurb));
    assert_eq!(scout.role, None);

    let view = set_role(&f, &pm.id, "  Specs and triage for the web app ").unwrap();
    assert_eq!(
        view.role.as_deref(),
        Some("Specs and triage for the web app")
    );
    assert_eq!(
        set_role(&f, &pm.id, "").unwrap().role.as_deref(),
        Some(blurb)
    );
    assert_eq!(
        set_role(&f, &scout.id, "Market research")
            .unwrap()
            .role
            .as_deref(),
        Some("Market research")
    );
    assert_eq!(set_role(&f, &scout.id, " ").unwrap().role, None);

    let refused = set_role(&f, &scout.id, &"x".repeat(201));
    assert!(
        matches!(refused, Err(CoreError::BadRequest(_))),
        "{refused:?}"
    );
    assert!(set_role(&f, &scout.id, &"é".repeat(200)).is_ok());
}

#[tokio::test]
async fn a_role_and_a_pick_outlive_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = Config {
        data_dir: dir.path().join("data"),
        profiles_dir: dir.path().join("profiles"),
        memory_dir: dir.path().join("memory"),
        channel_command: vec!["bun".into(), "x.ts".into()],
    };
    std::fs::create_dir_all(&cfg.data_dir).unwrap();
    let db_path = cfg.data_dir.join("mate.db");
    let open = || {
        Core::new(
            cfg.clone(),
            Arc::new(ManualEngine),
            crate::db::open(&db_path).unwrap(),
        )
        .unwrap()
    };
    let review = {
        let core = open();
        in_ws(&core, "pm", None, 1);
        let review = in_ws(&core, "review", None, 1);
        core.patch(
            &review.id,
            PatchMate {
                role: Some("Reviews every PR".into()),
                ..Default::default()
            },
        )
        .unwrap();
        core.patch_workspace(
            1,
            PatchWorkspace {
                lead: Some(Some(review.id.clone())),
            },
        )
        .unwrap();
        review.id
    };
    let core = open();
    assert_eq!(
        core.workspace(1).unwrap().lead.as_deref(),
        Some(review.as_str())
    );
    assert_eq!(
        core.get(&review).unwrap().role.as_deref(),
        Some("Reviews every PR")
    );
}
