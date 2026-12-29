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
            "copilot",
            "goose",
            "qwen",
            "kimi"
        ]
    );
    let no_router: Vec<&str> = l
        .iter()
        .filter(|a| !a.router)
        .map(|a| a.id.as_str())
        .collect();
    assert_eq!(no_router, ["antigravity"]);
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
        offered(
            by_id(a).unwrap(),
            (!s.is_empty()).then(|| said(s)).as_deref(),
        )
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
        offered(
            by_id(a).unwrap(),
            (!s.is_empty()).then(|| said(s)).as_deref(),
        )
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
    let tabbed =
        "gemini-4-neon-high\tGemini 4 Neon (High)\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\n";
    let t = parse(Format::Tabbed, tabbed).unwrap();
    assert_eq!(t.len(), 2);
    assert_eq!(
        (t[0].id.as_str(), t[0].label.as_str()),
        ("gemini-4-neon-high", "Gemini 4 Neon (High)")
    );

    let gemini = r#"[{"modelId":"auto","displayName":"Auto","description":"Let Gemini CLI decide"},
        {"id":"gemini-2.5-pro","name":"gemini-2.5-pro","displayName":"gemini-2.5-pro","description":""}]"#;
    let g = parse(Format::GeminiJson, gemini).unwrap();
    assert_eq!(
        g.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
        ["auto", "gemini-2.5-pro"]
    );
    assert_eq!(g[0].hint, "Let Gemini CLI decide");

    let opencode = "opencode/big-pickle\n{\n  \"id\": \"big-pickle\",\n  \"name\": \"Big Pickle\",\n  \"limit\": {\n    \"context\": 1\n  }\n}\nopencode/gpt-5\n{\n  \"name\": \"GPT-5\"\n}\nanthropic/claude-x\n";
    let o = parse(Format::OpenCode, opencode).unwrap();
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
    assert_eq!(claude_models(&claude).unwrap()[1].label, "Opus 5.5");

    let codex = json!({"data": [
        {"id": "gpt-5.5", "model": "gpt-5.5", "displayName": "GPT-5.5", "description": "Latest", "isDefault": true},
        {"id": "x", "displayName": "X"},
    ], "nextCursor": null});
    assert_eq!(
        codex_models(&codex)
            .unwrap()
            .iter()
            .map(|m| m.id.as_str())
            .collect::<Vec<_>>(),
        ["gpt-5.5", "x"]
    );

    let acp = json!({"sessionId": "s", "models": {"currentModelId": "a", "availableModels": [
        {"modelId": "default[]", "name": "Auto"},
        {"modelId": "claude-opus-5-5[context=300k,effort=medium,fast=false]", "name": "claude-opus-5-5"},
    ]}});
    assert_eq!(acp_models(&acp).unwrap()[1].label, "claude-opus-5-5");
    assert!(acp_models(&json!({"sessionId": "s"})).is_err());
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
        {
            let state = c.lock();
            if !state.scanning_installation && state.connections.values().all(|c| !c.probing) {
                return;
            }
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
      echo '{"jsonrpc":"2.0","id":3,"result":{"sessionId":"s1","models":{"currentModelId":"fast","availableModels":[{"modelId":"fast","name":"Fast"},{"modelId":"deep[effort=high]","name":"Deep"}]}}}' ;;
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
    *'"session/new"'*) echo '{"jsonrpc":"2.0","id":3,"result":{"sessionId":"s1"}}' ;;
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

    // Only executable capabilities outlive ttyld.
    let again = Catalog::new(
        &data,
        vec![bin],
        "/nonexistent/claude".into(),
        true,
        Vec::new(),
    );
    assert_eq!(models(&again.list(), "cursor"), ["cursor"]);
    assert_eq!(listers(&again), ["antigravity", "copilot"]);
    again.refresh();
    settled(&again).await;
    assert_eq!(models(&again.list(), "cursor"), models(&l, "cursor"));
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
    let grok = super::family_source("grok-build").unwrap();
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
    // Every home's sessions belong to the one Cursor agent; Grok Build is
    // no agent of its own.
    assert_eq!(
        super::by_id(super::FAMILY_AGENT).unwrap().command,
        "cursor-agent"
    );
    assert!(super::by_id("grok").is_none());
    assert!(super::by_id("grok-build").is_none());
}

