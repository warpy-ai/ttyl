//! The live canvas (core/artifact_drafts.rs, #839): a file written into the
//! artifacts folder is drawn while it streams and made a version the moment
//! its tool completes.

use super::*;
use ttyl_api::api::{ArtifactKind, DraftEnd};
use ttyl_api::channel::StepInputEnd;

fn input(
    id: &str,
    tool: &str,
    path: &Path,
    field: &str,
    append: &str,
    end: Option<StepInputEnd>,
) -> ChannelFrame {
    ChannelFrame::StepInput {
        req: 1,
        id: id.into(),
        tool: tool.into(),
        path: Some(path.to_string_lossy().into_owned()),
        field: field.into(),
        append: append.into(),
        end,
    }
}

/// The drafts on the stream so far: (call, artifact, field, append, end).
type Seen = (String, Option<String>, String, String, Option<DraftEnd>);

fn drafts(rx: &mut broadcast::Receiver<StreamEvent>) -> Vec<Seen> {
    let mut out = Vec::new();
    while let Ok(ev) = rx.try_recv() {
        if let StreamEvent::ArtifactDraft {
            id,
            artifact,
            field,
            append,
            end,
            ..
        } = ev
        {
            out.push((id, artifact, field, append, end));
        }
    }
    out
}

#[tokio::test]
async fn a_write_is_drawn_while_it_streams_and_is_a_version_when_its_tool_completes() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let (_, mut stream) = f.core.subscribe();
    let plan = artifacts_of(&f.core, &a.id).join("plan.md");
    let send = |field: &str, append: &str, end| {
        let ack =
            f.core
                .channel_frame(&a.id, conn, input("t1", "Write", &plan, field, append, end));
        assert!(matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })));
    };

    // The path alone draws nothing; the text does, in order.
    send("path", &plan.to_string_lossy(), None);
    assert!(drafts(&mut stream).is_empty());
    send("content", "# Pl", None);
    send("content", "an\n", None);
    let seen = drafts(&mut stream);
    assert_eq!(
        seen.iter().map(|s| s.3.as_str()).collect::<Vec<_>>(),
        ["# Pl", "an\n"]
    );
    assert!(seen
        .iter()
        .all(|s| s.0 == "t1" && s.2 == "content" && s.4.is_none()));
    assert!(
        f.core.artifacts(None, Some(&a.id)).unwrap().is_empty(),
        "a draft is no version"
    );

    // The tool wrote the file and its result came: the version is made now,
    // with no turn having ended.
    std::fs::write(&plan, "# Plan\n").unwrap();
    send("", "", Some(StepInputEnd::Done));
    let list = f.core.artifacts(None, Some(&a.id)).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!((list[0].title.as_str(), list[0].latest), ("Plan", 1));
    let end = drafts(&mut stream);
    assert_eq!(end.len(), 1);
    assert_eq!(end[0].1.as_deref(), Some(list[0].id.as_str()));
    assert_eq!(end[0].4, Some(DraftEnd::Committed));

    // The turn's end publishes the folder as before, and adds nothing.
    run_turn(&f.core, &a.id, conn, "m_1");
    assert_eq!(f.core.artifact(&list[0].id).unwrap().latest, 1);
}

#[tokio::test]
async fn an_edit_of_a_published_file_names_its_artifact_and_makes_the_next_version() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let plan = artifacts_of(&f.core, &a.id).join("plan.md");
    std::fs::write(&plan, "# Plan\none\n").unwrap();
    run_turn(&f.core, &a.id, conn, "m_1");
    let id = f.core.artifacts(None, Some(&a.id)).unwrap()[0].id.clone();

    let (_, mut stream) = f.core.subscribe();
    for (field, append, end) in [
        ("path", "", None),
        ("new_string", "two", None),
        ("", "", Some(StepInputEnd::Done)),
    ] {
        let frame = input("t2", "Edit", &plan, field, append, end);
        if end.is_some() {
            std::fs::write(&plan, "# Plan\none\ntwo\n").unwrap();
        }
        f.core.channel_frame(&a.id, conn, frame);
    }
    let seen = drafts(&mut stream);
    assert_eq!(
        seen[0].1.as_deref(),
        Some(id.as_str()),
        "a new version of this"
    );
    assert_eq!(
        (seen[0].2.as_str(), seen[0].3.as_str()),
        ("new_string", "two")
    );
    assert_eq!(f.core.artifact(&id).unwrap().latest, 2);
    assert_eq!(seen.last().unwrap().4, Some(DraftEnd::Committed));
}

