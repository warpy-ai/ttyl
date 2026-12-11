//! The consolidation pass (docs/PROJECTS-PHASE-3.md, 3.6).

use super::*;
use crate::core::consolidate::{PASS_EVERY_MS, RUNNING_MS, STAGING};
use std::collections::BTreeMap;
use std::time::{Duration, SystemTime};
use ttyl_api::api::{MemoryChangeKind, MemoryPassAction, MemoryPassState, MemoryPassView};
use ttyl_api::channel::RecallScope;

const DAY: Duration = Duration::from_secs(86_400);

fn memory(f: &Fixture, n: u32) -> PathBuf {
    f.core.cfg.memory_dir.join(format!("projects/{n}/memory"))
}

fn copy(f: &Fixture, n: u32) -> PathBuf {
    f.core
        .cfg
        .memory_dir
        .join(format!("projects/{n}/{STAGING}"))
}

/// Writes subject `file` in workspace `n`'s memory, last changed `age` ago.
fn subject(f: &Fixture, n: u32, file: &str, text: &str, age: Duration) {
    let dir = memory(f, n);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(file), text).unwrap();
    std::fs::File::options()
        .write(true)
        .open(dir.join(file))
        .unwrap()
        .set_modified(SystemTime::now() - age)
        .unwrap();
}

/// Every subject file in a folder, by name, with its text.
fn files(dir: &Path) -> BTreeMap<String, String> {
    std::fs::read_dir(dir)
        .unwrap()
        .flatten()
        .map(|e| {
            (
                e.file_name().into_string().unwrap(),
                std::fs::read_to_string(e.path()).unwrap(),
            )
        })
        .filter(|(n, _)| n.ends_with(".md") && !n.starts_with('.'))
        .collect()
}

/// A lead in workspace 2, connected, with three subjects a month old:
/// two that say the same thing and one nobody needs.
fn project(f: &Fixture) -> (MateView, u64, mpsc::UnboundedReceiver<DaemonFrame>) {
    let lead = in_ws(&f.core, "pm", None, 2);
    f.core.wait_started(&lead.id, Duration::from_secs(10));
    let (conn, rx) = connect(&f.core, &lead.id);
    let month = 31 * DAY;
    subject(f, 2, "deploys.md", "Deploys run `make ship`.\n", month);
    subject(f, 2, "shipping.md", "To deploy, run `make ship`.\n", month);
    subject(
        f,
        2,
        "old-vpn.md",
        "The VPN is at vpn.old.example.\n",
        month,
    );
    (lead, conn, rx)
}

/// The pass's prompt the lead got, and its message id.
fn prompt(rx: &mut mpsc::UnboundedReceiver<DaemonFrame>) -> (String, String) {
    let got = events(rx);
    let (text, meta) = got
        .into_iter()
        .find(|(t, _)| t.starts_with("Tidy the memory of"))
        .expect("a pass prompt");
    assert_eq!(meta.kind, EventKind::System);
    (text, meta.msg_id)
}

/// The lead merges the two deploy subjects and drops the VPN one in its
/// copy, then answers.
fn tidy(f: &Fixture, lead: &MateView, conn: u64, msg: &str) {
    let copy = copy(f, 2);
    std::fs::write(
        copy.join("deploys.md"),
        "Deploys run `make ship`, from main only.\n",
    )
    .unwrap();
    std::fs::remove_file(copy.join("shipping.md")).unwrap();
    // A lead that can edit but not run `rm` empties the file instead.
    std::fs::write(copy.join("old-vpn.md"), "\n").unwrap();
    reply_to(
        &f.core,
        &lead.id,
        conn,
        msg,
        "Merged shipping.md into deploys.md; propose dropping old-vpn.md.",
    );
    f.core.settle_memory_passes(now_ms());
}

/// The pass on its prompt message, as the box loads it.
fn on_message(f: &Fixture, lead: &str, msg: &str) -> MemoryPassView {
    f.core
        .messages(lead, None, 50)
        .unwrap()
        .into_iter()
        .find(|m| m.id == msg)
        .expect("the prompt is in the box")
        .memory_pass
        .expect("it carries the pass")
}

fn passes(f: &Fixture) -> Vec<String> {
    table(
        &f.core.lock().db,
        "SELECT state FROM memory_passes ORDER BY created_at, rowid",
    )
}

