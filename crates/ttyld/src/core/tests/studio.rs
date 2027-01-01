use super::*;
use std::fs;
use ttyl_api::api::StudioView;

const ARROW: &str = r#"{
  "name": "ArrowHero",
  "items": [
    {"id": "volt", "name": "Volt", "path": "game/volt.png", "note": "Fast kicks"},
    {"path": "docs/league.md"},
    {"id": "fight", "name": "Fight screen", "kind": "screen", "path": "docs/fight.png"}
  ],
  "commands": [{"name": "Check", "run": "cd game && sh check.sh"}]
}"#;

/// A studio folder with one game that has a file, one whose file is broken, and one without.
fn studio(f: &Fixture) -> std::path::PathBuf {
    let root = f._dir.path().join("games");
    for dir in ["arrow/game", "arrow/docs", "broken", "plain"] {
        fs::create_dir_all(root.join(dir)).unwrap();
    }
    fs::write(root.join("arrow/studio.json"), ARROW).unwrap();
    fs::write(root.join("arrow/game/volt.png"), [0x89]).unwrap();
    fs::write(root.join("arrow/docs/league.md"), "# League").unwrap();
    fs::write(root.join("broken/studio.json"), "{\"items\": 3}").unwrap();
    fs::write(root.join("plain/new.png"), [0x89]).unwrap();
    f.core
        .put_workspace(
            1,
            PutWorkspace {
                dirs: Some(vec![root.display().to_string()]),
                worktrees: Some(false),
                ..Default::default()
            },
        )
        .unwrap();
    root
}

#[tokio::test]
async fn studio_lists_each_game_for_a_mate_and_for_the_workspace() {
    let f = fixture();
    let root = studio(&f);
    let mate = new(&f.core);
    for uri in [
        "/v1/workspaces/1/studio".to_owned(),
        format!("/v1/mates/{}/studio", mate.id),
    ] {
        let view: StudioView = api_json(&f.core, &uri).await;
        let [arrow, broken] = &view.games[..] else {
            panic!("{uri}: {view:?}")
        };
        assert_eq!(arrow.name, "ArrowHero");
        assert_eq!(arrow.path, "games/arrow");
        assert_eq!(
            arrow.abs.as_deref(),
            root.join("arrow").canonicalize().unwrap().to_str()
        );
        let items: Vec<_> = arrow
            .items
            .iter()
            .map(|i| {
                (
                    i.id.as_str(),
                    i.name.as_str(),
                    i.kind.as_str(),
                    i.path.as_str(),
                )
            })
            .collect();
        assert_eq!(
            items,
            [
                ("volt", "Volt", "art", "games/arrow/game/volt.png"),
                ("league", "league", "doc", "games/arrow/docs/league.md"),
                (
                    "fight",
                    "Fight screen",
                    "screen",
                    "games/arrow/docs/fight.png"
                ),
            ]
        );
        assert_eq!(arrow.commands[0].run, "cd game && sh check.sh");
        assert_eq!(broken.name, "broken");
        assert!(broken.items.is_empty());
        assert!(broken.problem.as_deref().unwrap().contains("studio.json"));
    }
}

#[tokio::test]
async fn a_mate_opens_an_item_in_its_studio_tab() {
    let f = fixture();
    let root = studio(&f);
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let (_, mut stream) = f.core.subscribe();
    let ask = |open: Option<&str>| {
        f.core.channel_frame(
            &a.id,
            conn,
            ChannelFrame::Studio {
                req: 1,
                open: open.map(Into::into),
                note: Some(" The hit lands later ".into()),
            },
        )
    };

    let Some(DaemonFrame::Answer { text, .. }) = ask(None) else {
        panic!("expected the list")
    };
    assert!(text.contains("- volt · Volt · art"), "{text}");
    assert!(text.contains("- command Check: cd game"), "{text}");
    assert!(text.contains("can't be read"), "{text}");

    // By id, name, a path in the game, a path in the folder no file lists (and
    // with the platform's own separator), and one on disk.
    let abs = root.join("plain").join("new.png");
    let native = Path::new("plain").join("new.png");
    for want in [
        "volt",
        "VOLT",
        "game/volt.png",
        "plain/new.png",
        native.to_str().unwrap(),
        abs.to_str().unwrap(),
    ] {
        let out = ask(Some(want));
        assert!(
            matches!(out, Some(DaemonFrame::Answer { .. })),
            "{want}: {out:?}"
        );
    }
    // Nothing by that name, a listed file that is not there, and one outside the folders.
    for want in ["nobody", "fight", "../secret.png", "/etc/hosts"] {
        let out = ask(Some(want));
        assert!(
            matches!(out, Some(DaemonFrame::Ack { ok: false, .. })),
            "{want}: {out:?}"
        );
    }

    let mut opened = Vec::new();
    let mut boxes = 0;
    while let Ok(ev) = stream.try_recv() {
        match ev {
            StreamEvent::StudioOpen {
                mate_id,
                path,
                note,
            } => {
                assert_eq!(mate_id, a.id);
                assert_eq!(note.as_deref(), Some("The hit lands later"));
                opened.push(path);
            }
            StreamEvent::ShowBox { .. } => boxes += 1,
            _ => {}
        }
    }
    let volt = "games/arrow/game/volt.png";
    let new = "games/plain/new.png";
    assert_eq!(opened, [volt, volt, volt, new, new, new]);
    assert_eq!(boxes, 6);
}

#[tokio::test]
async fn without_a_game_the_tool_says_how_to_describe_one() {
    let f = fixture();
    let a = new(&f.core);
    let (conn, _rx) = connect(&f.core, &a.id);
    let out = f.core.channel_frame(
        &a.id,
        conn,
        ChannelFrame::Studio {
            req: 1,
            open: None,
            note: None,
        },
    );
    let Some(DaemonFrame::Answer { text, .. }) = out else {
        panic!("expected an answer")
    };
    assert!(text.contains("\"commands\""), "{text}");
}