#[tokio::test]
async fn an_interrupted_write_leaves_no_version() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let (_, mut stream) = f.core.subscribe();
    let plan = artifacts_of(&f.core, &a.id).join("half.md");
    for append in ["# Ha", "lf a doc"] {
        f.core.channel_frame(
            &a.id,
            conn,
            input("t1", "Write", &plan, "content", append, None),
        );
    }
    assert_eq!(drafts(&mut stream).len(), 2);
    // The turn stops before the tool's result: the draft is dropped.
    run_turn(&f.core, &a.id, conn, "m_1");
    let seen = drafts(&mut stream);
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].4, Some(DraftEnd::Dropped));
    assert!(f.core.artifacts(None, Some(&a.id)).unwrap().is_empty());

    // A tool that failed drops its draft the same way, and its file, if any, is no version.
    for end in [None, Some(StepInputEnd::Failed)] {
        f.core.channel_frame(
            &a.id,
            conn,
            input(
                "t2",
                "Write",
                &plan,
                if end.is_some() { "" } else { "content" },
                if end.is_some() { "" } else { "x" },
                end,
            ),
        );
    }
    let seen = drafts(&mut stream);
    assert_eq!(seen.last().unwrap().4, Some(DraftEnd::Dropped));
    assert!(f.core.artifacts(None, Some(&a.id)).unwrap().is_empty());
}

#[tokio::test]
async fn a_file_outside_the_artifacts_folder_is_not_drawn() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let (_, mut stream) = f.core.subscribe();
    let elsewhere = f._dir.path().join("notes.md");
    f.core.channel_frame(
        &a.id,
        conn,
        input("t1", "Write", &elsewhere, "content", "hi", None),
    );
    std::fs::write(&elsewhere, "hi").unwrap();
    f.core.channel_frame(
        &a.id,
        conn,
        input("t1", "Write", &elsewhere, "", "", Some(StepInputEnd::Done)),
    );
    assert!(drafts(&mut stream).is_empty());
    assert!(f.core.artifacts(None, Some(&a.id)).unwrap().is_empty());
    // A worker that is no longer the mate's is ignored.
    assert!(f
        .core
        .channel_frame(
            &a.id,
            conn + 1,
            input("t1", "Write", &elsewhere, "content", "x", None)
        )
        .is_none());
}

#[tokio::test]
async fn the_artifact_tool_draws_its_content_and_commits_what_it_published() {
    use base64::Engine;
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let (_, mut stream) = f.core.subscribe();
    let tool = "mcp__ttyl__artifact";
    let file = artifacts_of(&f.core, &a.id).join("table.csv");
    // The model names the file by its name, not a path.
    let by_name = |field: &str, append: &str, end| ChannelFrame::StepInput {
        req: 1,
        id: "t1".into(),
        tool: tool.into(),
        path: Some("table.csv".into()),
        field: field.into(),
        append: append.into(),
        end,
    };
    f.core
        .channel_frame(&a.id, conn, by_name("content", "a,b\n1,2\n", None));
    let seen = drafts(&mut stream);
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].3, "a,b\n1,2\n");

    // The tool publishes what it wrote, then its result comes.
    std::fs::write(&file, "a,b\n1,2\n").unwrap();
    let ack = f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::Artifact {
            req: 2,
            path: file.to_string_lossy().into_owned(),
            title: None,
            data_b64: base64::engine::general_purpose::STANDARD.encode("a,b\n1,2\n"),
        },
    );
    assert!(matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })));
    f.core
        .channel_frame(&a.id, conn, by_name("", "", Some(StepInputEnd::Done)));
    let list = f.core.artifacts(None, Some(&a.id)).unwrap();
    assert_eq!(
        (list.len(), list[0].latest, list[0].kind),
        (1, 1, ArtifactKind::Table)
    );
    let end = drafts(&mut stream);
    assert_eq!(end.last().unwrap().4, Some(DraftEnd::Committed));
    assert_eq!(end.last().unwrap().1.as_deref(), Some(list[0].id.as_str()));
}