fn git(dir: &Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git")
        .current_dir(dir)
        .args(args)
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout).into_owned()
}

#[tokio::test]
async fn the_lead_works_in_a_copy_and_the_owner_sees_the_diff() {
    let f = fixture();
    let (lead, conn, mut rx) = project(&f);
    let before = files(&memory(&f, 2));

    let started = f.core.consolidate_now(2).unwrap();
    assert_eq!(started.state, MemoryPassState::Running);
    assert_eq!(started.mate_id, lead.id);
    let (text, msg) = prompt(&mut rx);
    let copy_dir = copy(&f, 2).canonicalize().unwrap();
    assert!(
        text.contains(&format!("Work only in the copy at {}/", copy_dir.display())),
        "{text}"
    );
    assert_eq!(files(&copy_dir), before, "the copy holds every subject");
    // ttyld's prompt isn't the session's last word in the session list.
    let session = f.core.get(&lead.id).unwrap().session.unwrap();
    assert_eq!(sessions_of(&f, &lead.id)[&session].last_message, None);
    // A second pass waits for this one.
    assert!(matches!(
        f.core.consolidate_now(2),
        Err(CoreError::Conflict(_))
    ));

    tidy(&f, &lead, conn, &msg);
    let pass = on_message(&f, &lead.id, &msg);
    assert_eq!(pass.state, MemoryPassState::Proposed);
    let kinds: Vec<(&str, MemoryChangeKind)> = pass
        .changes
        .iter()
        .map(|c| (c.file.as_str(), c.kind))
        .collect();
    assert_eq!(
        kinds,
        [
            ("deploys.md", MemoryChangeKind::Changed),
            ("old-vpn.md", MemoryChangeKind::Dropped),
            ("shipping.md", MemoryChangeKind::Dropped),
        ]
    );
    let deploys = &pass.changes[0].diff;
    assert!(
        deploys.starts_with("--- a/memory/deploys.md\n+++ b/memory/deploys.md\n@@"),
        "{deploys}"
    );
    assert!(
        deploys.contains("\n-Deploys run `make ship`.\n"),
        "{deploys}"
    );
    assert!(
        deploys.contains("\n+Deploys run `make ship`, from main only.\n"),
        "{deploys}"
    );
    assert!(pass.changes[1]
        .diff
        .starts_with("--- a/memory/old-vpn.md\n+++ /dev/null\n"));
    // Nothing changed in the memory, and the copy is gone.
    assert_eq!(files(&memory(&f, 2)), before);
    assert!(!copy(&f, 2).exists());
}

#[tokio::test]
async fn a_rejected_proposal_changes_no_file() {
    let f = fixture();
    let (lead, conn, mut rx) = project(&f);
    let before = files(&memory(&f, 2));
    let pass = f.core.consolidate_now(2).unwrap();
    let (_, msg) = prompt(&mut rx);
    tidy(&f, &lead, conn, &msg);

    let done = f
        .core
        .answer_memory_pass(&pass.id, MemoryPassAction::Reject)
        .unwrap();
    assert_eq!(done.state, MemoryPassState::Rejected);
    assert_eq!(files(&memory(&f, 2)), before);
    assert!(!f.core.cfg.memory_dir.join(".git").exists(), "no commit");
    // It can't be answered twice.
    let again = f
        .core
        .answer_memory_pass(&pass.id, MemoryPassAction::Accept);
    assert!(matches!(again, Err(CoreError::Conflict(_))), "{again:?}");
    assert_eq!(files(&memory(&f, 2)), before);
}

