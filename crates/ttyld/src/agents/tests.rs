use std::path::{Path, PathBuf};

use super::*;

#[test]
fn models_name_their_agent() {
    for ok in [
        "opus",
        "claude-sonnet-4-5",
        "codex",
        "codex/gpt-5.5",
        "gemini/gemini-2.5-pro",
        "opencode/anthropic:claude",
        "opencode/opencode/claude-opus-5-5",
        "cursor/claude-opus-5[thinking=true,context=300k,effort=high,fast=false]",
    ] {
        assert!(check_model(ok).is_ok(), "{ok}");
    }
    for bad in [
        "",
        "Opus",
        "nope/gpt",
        "claude/opus",
        "codex/",
        "codex/a b",
        "codex/-x",
        "/x",
        "opus=1",
    ] {
        assert!(check_model(bad).is_err(), "{bad}");
    }
    assert!(other_agent(Some("codex/gpt-5.5")) && other_agent(Some("gemini")));
    assert!(!other_agent(Some("opus")) && !other_agent(None));
}

#[test]
fn an_agent_this_mac_lacks_offers_the_table() {
    let dir = tempfile::tempdir().unwrap();
    let c = Catalog::new(
        dir.path(),
        vec![dir.path().join("bin")],
        "/nonexistent/claude".into(),
        true,
        Vec::new(),
    );
    let l = c.list();
    assert_eq!(l.len(), AGENTS.len());
    assert!(l.iter().all(|a| !a.installed));
    let claude = &l[0];
    assert!(claude.effort);
    assert_eq!(claude.models[0].id, None);
    assert_eq!(claude.models[1].id.as_deref(), Some("opus"));
    // A quick call on Claude or Codex saves nothing; every ACP agent keeps
    // a session per call (docs/PROJECTS-PHASE-4.md, 4.2).
    let keep: Vec<&str> = l
        .iter()
        .filter(|a| a.keeps_history)
        .map(|a| a.id.as_str())
        .collect();
    assert_eq!(
        keep,
        [
            "antigravity",
            "gemini",
            "opencode",
            "cursor",
            "grok",
            "copilot",
            "goose",
            "qwen",
            "kimi"
        ]
    );
    for a in &l {
        assert!(!a.models.is_empty(), "{}", a.id);
        for m in a.models.iter().filter_map(|m| m.id.as_deref()) {
            assert!(check_model(m).is_ok(), "{m}");
            assert_eq!(agent_of(Some(m)).id, a.id, "{m}");
        }
    }
}

#[test]
fn what_an_agent_says_becomes_mate_models() {
    let said = |ids: &[&str]| -> Vec<Offer> {
        ids.iter()
            .map(|id| Offer {
                id: (*id).into(),
                label: id.to_uppercase(),
                hint: String::new(),
            })
            .collect()
    };
    let ids = |a: &str, s: &[&str]| -> Vec<Option<String>> {
        offered(by_id(a).unwrap(), &said(s))
            .into_iter()
            .map(|m| m.id)
            .collect()
    };
    // Claude's own `default` is the profile's model; its ids are bare.
    assert_eq!(
        ids("claude", &["default", "opus", "claude-opus-4-8"]),
        [None, Some("opus".into()), Some("claude-opus-4-8".into())]
    );
    // Other agents' models are under their name, after their default; one
    // a mate couldn't be set to is left out.
    assert_eq!(
        ids("opencode", &["opencode/big-pickle", "bad id"]),
        [
            Some("opencode".into()),
            Some("opencode/opencode/big-pickle".into())
        ]
    );
    // Nothing said: the table.
    assert_eq!(ids("codex", &[]), [Some("codex".into())]);
}

#[test]
fn every_rated_model_is_a_mate_model_rated_one_to_five() {
    for (i, &(id, speed, intelligence)) in METERS.iter().enumerate() {
        assert!(check_model(id).is_ok(), "{id}");
        assert!((1..=5).contains(&speed), "{id} speed {speed}");
        assert!(
            (1..=5).contains(&intelligence),
            "{id} intelligence {intelligence}"
        );
        assert!(METERS[..i].iter().all(|m| m.0 != id), "{id} twice");
    }
}

