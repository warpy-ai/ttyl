//! Changes this turn (core/turn_changes.rs, #840): a turn's start and end
//! are git snapshots of the mate's folder; a file can be put back.

use super::*;
use std::process::Command;
use ttyl_api::api::ChangeStatus;

fn git(dir: &Path, args: &[&str]) {
    let ok = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args([
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "-c",
            "core.autocrlf=false",
        ])
        .args(args)
        .output()
        .unwrap()
        .status
        .success();
    assert!(ok, "git {args:?}");
}

fn activity(turn: &str, done: bool) -> ChannelFrame {
    ChannelFrame::Activity {
        queued_at: None,
        req: 1,
        turn: turn.into(),
        entries: vec![],
        updates: vec![],
        draft: None,
        plan: None,
        done,
    }
}

/// Waits for what a snapshot thread does.
fn until(mut ok: impl FnMut() -> bool) {
    for _ in 0..200 {
        if ok() {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    panic!("timed out");
}

#[tokio::test]
async fn a_turn_reports_what_it_changed_and_a_file_can_be_put_back() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let ws = {
        let l = f.core.lock();
        f.core.workspace_of_live(l.live.get(&a.id).unwrap())
    };
    std::fs::create_dir_all(&ws).unwrap();
    git(&ws, &["init", "-q"]);
    // The restore in the code under test reads the repo's config: no CRLF rewrite.
    git(&ws, &["config", "core.autocrlf", "false"]);
    std::fs::write(ws.join("a.txt"), "one\ntwo\n").unwrap();
    git(&ws, &["add", "-A"]);
    git(&ws, &["commit", "-q", "-m", "init"]);

    let (_, mut stream) = f.core.subscribe();
    f.core.channel_frame(&a.id, conn, activity("m_1", false));
    until(|| {
        f.core
            .snaps_of(&a.id, "m_1")
            .is_some_and(|s| !s.start.is_empty())
    });

    // The turn edits one file and makes another.
    std::fs::write(ws.join("a.txt"), "one\nthree\n").unwrap();
    std::fs::write(ws.join("b.txt"), "new\n").unwrap();
    // While it runs, the end is now.
    let live = f.core.turn_changes(&a.id, "m_1").unwrap();
    assert!(live.running);
    assert_eq!(live.files.len(), 2);

    f.core.channel_frame(&a.id, conn, activity("m_1", true));
    until(|| {
        f.core
            .snaps_of(&a.id, "m_1")
            .is_some_and(|s| s.end.is_some())
    });
    let c = f.core.turn_changes(&a.id, "m_1").unwrap();
    assert!(!c.running && !c.unknown);
    let by = |p: &str| c.files.iter().find(|x| x.path == p).unwrap();
    assert_eq!(by("a.txt").status, ChangeStatus::Modified);
    assert_eq!((by("a.txt").additions, by("a.txt").deletions), (1, 1));
    assert_eq!(by("b.txt").status, ChangeStatus::Added);
    assert_eq!((c.additions, c.deletions), (2, 1));
    let told = std::iter::from_fn(|| stream.try_recv().ok())
        .find_map(|e| match e {
            StreamEvent::TurnChanges {
                files,
                additions,
                deletions,
                ..
            } => Some((files, additions, deletions)),
            _ => None,
        })
        .expect("the turn's end says it changed files");
    assert_eq!(told, (2, 2, 1));

    // Put back: the edit goes, the new file goes; a path out of the folder is refused.
    f.core.revert_change(&a.id, "m_1", ".", "a.txt").unwrap();
    f.core.revert_change(&a.id, "m_1", ".", "b.txt").unwrap();
    assert_eq!(
        std::fs::read_to_string(ws.join("a.txt")).unwrap(),
        "one\ntwo\n"
    );
    assert!(!ws.join("b.txt").exists());
    assert!(f.core.revert_change(&a.id, "m_1", ".", "../x").is_err());
    assert!(f
        .core
        .revert_change(&a.id, "m_1", "elsewhere", "a.txt")
        .is_err());
    // The repository's own index and branch were never touched.
    let staged = Command::new("git")
        .arg("-C")
        .arg(&ws)
        .args(["status", "--porcelain"])
        .output()
        .unwrap();
    assert!(String::from_utf8_lossy(&staged.stdout).trim().is_empty());
}

#[tokio::test]
async fn a_file_edited_after_the_turn_is_not_put_back() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let ws = {
        let l = f.core.lock();
        f.core.workspace_of_live(l.live.get(&a.id).unwrap())
    };
    std::fs::create_dir_all(&ws).unwrap();
    git(&ws, &["init", "-q"]);
    // The restore in the code under test reads the repo's config: no CRLF rewrite.
    git(&ws, &["config", "core.autocrlf", "false"]);
    std::fs::write(ws.join("a.txt"), "one\n").unwrap();
    git(&ws, &["add", "-A"]);
    git(&ws, &["commit", "-q", "-m", "init"]);
    f.core.channel_frame(&a.id, conn, activity("m_1", false));
    until(|| {
        f.core
            .snaps_of(&a.id, "m_1")
            .is_some_and(|s| !s.start.is_empty())
    });
    std::fs::write(ws.join("a.txt"), "two\n").unwrap();
    f.core.channel_frame(&a.id, conn, activity("m_1", true));
    until(|| {
        f.core
            .snaps_of(&a.id, "m_1")
            .is_some_and(|s| s.end.is_some())
    });
    // You kept typing.
    std::fs::write(ws.join("a.txt"), "mine\n").unwrap();
    let err = f
        .core
        .revert_change(&a.id, "m_1", ".", "a.txt")
        .unwrap_err();
    assert!(matches!(err, CoreError::Conflict(_)), "{err}");
    assert_eq!(std::fs::read_to_string(ws.join("a.txt")).unwrap(), "mine\n");
}