#[test]
fn empty_catalogs_clear_rows_but_partial_catalogs_are_failures() {
    assert!(parse(Format::Tabbed, "one\tOne\ntruncated").is_err());
    assert!(parse(Format::OpenCode, "openai/one\n{").is_err());
    assert!(parse(Format::GeminiJson, r#"[{"name":"incomplete"}]"#).is_err());
    assert!(parse(Format::GeminiJson, "[]").unwrap().is_empty());
    assert!(claude_models(&json!({"models": []})).unwrap().is_empty());
    assert!(codex_models(&json!({"data": []})).unwrap().is_empty());
    assert!(acp_models(&json!({"models": {"availableModels": []}}))
        .unwrap()
        .is_empty());
    assert_eq!(offered(by_id("claude").unwrap(), Some(&[])).len(), 1);
}

#[test]
fn acp_options_decode_groups_and_ignore_unrelated_config() {
    let v = json!({"configOptions": [
        {"id":"mode", "category":"mode", "type":"select", "options":[]},
        {"id":"model", "category":"model", "type":"select", "options":[
            {"group":"fast","options":[{"value":"model-a", "name":"A"}]},
            {"value":"model-b","name":"B"}
        ]}
    ]});
    let models = acp_config_models(&v).unwrap().unwrap();
    assert_eq!(
        models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
        ["model-a", "model-b"]
    );
}

#[test]
fn a_new_generation_discards_old_answers_and_denials() {
    let mut c = Connection::default();
    let asked = || Asked {
        models: vec![],
        source: Source::Cli,
    };
    c.complete(0, 100, Ok(asked()), 7);
    assert_eq!(c.next_at, 100 + REFRESH_MS + 7);
    c.complete(0, 200, Err(RetryAfter(90_000).into()), 7);
    assert_eq!(c.next_at, 90_207);
    assert_eq!(c.success.as_ref().map(|(at, _)| *at), Some(100));
    c.unavailable.insert("gemini/one".into());
    c.probing = true;
    c.invalidate(Some(Account::Connected(vec!["new".into()])));
    assert!(c.probing);
    c.complete(0, 300, Ok(asked()), 7);
    assert!(!c.probing);
    assert!(c.success.is_none() && c.unavailable.is_empty());
    c.complete(1, 400, Ok(asked()), 7);
    assert_eq!(c.success.as_ref().map(|(at, _)| *at), Some(400));
}

#[test]
fn a_signed_out_agent_is_checked_again_within_a_minute() {
    let after = |account| {
        let mut c = Connection {
            account: Some(account),
            ..Default::default()
        };
        for _ in 0..12 {
            c.complete(0, 0, Err(anyhow!("no")), 0);
        }
        c.next_at
    };
    assert_eq!(after(Account::Disconnected), SIGNED_OUT_MS);
    assert_eq!(after(Account::Unknown), REFRESH_MS);
}

/// A failed turn's word holds nothing back, and lasts until the next turn.
#[test]
fn a_turn_that_failed_signed_out_asks_for_a_sign_in_until_the_next_one() {
    let dir = tempfile::tempdir().unwrap();
    let c = Catalog::new(dir.path(), vec![], "/no/claude".into(), false, vec![]);
    c.turn_signed_out("cursor", 0);
    assert!(c.needs_sign_in("cursor") && !c.needs_sign_in("codex"));
    assert_eq!(c.model_access(Some("cursor")), None);
    c.turn_started("cursor");
    assert!(!c.needs_sign_in("cursor"));

    c.turn_signed_out("cursor", 0);
    c.signed_in("cursor");
    assert!(!c.needs_sign_in("cursor"));
    // A turn from before the sign-in says nothing about it.
    c.turn_signed_out("cursor", 0);
    assert!(!c.needs_sign_in("cursor"));
}

/// An agent that names no account shows its sign-in by listing its models.
#[test]
fn an_agent_that_answers_is_signed_in_again() {
    let mut c = Connection {
        account: Some(Account::Disconnected),
        ..Default::default()
    };
    c.complete(0, 0, Err(anyhow!("no")), 0);
    assert!(c.account == Some(Account::Disconnected));
    let asked = Asked {
        models: vec![],
        source: Source::Cli,
    };
    c.complete(0, 0, Ok(asked), 0);
    assert!(c.account.is_none());
    // Its workers' agents started signed out: they start afresh.
    assert_eq!(c.generation, 1);
}

/// Killed right after its answer, Claude Code could lose the login it was
/// renewing, and with it every session on the machine.
#[tokio::test]
#[cfg(unix)]
async fn claude_ends_by_itself_after_it_is_asked() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let renewed = dir.path().join("renewed");
    // It still prints once asked to end: a closed pipe would stop it too.
    script(
        &bin,
        "claude",
        &format!(
            r#"case "$*" in
  "auth status") echo '{{"loggedIn":true,"email":"a"}}' ;;
  *) read -r line; echo '{{"type":"control_response","response":{{"request_id":"ttyl","response":{{"models":[{{"value":"sonnet","displayName":"Sonnet","description":""}}]}}}}}}'
    cat > /dev/null; sleep 0.3; echo '{{}}' || exit 1; : > '{}' ;;
esac"#,
            renewed.display()
        ),
    );
    let claude = bin.join("claude").to_string_lossy().into_owned();
    let c = Catalog::new(dir.path(), vec![bin], claude, true, Vec::new());
    c.refresh();
    settled(&c).await;
    assert_eq!(c.list()[0].catalog.status, Status::Fresh);
    for _ in 0..200 {
        if renewed.exists() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("it was killed before it was done");
}

