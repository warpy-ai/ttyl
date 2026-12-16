//! Session touches: the files and branches a session's steps named (#564).

use super::*;
use crate::core::crew_touches::{touches_of, TouchFilter};
use ttyl_api::api::ToolKind;

fn names(items: Vec<(&'static str, String)>) -> Vec<String> {
    items.into_iter().map(|(k, n)| format!("{k}:{n}")).collect()
}

#[test]
fn edits_and_git_commands_are_read_off_steps() {
    assert_eq!(
        names(touches_of("Edit /r/src/a.rs", None, None)),
        ["file:/r/src/a.rs"]
    );
    assert!(touches_of("Read /r/src/a.rs", None, None).is_empty());
    assert!(touches_of("Grep foo", None, None).is_empty());
    assert_eq!(
        names(touches_of("apply_patch b.ts", None, Some(ToolKind::Edit))),
        ["file:b.ts"]
    );
    let git = |c: &str| names(touches_of("Bash", Some(c), None));
    assert_eq!(git("git checkout -b feat/x origin/main"), ["branch:feat/x"]);
    assert_eq!(git("git switch -c fix/y && cargo test"), ["branch:fix/y"]);
    assert_eq!(
        git("git worktree add -b feat/z ../wt origin/main"),
        ["branch:feat/z"]
    );
    assert_eq!(git("git -C /r push -u origin feat/x"), ["branch:feat/x"]);
    assert_eq!(git("git push origin HEAD:feat/q"), ["branch:feat/q"]);
    assert_eq!(git("git branch -D old"), Vec::<String>::new());
    assert_eq!(git("git push"), Vec::<String>::new());
    assert_eq!(git("git checkout -b \"feat/x\""), ["branch:feat/x"]);
    assert_eq!(git("git push origin --delete feat/x"), Vec::<String>::new());
    assert_eq!(git("git branch -u origin/x"), Vec::<String>::new());
    assert_eq!(git("git branch -r --contains abc123"), Vec::<String>::new());
    assert_eq!(git("git branch new-one"), ["branch:new-one"]);
    assert_eq!(git("git checkout main"), Vec::<String>::new());
}

#[test]
fn edit_steps_prefer_their_exact_input_path_over_the_display_line() {
    // An ACP agent's title is free-form (#722); its step's `input` carries
    // the location(s) `locations[].path` gave, exact and unclipped.
    assert_eq!(
        names(touches_of(
            "old_path.rs => new_path.rs",
            Some("/r/src/new_path.rs"),
            Some(ToolKind::Edit)
        )),
        ["file:/r/src/new_path.rs"]
    );
    // Several locations, one per line.
    assert_eq!(
        names(touches_of(
            "Edit two files",
            Some("/r/a.rs\n/r/b.rs"),
            Some(ToolKind::Edit)
        )),
        ["file:/r/a.rs", "file:/r/b.rs"]
    );
    // No input (an agent that gives no locations): the line is still read.
    assert_eq!(
        names(touches_of("Edit /r/c.rs", None, Some(ToolKind::Edit))),
        ["file:/r/c.rs"]
    );
}

#[tokio::test]
async fn an_update_to_an_early_edit_step_still_records_its_file() {
    // Claude's main-turn edits start early (`content_block_start`), so the
    // step lands as a bare `Edit` entry and its path reaches ttyld only in
    // the `StepUpdate` once the call's input is known (#736).
    use ttyl_api::api::{StepUpdate, SubagentEntry, SubagentEntryKind};
    let f = fixture();
    let a = new(&f.core);
    f.core
        .lock()
        .db
        .execute(
            "INSERT INTO workspaces (n, context, updated_at, team, crew) VALUES (?1, '', 0, 1, 1)
             ON CONFLICT(n) DO UPDATE SET team = 1, crew = 1",
            [a.workspace],
        )
        .unwrap();
    let (conn, mut rx) = connect(&f.core, &a.id);
    while rx.try_recv().is_ok() {}
    let frame = |req, entries, updates| ChannelFrame::Activity {
        queued_at: None,
        req,
        turn: "m_1".into(),
        entries,
        updates,
        draft: None,
        plan: None,
        done: false,
    };
    let step = SubagentEntry {
        kind: SubagentEntryKind::Tool,
        text: "Edit".into(),
        at: 1,
        id: Some("toolu_1".into()),
        status: None,
        exit_code: None,
        ended_at: None,
        tool_kind: None,
        input: None,
        output: None,
        edit: None,
    };
    f.core
        .channel_frame(&a.id, conn, frame(1, vec![step], vec![]));
    let update = StepUpdate {
        id: "toolu_1".into(),
        status: None,
        exit_code: None,
        ended_at: None,
        output: None,
        text: None,
        input: Some("/r/a.rs".into()),
        edit: None,
    };
    f.core
        .channel_frame(&a.id, conn, frame(2, vec![], vec![update]));
    let touches = f
        .core
        .session_touches(a.workspace, &TouchFilter::default(), 100)
        .unwrap()
        .touches;
    let names: Vec<String> = touches
        .iter()
        .map(|t| format!("{}:{}", t.kind, t.name))
        .collect();
    assert_eq!(names, ["file:/r/a.rs"]);
}

#[tokio::test]
async fn a_session_s_touches_are_kept_and_queried() {
    let f = fixture();
    let a = new(&f.core);
    {
        let inner = f.core.lock();
        inner
            .db
            .execute(
                "INSERT INTO workspaces (n, context, updated_at, team, crew) VALUES (?1, '', 0, 1, 1)
                 ON CONFLICT(n) DO UPDATE SET team = 1, crew = 1",
                [a.workspace],
            )
            .unwrap();
    }
    let session = f
        .core
        .lock()
        .db
        .query_row("SELECT session_id FROM mates WHERE id = ?1", [&a.id], |r| {
            r.get::<_, String>(0)
        })
        .unwrap();
    let put = |items: &[(&'static str, &str)]| {
        let v: Vec<_> = items.iter().map(|(k, n)| (*k, n.to_string())).collect();
        crate::core::crew_touches::record(&f.core.lock().db, &a.id, &v);
    };
    put(&[("file", "/r/src/a.rs"), ("branch", "feat/x")]);
    put(&[("file", "/r/src/a.rs")]);
    let all = f
        .core
        .session_touches(a.workspace, &TouchFilter::default(), 100)
        .unwrap();
    assert_eq!(all.touches.len(), 2);
    let file = all.touches.iter().find(|t| t.kind == "file").unwrap();
    assert_eq!((file.count, file.session.as_str()), (2, session.as_str()));
    // By file name alone, by branch, and for another session: none.
    let q = |name: &str, kind: Option<&str>, session: Option<&str>| {
        f.core
            .session_touches(
                a.workspace,
                &TouchFilter {
                    name: Some(name.into()),
                    kind: kind.map(Into::into),
                    session: session.map(Into::into),
                    ..Default::default()
                },
                100,
            )
            .unwrap()
            .touches
            .len()
    };
    assert_eq!(q("a.rs", None, None), 1);
    assert_eq!(q("feat/x", Some("branch"), None), 1);
    assert_eq!(q("a.rs", None, Some("other")), 0);
    // Crew off: nothing is written.
    f.core
        .lock()
        .db
        .execute("UPDATE workspaces SET crew = 0", [])
        .unwrap();
    put(&[("file", "/r/new.rs")]);
    assert_eq!(q("new.rs", None, None), 0);
}

#[tokio::test]
async fn a_shared_file_clashes_on_both_mates_feeds() {
    // Gap 5 (#585): two mates editing the same file each get a
    // `lane_clash` event naming the other's lane, not just their own.
    let f = fixture();
    let a = new(&f.core);
    let b = new(&f.core);
    {
        let inner = f.core.lock();
        for ws in [a.workspace, b.workspace] {
            inner
                .db
                .execute(
                    "INSERT INTO workspaces (n, context, updated_at, team, crew)
                     VALUES (?1, '', 0, 1, 1)
                     ON CONFLICT(n) DO UPDATE SET team = 1, crew = 1",
                    [ws],
                )
                .unwrap();
        }
    }
    let put = |mate: &str, items: &[(&'static str, &str)]| {
        let v: Vec<_> = items.iter().map(|(k, n)| (*k, n.to_string())).collect();
        crate::core::crew_touches::record(&f.core.lock().db, mate, &v);
    };
    put(&a.id, &[("file", "/r/src/shared.rs")]);
    put(&b.id, &[("file", "/r/src/shared.rs")]);

    let a_events = f.core.crew_events(a.workspace, None, Some(0), 100).unwrap();
    let got_a = a_events
        .events
        .iter()
        .find(|e| e.kind == "lane_clash" && e.mate_id.as_deref() == Some(a.id.as_str()));
    assert!(got_a.is_some(), "{:?}", a_events.events);
    assert!(got_a.unwrap().detail.contains("/r/src/shared.rs"));

    let b_events = f.core.crew_events(b.workspace, None, Some(0), 100).unwrap();
    let got_b = b_events
        .events
        .iter()
        .find(|e| e.kind == "lane_clash" && e.mate_id.as_deref() == Some(b.id.as_str()));
    assert!(got_b.is_some(), "{:?}", b_events.events);

    // A second touch of the same file by the mate that already has it
    // doesn't spam another clash (only a new touch checks).
    put(&a.id, &[("file", "/r/src/shared.rs")]);
    let again = f.core.crew_events(a.workspace, None, Some(0), 100).unwrap();
    let count = again
        .events
        .iter()
        .filter(|e| e.kind == "lane_clash" && e.mate_id.as_deref() == Some(a.id.as_str()))
        .count();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn a_done_sessions_old_touch_doesnt_clash() {
    // A session long parked is past colliding with anyone, even though
    // its touch row is still inside the clash window.
    let f = fixture();
    let a = new(&f.core);
    let b = new(&f.core);
    {
        let inner = f.core.lock();
        inner
            .db
            .execute(
                "INSERT INTO workspaces (n, context, updated_at, team, crew)
                 VALUES (?1, '', 0, 1, 1)
                 ON CONFLICT(n) DO UPDATE SET team = 1, crew = 1",
                [a.workspace],
            )
            .unwrap();
    }
    let put = |mate: &str, items: &[(&'static str, &str)]| {
        let v: Vec<_> = items.iter().map(|(k, n)| (*k, n.to_string())).collect();
        crate::core::crew_touches::record(&f.core.lock().db, mate, &v);
    };
    put(&b.id, &[("file", "/r/src/shared.rs")]);
    let b_session: String = f
        .core
        .lock()
        .db
        .query_row("SELECT session_id FROM mates WHERE id = ?1", [&b.id], |r| {
            r.get(0)
        })
        .unwrap();
    f.core
        .lock()
        .db
        .execute(
            "UPDATE sessions SET state = 'done' WHERE id = ?1",
            [&b_session],
        )
        .unwrap();

    put(&a.id, &[("file", "/r/src/shared.rs")]);

    let a_events = f.core.crew_events(a.workspace, None, Some(0), 100).unwrap();
    assert!(
        !a_events.events.iter().any(|e| e.kind == "lane_clash"),
        "{:?}",
        a_events.events
    );
}