#[test]
fn the_models_ttyl_knows_carry_meters_wherever_they_come_from() {
    let said = |ids: &[&str]| -> Vec<Offer> {
        ids.iter()
            .map(|id| Offer {
                id: (*id).into(),
                label: (*id).into(),
                hint: String::new(),
            })
            .collect()
    };
    let meters = |a: &str, s: &[&str]| -> Vec<(Option<String>, Option<u8>, Option<u8>)> {
        offered(by_id(a).unwrap(), &said(s))
            .into_iter()
            .map(|m| (m.id, m.speed, m.intelligence))
            .collect()
    };
    let rated = |id: &str, s, i| (Some(id.to_owned()), Some(s), Some(i));
    let bare = |id: Option<&str>| (id.map(str::to_owned), None, None);
    // The table, when Claude said nothing: the profile's model is unknown.
    assert_eq!(
        meters("claude", &[]),
        [
            bare(None),
            rated("opus", 3, 4),
            rated("sonnet", 4, 3),
            rated("haiku", 5, 2)
        ]
    );
    // What Claude said: its aliases are known, a pinned model isn't.
    assert_eq!(
        meters("claude", &["default", "fable", "claude-opus-4-8"]),
        [
            bare(None),
            rated("fable", 2, 5),
            bare(Some("claude-opus-4-8"))
        ]
    );
    // Codex's default is whatever it is set to; the models it names are known.
    assert_eq!(
        meters("codex", &["gpt-5.5", "gpt-5.5-codex-mini", "gpt-x"]),
        [
            bare(Some("codex")),
            rated("codex/gpt-5.5", 3, 4),
            rated("codex/gpt-5.5-codex-mini", 5, 2),
            bare(Some("codex/gpt-x"))
        ]
    );
    // An ACP agent's models show none, even one named like a known model.
    assert_eq!(
        meters("cursor", &["opus"]),
        [bare(Some("cursor")), bare(Some("cursor/opus"))]
    );
}

#[test]
fn reads_each_agents_answer() {
    let tabbed = "gemini-4-neon-high\tGemini 4 Neon (High)\nnot a model\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\n";
    let t = parse(Format::Tabbed, tabbed);
    assert_eq!(t.len(), 2);
    assert_eq!(
        (t[0].id.as_str(), t[0].label.as_str()),
        ("gemini-4-neon-high", "Gemini 4 Neon (High)")
    );

    let gemini = r#"[{"modelId":"auto","displayName":"Auto","description":"Let Gemini CLI decide"},
        {"id":"gemini-2.5-pro","name":"gemini-2.5-pro","displayName":"gemini-2.5-pro","description":""}]"#;
    let g = parse(Format::GeminiJson, gemini);
    assert_eq!(
        g.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
        ["auto", "gemini-2.5-pro"]
    );
    assert_eq!(g[0].hint, "Let Gemini CLI decide");

    let opencode = "opencode/big-pickle\n{\n  \"id\": \"big-pickle\",\n  \"name\": \"Big Pickle\",\n  \"limit\": {\n    \"context\": 1\n  }\n}\nopencode/gpt-5\n{\n  \"name\": \"GPT-5\"\n}\nanthropic/claude-x\n";
    let o = parse(Format::OpenCode, opencode);
    assert_eq!(
        o.iter()
            .map(|m| (m.id.as_str(), m.label.as_str(), m.hint.as_str()))
            .collect::<Vec<_>>(),
        [
            ("opencode/big-pickle", "Big Pickle", "opencode"),
            ("opencode/gpt-5", "GPT-5", "opencode"),
            ("anthropic/claude-x", "anthropic/claude-x", "anthropic"),
        ]
    );

    let claude = json!({"models": [
        {"value": "default", "displayName": "Default (recommended)", "description": "Opus 5.5"},
        {"value": "opus", "displayName": "Opus 5.5", "description": "Best for everyday, complex tasks"},
    ]});
    assert_eq!(claude_models(&claude)[1].label, "Opus 5.5");

    let codex = json!({"data": [
        {"id": "gpt-5.5", "model": "gpt-5.5", "displayName": "GPT-5.5", "description": "Latest", "isDefault": true},
        {"id": "x", "displayName": "X"},
    ], "nextCursor": null});
    assert_eq!(
        codex_models(&codex)
            .iter()
            .map(|m| m.id.as_str())
            .collect::<Vec<_>>(),
        ["gpt-5.5", "x"]
    );

    let acp = json!({"sessionId": "s", "models": {"currentModelId": "a", "availableModels": [
        {"modelId": "default[]", "name": "Auto"},
        {"modelId": "claude-opus-5-5[context=300k,effort=medium,fast=false]", "name": "claude-opus-5-5"},
    ]}});
    assert_eq!(acp_models(&acp)[1].label, "claude-opus-5-5");
    assert!(acp_models(&json!({"sessionId": "s"})).is_empty());
}