#[tokio::test]
async fn accepting_applies_the_changes_between_two_commits() {
    let f = fixture();
    let (lead, conn, mut rx) = project(&f);
    let pass = f.core.consolidate_now(2).unwrap();
    let (_, msg) = prompt(&mut rx);
    // Still running: there is nothing to accept yet.
    assert!(matches!(
        f.core
            .answer_memory_pass(&pass.id, MemoryPassAction::Accept),
        Err(CoreError::Conflict(_))
    ));
    tidy(&f, &lead, conn, &msg);

    let done = f
        .core
        .answer_memory_pass(&pass.id, MemoryPassAction::Accept)
        .unwrap();
    assert_eq!(done.state, MemoryPassState::Accepted);
    assert_eq!(
        files(&memory(&f, 2)),
        BTreeMap::from([(
            "deploys.md".to_owned(),
            "Deploys run `make ship`, from main only.\n".to_owned()
        )])
    );
    // The project's index lists what is left.
    let index = std::fs::read_to_string(memory(&f, 2).parent().unwrap().join("CLAUDE.md")).unwrap();
    assert!(
        index.ends_with(
            "## Index\n\n- memory/deploys.md: Deploys run `make ship`, from main only.\n"
        ),
        "{index}"
    );
    // The memory folder's git has the memory before the pass and after it.
    let root = &f.core.cfg.memory_dir;
    let log = git(root, &["log", "--format=%s"]);
    assert_eq!(
        log,
        format!(
            "Memory pass {id}, accepted\nBefore memory pass {id}\n",
            id = pass.id
        )
    );
    assert_eq!(
        git(root, &["show", "HEAD~1:projects/2/memory/old-vpn.md"]),
        "The VPN is at vpn.old.example.\n"
    );
    assert_eq!(
        git(
            root,
            &["ls-tree", "--name-only", "HEAD", "projects/2/memory/"]
        ),
        "projects/2/memory/deploys.md\n"
    );
    // The box gets the prompt again with the pass accepted.
    assert_eq!(
        on_message(&f, &lead.id, &msg).state,
        MemoryPassState::Accepted
    );
}

#[tokio::test]
async fn a_file_written_since_the_pass_refuses_the_accept() {
    let f = fixture();
    let (lead, conn, mut rx) = project(&f);
    let pass = f.core.consolidate_now(2).unwrap();
    let (_, msg) = prompt(&mut rx);
    tidy(&f, &lead, conn, &msg);
    // Another mate adds to a subject the pass drops.
    subject(
        &f,
        2,
        "shipping.md",
        "To deploy, run `make ship`. Tag first.\n",
        Duration::ZERO,
    );
    let before = files(&memory(&f, 2));

    let refused = f
        .core
        .answer_memory_pass(&pass.id, MemoryPassAction::Accept);
    match refused {
        Err(CoreError::Conflict(why)) => assert!(why.starts_with("shipping.md changed"), "{why}"),
        other => panic!("{other:?}"),
    }
    assert_eq!(files(&memory(&f, 2)), before);
    // It stays open, to reject.
    f.core
        .answer_memory_pass(&pass.id, MemoryPassAction::Reject)
        .unwrap();
}

#[tokio::test]
async fn the_prompt_carries_usage_and_marks_the_unused() {
    let f = fixture();
    let (lead, conn, mut rx) = project(&f);
    subject(&f, 2, "new-api.md", "The API moved to `crates/api`.\n", DAY);
    // A recall returns the VPN subject: it is used, however old.
    let found = helper_frame(
        &f.core,
        &lead.id,
        conn,
        ChannelFrame::Recall {
            req: 7,
            query: "vpn".into(),
            scope: RecallScope::Project,
        },
    )
    .unwrap();
    assert!(found.contains("old-vpn.md"), "{found}");
    let _ = events(&mut rx);

    f.core.consolidate_now(2).unwrap();
    let (text, _) = prompt(&mut rx);
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let line = |file: &str| {
        text.lines()
            .find(|l| l.starts_with(&format!("- {file} · ")))
            .unwrap_or_else(|| panic!("no {file} in {text}"))
            .to_owned()
    };
    assert_eq!(
        line("old-vpn.md"),
        format!("- old-vpn.md · The VPN is at vpn.old.example. · 1 · {today}")
    );
    assert_eq!(
        line("deploys.md"),
        "- deploys.md · Deploys run `make ship`. · 0 · never · unused"
    );
    // Too new to be unused.
    assert_eq!(
        line("new-api.md"),
        "- new-api.md · The API moved to `crates/api`. · 0 · never"
    );
    // Newest first, and the cap.
    assert!(text.find("new-api.md").unwrap() < text.find("deploys.md").unwrap());
    assert!(text.contains("Its cap is 4096.\n"), "{text}");
}

