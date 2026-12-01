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

/// An engine that keeps every launch it is given.
#[derive(Default)]
struct Launches(std::sync::Mutex<Vec<crate::engine::LaunchSpec>>);

impl crate::engine::Engine for Launches {
    fn start(&self, spec: &crate::engine::LaunchSpec) -> anyhow::Result<()> {
        self.0.lock().unwrap().push(spec.clone());
        Ok(())
    }
    fn stop(&self, _mate_id: &str) {}
    fn alive(&self, _mate_id: &str) -> Option<bool> {
        None
    }
}

fn fixture_on(engine: Arc<Launches>) -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let core = Core::new(
        Config {
            data_dir: dir.path().join("data"),
            profiles_dir: dir.path().join("profiles"),
            memory_dir: dir.path().join("memory"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        engine,
        crate::db::open_memory().unwrap(),
    )
    .unwrap();
    core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
    Fixture { core, _dir: dir }
}

#[tokio::test]
async fn going_back_to_a_session_in_another_workspace_runs_it_there() {
    let engine = Arc::new(Launches::default());
    let f = fixture_on(engine.clone());
    let a = new(&f.core);
    f.core
        .wait_started(&a.id, std::time::Duration::from_secs(10));
    let (_one, one) = folder_for(&f, 1, "Workspace one's note.");
    let (_two, two) = folder_for(&f, 2, "Workspace two's note.");
    let last = || engine.0.lock().unwrap().last().unwrap().clone();
    let resumes = || std::fs::read_to_string(resume_file(&f, &a.id, "session")).ok();

    // A conversation in workspace 1, set aside by a clear. The mate then
    // moves to workspace 2, and its new session with it.
    let first = current(&f, &a.id).id;
    worker_saves(&f, &a.id, "session", "native-one");
    f.core.switch_session(&a.id, None).unwrap();
    moved(&f, &a.id, 2);
    let second = current(&f, &a.id).id;
    assert_eq!(last().cwd, two);
    worker_saves(&f, &a.id, "session", "native-two");

    // Back to the first: it runs in workspace 1's folders, with its
    // variables and memory, and its own conversation resumes there.
    f.core.switch_session(&a.id, Some(&first)).unwrap();
    let memory = f.core.config().memory_dir.canonicalize().unwrap();
    let spec = last();
    assert_eq!(spec.cwd, one);
    assert_eq!(spec.env, vec![("STAGE".into(), "ws1".into())]);
    assert_eq!(spec.project_memory, memory.join("projects/1"));
    assert_eq!(resumes().as_deref(), Some("native-one"));
    let notes = notes_on_connect(&f, &a.id);
    assert!(
        notes.iter().any(|n| n.contains("Workspace one's note.")),
        "{notes:?}"
    );
    // It is still workspace 2's mate.
    assert_eq!(f.core.get(&a.id).unwrap().workspace, 2);

    // A clear from there starts the new session in the mate's own
    // workspace, and the worker runs there.
    f.core.switch_session(&a.id, None).unwrap();
    assert_eq!(current(&f, &a.id).workspace, 2);
    assert_eq!(last().cwd, two);
    assert_eq!(resumes(), None);

    // And the second conversation resumes where it ran.
    f.core.switch_session(&a.id, Some(&second)).unwrap();
    assert_eq!(last().cwd, two);
    assert_eq!(resumes().as_deref(), Some("native-two"));
}

#[tokio::test]
async fn a_move_restarts_by_where_the_mate_runs_not_where_it_belonged() {
    let engine = Arc::new(Launches::default());
    let f = fixture_on(engine.clone());
    let a = new(&f.core);
    f.core
        .wait_started(&a.id, std::time::Duration::from_secs(10));
    let (_one, one) = folder_for(&f, 1, "Workspace one's note.");
    let last = || engine.0.lock().unwrap().last().unwrap().clone();

    // Workspaces 2 and 3 have no folders or variables. The mate leaves
    // workspace 1 for 2, then goes back to a session it had in 1.
    let first = current(&f, &a.id).id;
    f.core.switch_session(&a.id, None).unwrap();
    moved(&f, &a.id, 2);
    let second = current(&f, &a.id).id;
    f.core.switch_session(&a.id, Some(&first)).unwrap();
    assert_eq!(last().cwd, one);

    // Moving it to 3 takes that session along. 2 and 3 launch alike, but
    // the mate runs in 1's folder, so it restarts.
    let launches = engine.0.lock().unwrap().len();
    moved(&f, &a.id, 3);
    assert_eq!(engine.0.lock().unwrap().len(), launches + 1);
    let spec = last();
    assert_eq!(spec.cwd, spec.workspace);
    let all = sessions_of(&f, &a.id);
    assert_eq!(all[&first].workspace, 3);
    assert_eq!(all[&second].workspace, 2);
}