/// A Codex that sends `notice` at `when` ("start" or "listing").
#[cfg(unix)]
async fn codex_status(when: &str, reason: &str) -> (Status, usize) {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path();
    let notice = format!(
        r#"echo '{{"method":"account/updated","params":{{"authMode":"chatgpt","planType":"pro","reason":{reason}}}}}'"#
    );
    let at = |w: &str| if w == when { notice.as_str() } else { ":" };
    let account = r#"{"account":{"type":"chatgpt","email":"a"},"requiresOpenaiAuth":true}"#;
    script(
        bin,
        "codex",
        &format!(
            r#"while IFS= read -r line; do
  case "$line" in
    *'"account/read"'*'"id":2'*|*'"id":2'*'"account/read"'*) {}; echo '{{"id":2,"result":{account}}}' ;;
    *'"account/read"'*) echo '{{"id":4,"result":{account}}}' ;;
    *'"initialize"'*) echo '{{"id":1,"result":{{}}}}' ;;
    *'"model/list"'*) {}; echo '{{"id":3,"result":{{"data":[{{"model":"one"}}],"nextCursor":null}}}}' ;;
  esac
done"#,
            at("start"),
            at("listing"),
        ),
    );
    let catalog = Catalog::new(bin, vec![bin.into()], "/no/claude".into(), true, vec![]);
    catalog.refresh();
    settled(&catalog).await;
    let codex = catalog
        .list()
        .into_iter()
        .find(|a| a.id == "codex")
        .unwrap();
    (codex.catalog.status, codex.models.len())
}

/// Codex announces its own account at every start. Taking that for a
/// switch threw away each listing, so its models never showed.
#[tokio::test]
#[cfg(unix)]
async fn codex_announcing_its_account_is_not_a_switch() {
    let ready = r#""workspaceRoutingReady""#;
    assert_eq!(codex_status("start", ready).await, (Status::Fresh, 2));
    assert_eq!(codex_status("listing", ready).await, (Status::Fresh, 2));
    // Any update the first read already answers for.
    assert_eq!(codex_status("start", "null").await, (Status::Fresh, 2));
    // A login that changes while the models are read.
    assert_eq!(codex_status("listing", "null").await, (Status::Unknown, 1));
}