#[tokio::test]
async fn a_turn_that_began_before_ttyld_has_unknown_changes() {
    let f = fixture();
    let a = new(&f.core);
    let c = f.core.turn_changes(&a.id, "m_old").unwrap();
    assert!(c.unknown && c.files.is_empty());
}

/// Revert only touches a file the turn changed, as a literal path.
#[tokio::test]
async fn revert_refuses_what_the_turn_did_not_change() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let ws = {
        let l = f.core.lock();
        f.core.workspace_of_live(l.live.get(&a.id).unwrap())
    };
    std::fs::create_dir_all(ws.join("src")).unwrap();
    git(&ws, &["init", "-q"]);
    // The restore in the code under test reads the repo's config: no CRLF rewrite.
    git(&ws, &["config", "core.autocrlf", "false"]);
    for n in ["a.txt", "b.txt", "src/c.txt"] {
        std::fs::write(ws.join(n), "one\n").unwrap();
    }
    std::fs::write(ws.join(".gitignore"), "secret\n").unwrap();
    std::fs::write(ws.join("secret"), "keep me\n").unwrap();
    git(&ws, &["add", "-A"]);
    git(&ws, &["commit", "-q", "-m", "init"]);
    f.core.channel_frame(&a.id, conn, activity("m_1", false));
    until(|| {
        f.core
            .snaps_of(&a.id, "m_1")
            .is_some_and(|s| !s.start.is_empty())
    });
    for n in ["a.txt", "b.txt", "src/c.txt"] {
        std::fs::write(ws.join(n), "two\n").unwrap();
    }
    std::fs::write(ws.join("[ab].txt"), "glob\n").unwrap();

    // Still running: no end tree, so nothing is reverted.
    let e = f
        .core
        .revert_change(&a.id, "m_1", ".", "a.txt")
        .unwrap_err();
    assert!(matches!(e, CoreError::Conflict(_)), "{e}");

    f.core.channel_frame(&a.id, conn, activity("m_1", true));
    until(|| {
        f.core
            .snaps_of(&a.id, "m_1")
            .is_some_and(|s| s.end.is_some())
    });
    let bad = |p: &str| f.core.revert_change(&a.id, "m_1", ".", p).is_err();
    assert!(bad("src"), "a folder");
    assert!(bad("secret"), "an ignored file");
    assert!(bad(".git/config"));
    assert!(bad("nope.txt"));
    assert!(ws.join("secret").exists());
    // A glob names one file, not the three it matches.
    f.core.revert_change(&a.id, "m_1", ".", "[ab].txt").unwrap();
    assert!(!ws.join("[ab].txt").exists());
    assert_eq!(std::fs::read_to_string(ws.join("a.txt")).unwrap(), "two\n");
    assert_eq!(std::fs::read_to_string(ws.join("b.txt")).unwrap(), "two\n");
    assert_eq!(
        std::fs::read_to_string(ws.join("src/c.txt")).unwrap(),
        "two\n"
    );
}