#[tokio::test]
async fn a_week_with_nothing_new_is_skipped() {
    let f = fixture();
    let (lead, conn, mut rx) = project(&f);
    let now = now_ms();

    // The first pass comes once a subject is a week old; these are a month.
    f.core.tick_memory_passes(now);
    let (_, msg) = prompt(&mut rx);
    reply_to(&f.core, &lead.id, conn, &msg, "Nothing to merge.");
    f.core.settle_memory_passes(now_ms());
    assert_eq!(passes(&f), ["empty"]);

    // Not again within the week.
    f.core.tick_memory_passes(now + PASS_EVERY_MS - 1);
    assert_eq!(passes(&f), ["empty"]);
    // A week on, with nothing new: skipped, with no turn.
    f.core.tick_memory_passes(now + PASS_EVERY_MS);
    assert_eq!(passes(&f), ["empty", "skipped"]);
    assert!(events(&mut rx).is_empty());
    assert!(!copy(&f, 2).exists());

    // Something new: the next week's pass runs.
    subject(&f, 2, "ci.md", "CI runs on every push.\n", Duration::ZERO);
    f.core.tick_memory_passes(now + 2 * PASS_EVERY_MS);
    assert_eq!(passes(&f), ["empty", "skipped", "running"]);
    prompt(&mut rx);
}

#[tokio::test]
async fn the_first_pass_waits_for_a_subject_a_week_old() {
    let f = fixture();
    let lead = in_ws(&f.core, "pm", None, 2);
    f.core.wait_started(&lead.id, Duration::from_secs(10));
    let (_conn, mut rx) = connect(&f.core, &lead.id);
    subject(&f, 2, "deploys.md", "Deploys run `make ship`.\n", 6 * DAY);

    f.core.tick_memory_passes(now_ms());
    assert!(passes(&f).is_empty());
    assert!(events(&mut rx).is_empty());
    f.core.tick_memory_passes(now_ms() + DAY.as_millis() as i64);
    assert_eq!(passes(&f), ["running"]);
}