/// OpenCode 2 dropped `--verbose`.
#[tokio::test]
#[cfg(unix)]
async fn opencode_lists_its_models_with_or_without_verbose() {
    for (accepts, label) in [
        ("--verbose", "Big Pickle"),
        ("--standalone", "opencode/big"),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path();
        let details = if accepts == "--verbose" {
            r#"printf '{\n  "name": "Big Pickle"\n}\n'"#
        } else {
            ":"
        };
        script(
            bin,
            "opencode",
            &format!(r#"[ "$2" = {accepts} ] || exit 1; echo opencode/big; {details}"#),
        );
        let catalog = Catalog::new(bin, vec![bin.into()], "/no/claude".into(), true, vec![]);
        catalog.refresh();
        settled(&catalog).await;
        let list = catalog.list();
        let opencode = list.iter().find(|a| a.id == "opencode").unwrap();
        assert_eq!(opencode.catalog.status, Status::Fresh, "{accepts}");
        assert_eq!(
            opencode.models[1].id.as_deref(),
            Some("opencode/opencode/big")
        );
        assert_eq!(opencode.models[1].label, label);
    }
}

#[tokio::test]
#[cfg(unix)]
async fn codex_commits_a_complete_paginated_listing_and_observes_account_changes() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path();
    let account = bin.join("account-name");
    std::fs::write(&account, "first").unwrap();
    let program = format!(
        r#"
while IFS= read -r line; do
  case "$line" in
    *'"account/read"'*)
      IFS= read -r account < '{}' || true
      case "$line" in *'"id":2'*) id=2 ;; *) id=4 ;; esac
      printf '{{"id":%s,"result":{{"account":{{"type":"chatgpt","email":"%s"}},"requiresOpenaiAuth":true}}}}\n' "$id" "$account" ;;
    *'"initialize"'*) echo '{{"id":1,"result":{{}}}}' ;;
    *'"model/list"'*'"cursor":null'*) echo '{{"id":3,"result":{{"data":[{{"model":"one"}}],"nextCursor":"page2"}}}}' ;;
    *'"model/list"'*'"cursor":"page2"'*) echo '{{"id":3,"result":{{"data":[{{"model":"two"}}],"nextCursor":null}}}}' ;;
  esac
done"#,
        account.display()
    );
    script(bin, "codex", &program);
    let catalog = Catalog::new(bin, vec![bin.into()], "/no/claude".into(), true, vec![]);
    catalog.refresh();
    settled(&catalog).await;
    let list = || {
        catalog
            .list()
            .into_iter()
            .find(|a| a.id == "codex")
            .unwrap()
    };
    let first = list();
    assert_eq!(first.catalog.status, Status::Fresh);
    assert_eq!(first.catalog.source, Source::CodexModelList);
    assert!(first.catalog.account_known);
    assert_eq!(
        first
            .models
            .iter()
            .filter_map(|m| m.id.as_deref())
            .collect::<Vec<_>>(),
        ["codex", "codex/one", "codex/two"]
    );

    let old = catalog.generation("codex");
    catalog.deny_model(old, "codex/two");
    assert!(catalog.model_access(Some("codex/two")).is_some());
    std::fs::write(&account, "second").unwrap();
    {
        let mut state = catalog.lock();
        state.checking_installation = 0;
        state.connections.get_mut("codex").unwrap().next_at = 0;
    }
    catalog.refresh();
    settled(&catalog).await;
    assert!(catalog.generation("codex") > old);
    assert!(catalog.model_access(Some("codex/two")).is_none());
    catalog.deny_model(old, "codex/two");
    assert!(list().catalog.unavailable_models.is_empty());
}
