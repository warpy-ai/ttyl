//! A mate launches in its current session's project
//! (docs/PROJECTS-PHASE-3.md, 3.2).

use super::*;
use ttyl_api::api::SessionView;

fn moved(f: &Fixture, id: &str, workspace: u32) {
    f.core
        .patch(
            id,
            PatchMate {
                workspace: Some(workspace),
                ..Default::default()
            },
        )
        .unwrap();
}

fn current(f: &Fixture, id: &str) -> SessionView {
    let session = f.core.get(id).unwrap().session.unwrap();
    sessions_of(f, id).remove(&session).unwrap()
}

#[tokio::test]
async fn a_move_takes_the_current_session_and_leaves_the_older_ones() {
    let f = fixture();
    let a = new(&f.core);
    let older = current(&f, &a.id);
    assert_eq!(older.workspace, 1);
    // Not connected, so the clear needs no wrap-up turn.
    f.core.switch_session(&a.id, None).unwrap();
    let now = current(&f, &a.id);
    assert_eq!(now.workspace, 1);

    moved(&f, &a.id, 2);
    let all = sessions_of(&f, &a.id);
    assert_eq!(all[&now.id].workspace, 2);
    assert_eq!(all[&older.id].workspace, 1);
    let listed = |n: u32| -> Vec<String> {
        f.core
            .workspace_sessions(n, None, 50)
            .unwrap()
            .into_iter()
            .map(|s| s.id)
            .collect()
    };
    assert_eq!(listed(1), vec![older.id]);
    assert_eq!(listed(2), vec![now.id]);
}