#[cfg(unix)]
#[tokio::test]
async fn a_dotfile_or_a_link_in_the_folder_is_not_published_on_completion() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let (_, mut stream) = f.core.subscribe();
    let dir = artifacts_of(&f.core, &a.id);
    let secret = f._dir.path().join("secret.md");
    std::fs::write(&secret, "private").unwrap();
    let link = dir.join("link.md");
    std::os::unix::fs::symlink(&secret, &link).unwrap();
    let dot = dir.join(".scratch.md");
    std::fs::write(&dot, "scratch").unwrap();
    for (id, path) in [("t1", &link), ("t2", &dot)] {
        f.core
            .channel_frame(&a.id, conn, input(id, "Write", path, "content", "x", None));
        f.core.channel_frame(
            &a.id,
            conn,
            input(id, "Write", path, "", "", Some(StepInputEnd::Done)),
        );
    }
    assert!(f.core.artifacts(None, Some(&a.id)).unwrap().is_empty());
    let seen = drafts(&mut stream);
    assert!(seen.iter().all(|s| s.0 != "t2"), "a dotfile is never drawn");
}

/// The step cards (#840): the text of an edit streams to the app as
/// `StepInput`, up to a cap per field, for any file, artifact or not.
#[tokio::test]
async fn an_edits_text_streams_to_its_step_card_up_to_the_cap() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let (_, mut stream) = f.core.subscribe();
    let file = Path::new("/not/ours/main.rs");
    let send = |field: &str, append: &str| {
        f.core
            .channel_frame(&a.id, conn, input("t9", "Edit", file, field, append, None));
    };
    send("path", "/not/ours/main.rs");
    send("old_string", "fn a() {}");
    send("new_string", &"x".repeat(10 * 1024));
    send("new_string", &"y".repeat(10 * 1024));
    send("new_string", "never");
    let mut seen: Vec<(String, usize)> = Vec::new();
    while let Ok(ev) = stream.try_recv() {
        if let StreamEvent::StepInput {
            id, field, append, ..
        } = ev
        {
            assert_eq!(id, "t9");
            seen.push((field, append.chars().count()));
        }
    }
    assert_eq!(seen[0], ("old_string".into(), 9));
    let new: usize = seen
        .iter()
        .filter(|s| s.0 == "new_string")
        .map(|s| s.1)
        .sum();
    assert_eq!(new, 16 * 1024, "cut at the cap, later text dropped");
}

/// An edit step's change is capped by ttyld whatever the worker sent.
#[tokio::test]
async fn an_edit_step_keeps_its_change_within_the_caps() {
    use ttyl_api::api::{EditPair, StepEdit, StepStatus, SubagentEntry, SubagentEntryKind};
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let step = SubagentEntry {
        kind: SubagentEntryKind::Tool,
        text: "Edit a.rs".into(),
        at: 1,
        id: Some("t1".into()),
        status: Some(StepStatus::Running),
        exit_code: None,
        ended_at: None,
        tool_kind: None,
        input: None,
        output: None,
        edit: Some(StepEdit {
            write: false,
            edits: (0..20)
                .map(|_| EditPair {
                    old: "o".repeat(9000),
                    new: "n".into(),
                })
                .collect(),
            cut: false,
        }),
    };
    f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::Activity {
            queued_at: None,
            req: 1,
            turn: "m_1".into(),
            entries: vec![step],
            updates: vec![],
            draft: None,
            plan: None,
            done: false,
        },
    );
    let e = f.core.turns(&a.id).unwrap()[0].entries[0]
        .edit
        .clone()
        .unwrap();
    assert!(e.cut);
    assert!(e.edits.len() <= 8);
    let total: usize = e.edits.iter().map(|p| p.old.len() + p.new.len()).sum();
    assert!(total <= 16000, "{total}");
}
