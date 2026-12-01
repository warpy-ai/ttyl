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

/// Puts the mate's current session in workspace `n` by hand, leaving the
/// mate's own workspace as it is.
fn session_into(f: &Fixture, id: &str, n: u32) {
    f.core
        .lock()
        .db
        .execute(
            "UPDATE sessions SET workspace = ?2
             WHERE id = (SELECT session_id FROM mates WHERE id = ?1)",
            params![id, n],
        )
        .unwrap();
}

/// Gives workspace `n` a folder of its own, a context note and a variable.
fn folder_for(f: &Fixture, n: u32, context: &str) -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    f.core
        .put_workspace(
            n,
            PutWorkspace {
                dirs: Some(vec![dir.path().display().to_string()]),
                context: Some(context.into()),
                env: Some([("STAGE".to_string(), Some(format!("ws{n}")))].into()),
                ..Default::default()
            },
        )
        .unwrap();
    let path = dir.path().canonicalize().unwrap();
    (dir, path)
}

fn launch(f: &Fixture, id: &str) -> crate::engine::LaunchSpec {
    let rec = f.core.lock().live.get(id).unwrap().rec.clone();
    f.core.prepare_launch(&f.core.lock(), &rec).unwrap()
}

#[tokio::test]
async fn a_session_in_another_workspace_launches_with_that_workspaces_folders() {
    let f = fixture();
    let a = new(&f.core);
    let (_one, one) = folder_for(&f, 1, "Workspace one's note.");
    let (_three, three) = folder_for(&f, 3, "Workspace three's note.");
    session_into(&f, &a.id, 3);

    assert_eq!(f.core.get(&a.id).unwrap().workspace, 1);
    let spec = launch(&f, &a.id);
    let memory = f.core.config().memory_dir.canonicalize().unwrap();
    assert_eq!(spec.cwd, three);
    assert!(!spec.add_dirs.contains(&one));
    assert_eq!(spec.env, vec![("STAGE".into(), "ws3".into())]);
    assert_eq!(spec.project_memory, memory.join("projects/3"));
    assert!(spec.add_dirs.contains(&memory.join("projects/3")));
    assert!(!spec.add_dirs.contains(&memory.join("projects/1")));
    assert!(
        spec.artifacts.ends_with("artifacts/3"),
        "{:?}",
        spec.artifacts
    );
    // Its terminals open there, and it reads workspace 3's context.
    assert_eq!(f.core.mate_cwd(&a.id).unwrap(), three);
    let notes = notes_on_connect(&f, &a.id);
    assert!(
        notes.iter().any(|n| n.contains("Workspace three's note.")),
        "{notes:?}"
    );
    assert!(!notes.iter().any(|n| n.contains("Workspace one's note.")));

    // A change to workspace 3 restarts it; one to its own workspace doesn't.
    let other = tempfile::tempdir().unwrap();
    let change = |n: u32| {
        f.core
            .put_workspace(
                n,
                PutWorkspace {
                    dirs: Some(vec![other.path().display().to_string()]),
                    ..Default::default()
                },
            )
            .unwrap()
            .restarted
    };
    assert_eq!(change(1), Vec::<String>::new());
    assert_eq!(change(3), vec![a.id.clone()]);
}

#[tokio::test]
async fn a_helper_works_where_its_parent_runs() {
    let f = fixture();
    let a = new(&f.core);
    let (_three, three) = folder_for(&f, 3, "Workspace three's note.");
    session_into(&f, &a.id, 3);
    let h = f
        .core
        .start_helper(
            &a.id,
            ttyl_api::api::StartHelper {
                task: "check the docs".into(),
                name: None,
                model: None,
                agent_type: None,
            },
        )
        .unwrap();
    assert_eq!(current(&f, &h.id).workspace, 3);
    assert_eq!(launch(&f, &h.id).cwd, three);
}