#[cfg(unix)]
fn script(dir: &Path, name: &str, body: &str) {
    use std::os::unix::fs::PermissionsExt;
    let p = dir.join(name);
    std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
}

#[cfg(unix)]
async fn settled(c: &Catalog) {
    for _ in 0..200 {
        if !c.lock().asking {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("still asking");
}

#[tokio::test]
#[cfg(unix)]
async fn asks_installed_agents_and_remembers() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    // A list command, an ACP server, and one that fails.
    script(
        &bin,
        "agy",
        r"printf 'neon-high\tNeon (High)\nneon-low\tNeon (Low)\n'",
    );
    script(
        &bin,
        "cursor-agent",
        r#"while IFS= read -r line; do
  case "$line" in
    *'"initialize"'*) echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{}}}' ;;
    *'"session/new"'*) echo '{"jsonrpc":"2.0","method":"session/update","params":{}}'
      echo '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s1","models":{"currentModelId":"fast","availableModels":[{"modelId":"fast","name":"Fast"},{"modelId":"deep[effort=high]","name":"Deep"}]}}}' ;;
  esac
done"#,
    );
    script(&bin, "gemini", "exit 3");
    // An ACP server whose `initialize` offers a session list.
    script(
        &bin,
        "copilot",
        r#"while IFS= read -r line; do
  case "$line" in
    *'"initialize"'*) echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"sessionCapabilities":{"list":{}}}}}' ;;
    *'"session/new"'*) echo '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s1"}}' ;;
  esac
done"#,
    );
    let data = dir.path().join("data");
    std::fs::create_dir_all(&data).unwrap();
    let c = Catalog::new(
        &data,
        vec![bin.clone()],
        "/nonexistent/claude".into(),
        true,
        Vec::new(),
    );
    c.refresh();
    settled(&c).await;

    let models = |l: &[AgentView], id: &str| -> Vec<String> {
        let a = l.iter().find(|a| a.id == id).unwrap();
        assert!(a.installed, "{id}");
        a.models
            .iter()
            .map(|m| m.id.clone().unwrap_or_default())
            .collect()
    };
    let l = c.list();
    assert_eq!(
        models(&l, "antigravity"),
        [
            "antigravity",
            "antigravity/neon-high",
            "antigravity/neon-low"
        ]
    );
    assert_eq!(
        models(&l, "cursor"),
        ["cursor", "cursor/fast", "cursor/deep[effort=high]"]
    );
    assert_eq!(models(&l, "gemini"), ["gemini"]);
    // The ACP asks' `initialize` says who lists sessions: Cursor's didn't
    // offer it. Antigravity, asked by command, hasn't said. Gemini CLI is
    // read from its files.
    assert_eq!(listers(&c), ["antigravity", "copilot"]);

    // The answers outlive ttyld, and fresh ones aren't asked again.
    let again = Catalog::new(
        &data,
        vec![bin],
        "/nonexistent/claude".into(),
        true,
        Vec::new(),
    );
    assert_eq!(again.list(), l);
    assert_eq!(listers(&again), ["antigravity", "copilot"]);
    again.refresh();
    assert!(!again.lock().asking);
}

#[cfg(unix)]
fn listers(c: &Catalog) -> Vec<&'static str> {
    c.listers().into_iter().map(|(a, _)| a.id).collect()
}

#[tokio::test]
#[cfg(unix)]
async fn with_asking_off_the_scans_helper_says_who_lists() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    for name in ["agy", "cursor-agent", "gemini"] {
        script(&bin, name, "exit 3");
    }
    let c = Catalog::new(
        dir.path(),
        vec![bin.clone()],
        "/nonexistent/claude".into(),
        false,
        Vec::new(),
    );
    c.refresh();
    settled(&c).await;
    // Unknown until a helper starts them, and Gemini CLI never.
    assert_eq!(listers(&c), ["antigravity", "cursor"]);

    let (_, stamp) = c
        .listers()
        .into_iter()
        .find(|(a, _)| a.id == "cursor")
        .unwrap();
    c.learn_lists("cursor", &stamp, false);
    assert_eq!(listers(&c), ["antigravity"]);
    // Kept across a restart, with the table's models still offered.
    let again = Catalog::new(
        dir.path(),
        vec![bin.clone()],
        "/nonexistent/claude".into(),
        false,
        Vec::new(),
    );
    assert_eq!(listers(&again), ["antigravity"]);
    let cursor = again.list().into_iter().find(|a| a.id == "cursor").unwrap();
    assert_eq!(cursor.models.len(), 1);
    // A new version of the program is asked again.
    std::fs::File::options()
        .write(true)
        .open(bin.join("cursor-agent"))
        .unwrap()
        .set_modified(std::time::SystemTime::now() + Duration::from_secs(60))
        .unwrap();
    assert_eq!(listers(&again), ["antigravity", "cursor"]);
}

