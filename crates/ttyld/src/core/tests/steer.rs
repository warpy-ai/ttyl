//! Steering a mate: who set its settings, and pinning
//! (docs/CREW-STEERING.md).

use super::*;
use crate::core::steer::Settings;

fn patch(f: &Fixture, id: &str, req: PatchMate) -> MateView {
    f.core.patch(id, req).unwrap()
}

/// The steer as stored, so it outlives the mate's live record.
fn stored(f: &Fixture, id: &str) -> (Option<String>, Option<i64>, bool) {
    f.core
        .lock()
        .db
        .query_row(
            "SELECT steer_by, steer_at, steer_pinned FROM mates WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0)),
        )
        .unwrap()
}

#[tokio::test]
async fn an_owner_change_of_model_effort_or_mode_pins_the_mate() {
    let f = fixture();
    let m = new(&f.core);
    assert_eq!(m.steer, Steer::default());
    // Other fields steer nothing.
    let v = patch(
        &f,
        &m.id,
        PatchMate {
            name: Some("eng".into()),
            ..Default::default()
        },
    );
    assert!(!v.steer.pinned);
    assert_eq!(v.steer.by, "");

    for req in [
        PatchMate {
            effort: Some("high".into()),
            ..Default::default()
        },
        PatchMate {
            permission_mode: Some(PermissionMode::Plan),
            ..Default::default()
        },
        // Sent back unchanged is still the owner's word.
        PatchMate {
            model: Some(String::new()),
            ..Default::default()
        },
    ] {
        patch(
            &f,
            &m.id,
            PatchMate {
                pinned: Some(false),
                ..Default::default()
            },
        );
        let v = patch(&f, &m.id, req.clone());
        assert!(v.steer.pinned, "{req:?}");
        assert_eq!(v.steer.by, "owner");
        assert!(v.steer.at > 0);
        assert_eq!(
            stored(&f, &m.id),
            (Some("owner".into()), Some(v.steer.at), true)
        );
    }
}

#[tokio::test]
async fn unpinning_keeps_who_steered_last() {
    let f = fixture();
    let m = new(&f.core);
    let pinned = patch(
        &f,
        &m.id,
        PatchMate {
            effort: Some("low".into()),
            ..Default::default()
        },
    );
    let v = patch(
        &f,
        &m.id,
        PatchMate {
            pinned: Some(false),
            ..Default::default()
        },
    );
    assert!(!v.steer.pinned);
    assert_eq!(
        (v.steer.by.as_str(), v.steer.at),
        ("owner", pinned.steer.at)
    );
    assert_eq!(v.effort.as_deref(), Some("low"));
    assert!(!stored(&f, &m.id).2);
    // Pinning alone changes no setting.
    let v = patch(
        &f,
        &m.id,
        PatchMate {
            pinned: Some(true),
            ..Default::default()
        },
    );
    assert!(v.steer.pinned);
    assert_eq!(v.effort.as_deref(), Some("low"));
    // A pin sent with a change wins over the change's own pin.
    let v = patch(
        &f,
        &m.id,
        PatchMate {
            effort: Some("max".into()),
            pinned: Some(false),
            ..Default::default()
        },
    );
    assert_eq!((v.effort.as_deref(), v.steer.pinned), (Some("max"), false));
}

#[tokio::test]
async fn a_bad_setting_changes_nothing() {
    let f = fixture();
    let m = new(&f.core);
    assert!(matches!(
        f.core.patch(
            &m.id,
            PatchMate {
                model: Some("codex".into()),
                effort: Some("turbo".into()),
                ..Default::default()
            },
        ),
        Err(CoreError::BadRequest(_))
    ));
    let v = f.core.get(&m.id).unwrap();
    assert_eq!((v.model, v.steer.pinned), (None, false));
}

#[tokio::test]
async fn the_captain_path_changes_settings_without_pinning() {
    let f = fixture();
    let m = new(&f.core);
    let (_conn, mut rx) = connect(&f.core, &m.id);
    {
        let mut inner = f.core.lock();
        let moved = f
            .core
            .write_settings(
                &mut inner,
                &m.id,
                &Settings {
                    effort: Some(Some("xhigh".into())),
                    mode: Some(PermissionMode::AcceptEdits),
                    ..Default::default()
                },
                Steer {
                    by: "captain".into(),
                    at: 7,
                    pinned: false,
                },
            )
            .unwrap();
        assert!(moved.is_none());
    }
    let v = f.core.get(&m.id).unwrap();
    assert_eq!(v.effort.as_deref(), Some("xhigh"));
    assert_eq!(v.permission_mode, PermissionMode::AcceptEdits);
    assert_eq!(
        v.steer,
        Steer {
            by: "captain".into(),
            at: 7,
            pinned: false
        }
    );
    // The same frame an owner's change sends.
    assert_eq!(
        rx.try_recv().unwrap(),
        DaemonFrame::Settings {
            effort: Some("xhigh".into()),
            permission_mode: PermissionMode::AcceptEdits
        }
    );
    // A model change is left for the caller to restart on.
    let mut inner = f.core.lock();
    let moved = f
        .core
        .write_settings(
            &mut inner,
            &m.id,
            &Settings {
                model: Some(Some("codex/gpt-5.5".into())),
                ..Default::default()
            },
            Steer {
                by: "captain".into(),
                at: 8,
                pinned: false,
            },
        )
        .unwrap()
        .unwrap();
    assert_eq!((moved.from.id, moved.to.id), ("claude", "codex"));
    assert_eq!(
        inner.live[&m.id].rec.model.as_deref(),
        Some("codex/gpt-5.5")
    );
    drop(inner);
    assert_eq!(stored(&f, &m.id), (Some("captain".into()), Some(8), false));
}
