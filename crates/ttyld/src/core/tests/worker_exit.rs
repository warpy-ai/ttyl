//! A mate's worker that dies leaves how it ended and its last stderr lines
//! in the audit log (issue #468).

use super::*;
use crate::engine::{CommandEngine, ModeEngine};

/// A core whose mates all run `script`, the way ttyld runs the SDK worker:
/// a Claude mate in one engine, Codex and ACP mates in the other.
fn running(script: &str) -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let sh = || -> Box<dyn Engine> {
        Box::new(CommandEngine::new(
            "/bin/sh".into(),
            vec!["-c".into(), script.into()],
        ))
    };
    let core = Core::new(
        Config {
            data_dir: dir.path().join("data"),
            profiles_dir: dir.path().join("profiles"),
            memory_dir: dir.path().join("memory"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        Arc::new(ModeEngine::new(sh(), sh())),
        crate::db::open_memory().unwrap(),
    )
    .unwrap();
    core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
    core.set_secrets(Arc::new(crate::secrets::MemoryStore::default()));
    Fixture { core, _dir: dir }
}

fn started(f: &Fixture, model: Option<&str>) -> String {
    let id = f
        .core
        .create(CreateMate {
            model: model.map(Into::into),
            ..Default::default()
        })
        .unwrap()
        .id;
    f.core.wait_started(&id, Duration::from_secs(10));
    id
}

/// What the audit log says about the mate's session ending, once the
/// watchdog has noticed.
fn death(f: &Fixture, id: &str) -> String {
    for _ in 0..250 {
        f.core.tick();
        let sql = format!(
            "SELECT detail FROM audit_log WHERE kind = 'session_error' AND mate_id = '{id}'"
        );
        if let Some(detail) = table(&f.core.lock().db, &sql).into_iter().next() {
            return detail;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    panic!("{id}'s session ended but nothing was audited");
}

#[tokio::test]
async fn a_crashed_worker_leaves_its_exit_code_and_last_stderr_for_every_agent() {
    let f = running(r#"echo "${TTYL_MODEL:-claude} up" >&2; echo "Error: boom" >&2; exit 3"#);
    for model in [None, Some("codex"), Some("gemini/gemini-3.5-flash-lite")] {
        let id = started(&f, model);
        assert_eq!(
            death(&f, &id),
            format!(
                "exit status: 3\n{} up\nError: boom",
                model.unwrap_or("claude")
            )
        );
    }
}

#[tokio::test]
async fn a_killed_worker_leaves_the_signal_and_what_it_said_before() {
    let tmp = tempfile::tempdir().unwrap();
    let ready = tmp.path().join("ready");
    let f = running(&format!(
        "echo listening >&2; touch '{}'; exec sleep 30",
        ready.display()
    ));
    let id = started(&f, None);
    for _ in 0..250 {
        if ready.exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let pid = f.core.engine.pid(&id).unwrap();
    let killed = std::process::Command::new("kill")
        .args(["-KILL", &pid.to_string()])
        .status()
        .unwrap();
    assert!(killed.success());
    assert_eq!(death(&f, &id), "signal: 9 (SIGKILL)\nlistening");
}

fn say(f: &Fixture, id: &str, text: &str) {
    f.core
        .send(SendMessage {
            targets: Targets {
                ids: vec![id.into()],
                ..Default::default()
            },
            text: text.into(),
            new_name: None,
            new_workspace: None,
            new_model: None,
            attachments: Vec::new(),
            steer: false,
            at_reset: false,
            via: None,
            route: None,
            backlog: None,
            idempotency_key: None,
            tone: None,
        })
        .unwrap();
}

/// A message to a mate whose worker went away starts it again, for every
/// agent, instead of waiting in the queue for an owner's restart.
#[tokio::test]
async fn a_message_to_a_mate_whose_worker_died_starts_it_again() {
    let tmp = tempfile::tempdir().unwrap();
    let starts = tmp.path().join("starts");
    let f = running(&format!("echo up >> '{}'; exit 3", starts.display()));
    let count = || {
        std::fs::read_to_string(&starts)
            .map(|s| s.lines().count())
            .unwrap_or(0)
    };
    for model in [None, Some("codex"), Some("gemini/gemini-3.5-flash-lite")] {
        let id = started(&f, model);
        death(&f, &id);
        let before = count();
        // Noticed dead: nothing runs until a message comes.
        assert!(f.core.lock().live[&id].session_dead.is_some());
        say(&f, &id, "are you there?");
        for _ in 0..250 {
            if count() > before {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(count() > before, "no new worker for {model:?}");
        let revived = table(
            &f.core.lock().db,
            &format!(
                "SELECT detail FROM audit_log WHERE kind = 'mate_revive' AND mate_id = '{id}'"
            ),
        );
        assert_eq!(revived.len(), 1, "{model:?}");
    }
}