#[tokio::test]
#[cfg(unix)]
async fn asking_off_starts_no_agent() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let ran = dir.path().join("ran");
    let body = format!("touch '{}'\nprintf 'neon\\tNeon\\n'", ran.display());
    script(&bin, "agy", &body);
    let c = Catalog::new(
        dir.path(),
        vec![bin],
        "/nonexistent/claude".into(),
        false,
        Vec::new(),
    );
    c.refresh();
    settled(&c).await;
    assert!(!ran.exists(), "the agent ran");
    assert!(!dir.path().join("agents").exists());
    let agy = c
        .list()
        .into_iter()
        .find(|a| a.id == "antigravity")
        .unwrap();
    assert!(agy.installed);
    let ids: Vec<_> = agy.models.into_iter().map(|m| m.id).collect();
    assert_eq!(ids, [Some("antigravity".to_owned())]);
}

/// An absolute path on this OS. A leading slash is absolute on Unix and
/// not on Windows, so the fixture has to use a drive prefix there.
fn rooted(suffix: &str) -> PathBuf {
    let suffix = suffix.trim_start_matches('/');
    if cfg!(windows) {
        PathBuf::from(r"C:\").join(suffix)
    } else {
        Path::new("/").join(suffix)
    }
}

#[test]
fn family_home_uses_the_override_then_xdg_then_the_directory() {
    let home = rooted("Users/o");
    let xdg = rooted("xdg");
    let custom = rooted("custom");
    let grok_home = rooted("g");
    let cursor = super::family_source("cursor").unwrap();
    let grok = super::family_source("grok").unwrap();
    let at = |source, key: &str, value: &Path| {
        super::family_home(source, &home, |k| {
            (k == key).then(|| value.to_owned().into())
        })
    };
    assert_eq!(
        super::family_home(cursor, &home, |_| None),
        home.join(".cursor")
    );
    assert_eq!(at(cursor, "XDG_CONFIG_HOME", &xdg), xdg.join("cursor"));
    assert_eq!(at(cursor, "CURSOR_CONFIG_DIR", &custom), custom);
    // A relative override is not a home.
    assert_eq!(
        at(cursor, "CURSOR_CONFIG_DIR", Path::new("rel")),
        home.join(".cursor")
    );
    assert_eq!(
        super::family_home(grok, &home, |_| None),
        home.join(".grok")
    );
    assert_eq!(at(grok, "XDG_CONFIG_HOME", &xdg), home.join(".grok"));
    assert_eq!(at(grok, "GROK_HOME", &grok_home), grok_home);
    assert_eq!(
        super::CURSOR_FAMILY[0].session_roots,
        ["acp-sessions", "chats"]
    );
    assert_eq!(
        super::CURSOR_FAMILY[1].session_roots,
        ["agent-host-daemon/sessions", "acp-sessions", "chats"]
    );
    for source in super::CURSOR_FAMILY {
        let agent = super::by_id(source.id).unwrap();
        assert_eq!(agent.command, source.command);
        assert_eq!(agent.label, source.label);
    }
}

#[test]
#[cfg(unix)]
fn cursor_or_grok_connects_to_whichever_binary_is_present() {
    let installed = |names: &[&str]| {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        for name in names {
            script(&bin, name, "exit 0");
        }
        let catalog = Catalog::new(
            dir.path(),
            vec![bin],
            "/nonexistent/claude".into(),
            false,
            Vec::new(),
        );
        catalog
            .list()
            .into_iter()
            .filter(|a| a.installed)
            .map(|a| a.id)
            .collect::<Vec<_>>()
    };
    assert_eq!(installed(&["cursor-agent"]), ["cursor"]);
    assert_eq!(installed(&["grok"]), ["grok"]);
    assert_eq!(installed(&["cursor-agent", "grok"]), ["cursor", "grok"]);
}