#[tokio::test]
async fn the_lead_is_the_projects_first_mate() {
    let f = fixture();
    // A global mate invited in first is a guest, not the lead.
    let guest = in_ws(&f.core, "research", None, 1);
    f.core
        .patch(
            &guest.id,
            PatchMate {
                global: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
    f.core.invite(2, &guest.id).unwrap();
    let pm = in_ws(&f.core, "pm", None, 2);
    let eng = in_ws(&f.core, "eng", None, 2);
    subject(&f, 2, "deploys.md", "Deploys run `make ship`.\n", DAY);
    assert_eq!(f.core.consolidate_now(2).unwrap().mate_id, pm.id);
    f.core.settle_memory_passes(now_ms());

    // With pm archived, the pass it ran ends, and eng leads the next.
    f.core.archive(&pm.id).unwrap();
    f.core.settle_memory_passes(now_ms());
    assert_eq!(passes(&f), ["empty"]);
    assert_eq!(f.core.consolidate_now(2).unwrap().mate_id, eng.id);

    // A project with no mate of its own has no pass.
    subject(&f, 3, "x.md", "x\n", DAY);
    assert!(matches!(
        f.core.consolidate_now(3),
        Err(CoreError::Conflict(_))
    ));
}

#[tokio::test]
async fn the_pass_goes_to_the_lead_the_owner_picked() {
    let f = fixture();
    in_ws(&f.core, "pm", None, 2);
    let eng = in_ws(&f.core, "eng", None, 2);
    f.core
        .patch_workspace(
            2,
            ttyl_api::api::PatchWorkspace {
                lead: Some(Some(eng.id.clone())),
            },
        )
        .unwrap();
    subject(&f, 2, "deploys.md", "Deploys run `make ship`.\n", DAY);
    assert_eq!(f.core.consolidate_now(2).unwrap().mate_id, eng.id);
}

#[tokio::test]
async fn a_pass_with_no_change_ends_empty_and_one_stuck_ends_after_a_day() {
    let f = fixture();
    let (lead, conn, mut rx) = project(&f);
    f.core.consolidate_now(2).unwrap();
    let (_, msg) = prompt(&mut rx);
    let turn = |done| ChannelFrame::Activity {
        queued_at: None,
        req: 1,
        turn: "t1".into(),
        entries: vec![],
        updates: vec![],
        draft: None,
        plan: None,
        done,
    };
    f.core.channel_frame(&lead.id, conn, turn(false));
    // The lead answers mid-turn: the pass waits for the turn's end.
    reply_to(&f.core, &lead.id, conn, &msg, "Looking.");
    f.core.settle_memory_passes(now_ms());
    assert_eq!(passes(&f), ["running"]);
    f.core.channel_frame(&lead.id, conn, turn(true));
    f.core.settle_memory_passes(now_ms());
    assert_eq!(passes(&f), ["empty"]);
    assert_eq!(on_message(&f, &lead.id, &msg).state, MemoryPassState::Empty);
    assert!(!copy(&f, 2).exists());

    // A turn that never ends: a day on, the pass stops it and keeps what
    // the copy has.
    let pass = f.core.consolidate_now(2).unwrap();
    let (_, _msg) = prompt(&mut rx);
    f.core.channel_frame(
        &lead.id,
        conn,
        ChannelFrame::Activity {
            queued_at: None,
            req: 2,
            turn: "t2".into(),
            entries: vec![],
            updates: vec![],
            draft: None,
            plan: None,
            done: false,
        },
    );
    std::fs::remove_file(copy(&f, 2).join("old-vpn.md")).unwrap();
    f.core.settle_memory_passes(now_ms() + RUNNING_MS - 60_000);
    assert_eq!(passes(&f), ["empty", "running"]);
    f.core.settle_memory_passes(now_ms() + RUNNING_MS);
    let view = f.core.lock().db.query_row(
        "SELECT state FROM memory_passes WHERE id = ?1",
        [&pass.id],
        |r| r.get::<_, String>(0),
    );
    assert_eq!(view.unwrap(), "proposed");
    let mut stopped = false;
    while let Ok(frame) = rx.try_recv() {
        stopped |= matches!(frame, DaemonFrame::Stop { .. });
    }
    assert!(stopped, "its turn stops");
}

#[tokio::test]
async fn the_routes_run_a_pass_and_answer_it() {
    let f = fixture();
    let (lead, conn, mut rx) = project(&f);
    let (status, _, body) = api(&f.core, "POST", "/v1/workspaces/2/memory-pass").await;
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
    let pass: MemoryPassView = serde_json::from_slice(&body).unwrap();
    assert_eq!(pass.state, MemoryPassState::Running);
    let (status, _, _) = api(&f.core, "POST", "/v1/workspaces/2/memory-pass").await;
    assert_eq!(status, 409, "one at a time");

    let (_, msg) = prompt(&mut rx);
    tidy(&f, &lead, conn, &msg);
    let uri = format!("/v1/memory-passes/{}", pass.id);
    let (status, _, body) = api_with(&f.core, "POST", &uri, r#"{"action":"reject"}"#).await;
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
    let done: MemoryPassView = serde_json::from_slice(&body).unwrap();
    assert_eq!(done.state, MemoryPassState::Rejected);
    let (status, _, _) = api_with(&f.core, "POST", &uri, r#"{"action":"accept"}"#).await;
    assert_eq!(status, 409, "already answered");
    let nope = r#"{"action":"accept"}"#;
    let (status, _, _) = api_with(&f.core, "POST", "/v1/memory-passes/mp_nope", nope).await;
    assert_eq!(status, 404);
}

/// The digest each pass stored, oldest first.
fn digests(f: &Fixture) -> Vec<String> {
    table(
        &f.core.lock().db,
        "SELECT digest FROM memory_passes ORDER BY created_at, rowid",
    )
}

#[tokio::test]
async fn a_pass_its_lead_never_got_closes_its_prompt_and_doesnt_count() {
    let f = fixture();
    let lead = in_ws(&f.core, "pm", None, 2);
    subject(&f, 2, "deploys.md", "Deploys run `make ship`.\n", 31 * DAY);
    // The lead isn't connected: the prompt waits, undelivered.
    f.core.consolidate_now(2).unwrap();
    f.core.settle_memory_passes(now_ms() + RUNNING_MS);
    assert_eq!(passes(&f), ["empty"]);
    assert_eq!(digests(&f), [""], "no turn, so nothing counts as seen");
    assert!(!copy(&f, 2).exists());

    // When it connects, the old prompt isn't sent.
    let (_conn, mut rx) = connect(&f.core, &lead.id);
    assert!(
        !events(&mut rx)
            .iter()
            .any(|(t, _)| t.starts_with("Tidy the memory of")),
        "the ended pass's prompt stays closed"
    );
    // And next week's pass runs rather than being skipped.
    f.core
        .tick_memory_passes(now_ms() + PASS_EVERY_MS + RUNNING_MS);
    assert_eq!(passes(&f), ["empty", "running"]);
}

#[tokio::test]
async fn subjects_that_age_into_unused_are_new_for_the_next_pass() {
    let f = fixture();
    let lead = in_ws(&f.core, "pm", None, 2);
    f.core.wait_started(&lead.id, Duration::from_secs(10));
    let (conn, mut rx) = connect(&f.core, &lead.id);
    subject(&f, 2, "deploys.md", "Deploys run `make ship`.\n", 25 * DAY);
    let now = now_ms();
    f.core.tick_memory_passes(now);
    let (text, msg) = prompt(&mut rx);
    assert!(!text.contains(" · unused"), "25 days isn't unused: {text}");
    reply_to(&f.core, &lead.id, conn, &msg, "Nothing to merge.");
    f.core.settle_memory_passes(now_ms());
    assert_eq!(passes(&f), ["empty"]);

    // A week on, nothing was written, but the subject is 32 days old now.
    f.core.tick_memory_passes(now + PASS_EVERY_MS);
    assert_eq!(passes(&f), ["empty", "running"]);
}

#[tokio::test]
async fn an_accept_that_stopped_partway_finishes_when_tried_again() {
    let f = fixture();
    let (lead, conn, mut rx) = project(&f);
    let pass = f.core.consolidate_now(2).unwrap();
    let (_, msg) = prompt(&mut rx);
    tidy(&f, &lead, conn, &msg);
    // Part of the pass is already in place, as if an accept failed after it.
    std::fs::remove_file(memory(&f, 2).join("shipping.md")).unwrap();

    let done = f
        .core
        .answer_memory_pass(&pass.id, MemoryPassAction::Accept)
        .unwrap();
    assert_eq!(done.state, MemoryPassState::Accepted);
    assert_eq!(
        files(&memory(&f, 2)).into_keys().collect::<Vec<_>>(),
        ["deploys.md"]
    );
}

#[tokio::test]
async fn a_restart_ends_a_running_pass_with_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let cfg = Config {
        data_dir: dir.path().join("data"),
        profiles_dir: dir.path().join("profiles"),
        memory_dir: dir.path().join("memory"),
        channel_command: vec!["bun".into(), "x.ts".into()],
    };
    std::fs::create_dir_all(&cfg.data_dir).unwrap();
    let db_path = cfg.data_dir.join("mate.db");
    let open = || {
        Core::new(
            cfg.clone(),
            Arc::new(ManualEngine),
            crate::db::open(&db_path).unwrap(),
        )
        .unwrap()
    };
    let staged = cfg.memory_dir.join(format!("projects/2/{STAGING}"));
    let (lead, msg) = {
        let core = open();
        let lead = in_ws(&core, "pm", None, 2);
        core.wait_started(&lead.id, Duration::from_secs(10));
        let (_conn, mut rx) = connect(&core, &lead.id);
        let dir = cfg.memory_dir.join("projects/2/memory");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("deploys.md"), "Deploys run `make ship`.\n").unwrap();
        core.consolidate_now(2).unwrap();
        let (_, msg) = prompt(&mut rx);
        // Half done when ttyld stops.
        std::fs::remove_file(staged.join("deploys.md")).unwrap();
        (lead, msg)
    };
    let core = open();
    let states = table(
        &core.lock().db,
        "SELECT state || '|' || digest FROM memory_passes",
    );
    assert_eq!(states, ["empty|"]);
    assert!(!staged.exists());
    assert!(cfg.memory_dir.join("projects/2/memory/deploys.md").exists());
    let answered = table(
        &core.lock().db,
        &format!("SELECT answered_at IS NOT NULL FROM messages WHERE id = '{msg}'"),
    );
    assert_eq!(answered, ["1"]);
    let (_conn, mut rx) = connect(&core, &lead.id);
    assert!(!events(&mut rx)
        .iter()
        .any(|(t, _)| t.starts_with("Tidy the memory of")));
}
