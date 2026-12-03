//! The ACP helper from ttyld's side (docs/PROJECTS-PHASE-5.md, 5.2,
//! "Unit"). A shell script stands in for the worker
//! (channel/src/sessions.ts, tested on its own), and programs on a private
//! PATH stand in for the installed agents: each leaves a mark if anything
//! ever starts it.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

use ttyl_api::api::{ImportProject, ImportRequest, ScanView, StreamEvent, Unlisted};

use super::*;
use crate::core::Config;
use crate::engine::{Engine, LaunchSpec};

/// Starts no mate, and runs `script` with `sh -c` for each helper run.
struct Fake(String);

impl Engine for Fake {
    fn start(&self, _spec: &LaunchSpec) -> anyhow::Result<()> {
        Ok(())
    }
    fn stop(&self, _mate_id: &str) {}
    fn alive(&self, _mate_id: &str) -> Option<bool> {
        None
    }
    fn quick_command(&self) -> Option<std::process::Command> {
        let mut c = std::process::Command::new("/bin/sh");
        c.args(["-c", &self.0]);
        Some(c)
    }
}

/// A Core whose helper runs `script` in `<data>/scan/`, which keeps each
/// request it got in `requests`, and a catalog that finds `programs` on a
/// private PATH and asks none of them for models.
struct Fx {
    _dir: tempfile::TempDir,
    root: PathBuf,
    core: Arc<Core>,
    catalog: Arc<Catalog>,
}

impl Fx {
    fn new(script: &str, programs: &[&str]) -> Fx {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        let bin = root.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        for name in programs {
            let marker = root.join(format!("ran.{name}"));
            write_program(&bin.join(name), &format!("touch '{}'", marker.display()));
        }
        let core = Core::new(
            Config {
                data_dir: root.join("data"),
                profiles_dir: root.join("profiles"),
                memory_dir: root.join("memory"),
                channel_command: vec!["bun".into(), "channel.ts".into()],
            },
            Arc::new(Fake(format!(
                r#"req=$(cat); printf '%s\n' "$req" >> requests; {script}"#
            ))),
            crate::db::open_memory().unwrap(),
        )
        .unwrap();
        let catalog = Catalog::new(
            &root.join("data"),
            vec![bin],
            "/nonexistent/claude".into(),
            false,
            Vec::new(),
        );
        Fx {
            _dir: dir,
            root,
            core,
            catalog,
        }
    }

    /// The agent of each request the helper got, in order.
    fn asked(&self) -> Vec<String> {
        self.requests()
            .iter()
            .map(|r| r["agent"].as_str().unwrap().to_owned())
            .collect()
    }

    fn requests(&self) -> Vec<serde_json::Value> {
        std::fs::read_to_string(self.root.join("data/scan/requests"))
            .unwrap_or_default()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect()
    }

    /// The programs something started.
    fn started(&self) -> Vec<String> {
        let mut ran: Vec<String> = std::fs::read_dir(&self.root)
            .unwrap()
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                name.strip_prefix("ran.").map(str::to_owned)
            })
            .collect();
        ran.sort();
        ran
    }
}

fn write_program(path: &Path, body: &str) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

/// Antigravity lists one session, Cursor's `initialize` offers no list,
/// and OpenCode isn't signed in.
const HELPER: &str = r#"case "$req" in
  *'"agent":"antigravity"'*) echo '{"lists":true,"sessions":[{"id":"a1","cwd":"/Users/o/shop","title":"login","updated_at":1764496800000}]}' ;;
  *'"agent":"cursor"'*) echo '{"lists":false,"sessions":[]}' ;;
  *) echo 'ttyl-sdk sessions: OpenCode is not signed in' >&2; exit 1 ;;
esac"#;

/// What every agent in `catalog` that lists says, asked at once.
async fn list_acp(core: &Core, catalog: &Catalog, deadline: Duration) -> Vec<Listing> {
    let lists = catalog
        .listers()
        .into_iter()
        .map(|(agent, stamp)| core.list_one(catalog, agent.id, stamp, deadline));
    futures_util::future::join_all(lists)
        .await
        .into_iter()
        .flatten()
        .collect()
}

fn ids(listings: &[Listing]) -> Vec<(&str, Option<usize>)> {
    listings
        .iter()
        .map(|l| (l.agent, l.sessions.as_ref().ok().map(Vec::len)))
        .collect()
}

#[tokio::test]
async fn each_listing_agent_is_asked_and_one_that_doesnt_list_isnt_started_again() {
    let fx = Fx::new(HELPER, &["agy", "cursor-agent", "opencode", "gemini"]);

    let first = list_acp(&fx.core, &fx.catalog, LIST_DEADLINE).await;

    assert_eq!(
        ids(&first),
        [("antigravity", Some(1)), ("opencode", None)],
        "Cursor doesn't list, and OpenCode failed"
    );
    assert_eq!(first[1].sessions, Err(ListFailure::SignedOut));
    assert_eq!(
        first[0].sessions.as_ref().unwrap()[0],
        Listed {
            id: "a1".into(),
            cwd: Some("/Users/o/shop".into()),
            title: Some("login".into()),
            updated_at: Some(1_764_496_800_000),
        }
    );
    let mut asked = fx.asked();
    asked.sort();
    assert_eq!(asked, ["antigravity", "cursor", "opencode"]);
    assert!(fx
        .requests()
        .iter()
        .all(|r| r == &serde_json::json!({"agent": r["agent"], "op": "list"})));

    // Cursor said it doesn't list: the next scan, and a restarted ttyld's,
    // leave it alone. Gemini CLI is read from its files, never started.
    let again = list_acp(&fx.core, &fx.catalog, LIST_DEADLINE).await;
    assert_eq!(ids(&again), [("antigravity", Some(1)), ("opencode", None)]);
    let restarted = Catalog::new(
        &fx.root.join("data"),
        vec![fx.root.join("bin")],
        "/nonexistent/claude".into(),
        false,
        Vec::new(),
    );
    list_acp(&fx.core, &restarted, LIST_DEADLINE).await;
    let asked = fx.asked();
    assert_eq!(asked.iter().filter(|a| *a == "cursor").count(), 1);
    assert!(!asked.iter().any(|a| a == "gemini"));
    assert_eq!(fx.started(), Vec::<String>::new());
}

#[tokio::test]
async fn a_helper_past_its_deadline_is_killed_with_what_it_started() {
    let fx = Fx::new("sleep 30 & echo $! > straggler; wait", &["agy"]);
    let began = Instant::now();

    let listings = list_acp(&fx.core, &fx.catalog, Duration::from_millis(500)).await;

    assert!(began.elapsed() < Duration::from_secs(5));
    assert_eq!(ids(&listings), [("antigravity", None)]);
    assert_eq!(listings[0].sessions, Err(ListFailure::TimedOut));
    // The shell's child, a stand-in for the agent the helper starts.
    let pid = std::fs::read_to_string(fx.root.join("data/scan/straggler")).unwrap();
    let alive = || {
        std::process::Command::new("kill")
            .args(["-0", pid.trim()])
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap()
            .success()
    };
    let gone = Instant::now() + Duration::from_secs(2);
    while alive() && Instant::now() < gone {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(!alive(), "what the helper started outlived its deadline");
    // A timeout says nothing about listing: the next scan asks again.
    assert_eq!(fx.catalog.listers().len(), 1);
}

#[tokio::test]
async fn a_load_returns_the_replayed_messages_and_never_starts_an_agent_read_from_files() {
    let fx = Fx::new(
        r#"echo '{"messages":[{"role":"user","text":"Fix the login redirect"},{"role":"agent","text":"Fixed."}]}'"#,
        &["agy", "gemini"],
    );

    let messages = fx
        .core
        .acp_history("antigravity", "a1", Path::new("/Users/o/shop"))
        .await
        .unwrap();

    assert_eq!(
        messages,
        [
            Replayed {
                role: Role::User,
                text: "Fix the login redirect".into()
            },
            Replayed {
                role: Role::Agent,
                text: "Fixed.".into()
            },
        ]
    );
    assert_eq!(
        fx.requests(),
        [
            serde_json::json!({"agent": "antigravity", "op": "load", "session": "a1", "cwd": "/Users/o/shop"})
        ]
    );
    for agent in ["gemini", "claude", "codex", "nope"] {
        let err = fx
            .core
            .acp_history(agent, "s1", Path::new("/Users/o/shop"))
            .await
            .unwrap_err();
        assert!(matches!(err, CoreError::BadRequest(_)), "{agent}: {err}");
    }
    assert_eq!(fx.requests().len(), 1);
    assert_eq!(fx.started(), Vec::<String>::new());
}

/// `TTYL_SCAN_SKIP=opencode`, which every throwaway ttyld runs with: the
/// scan never starts OpenCode, which deletes older logs whenever it starts,
/// and leaves it out like an agent that doesn't list. Without the setting
/// it is started and listed.
#[tokio::test]
async fn a_skipped_agent_is_never_started() {
    // The helper starts the agent, as the worker would.
    let fx = Fx::new(
        r#"../../bin/opencode; echo '{"lists":true,"sessions":[{"id":"o1","cwd":"/Users/o/shop","updated_at":1764496800000}]}'"#,
        &["opencode"],
    );
    let skipping = Catalog::new(
        &fx.root.join("data"),
        vec![fx.root.join("bin")],
        "/nonexistent/claude".into(),
        false,
        agents::skipped(" opencode, "),
    );

    assert!(list_acp(&fx.core, &skipping, LIST_DEADLINE)
        .await
        .is_empty());
    assert_eq!(fx.asked(), Vec::<String>::new());
    assert_eq!(fx.started(), Vec::<String>::new());

    let listed = list_acp(&fx.core, &fx.catalog, LIST_DEADLINE).await;
    assert_eq!(ids(&listed), [("opencode", Some(1))]);
    assert_eq!(fx.started(), ["opencode"]);
    assert!(agents::skipped("").is_empty());
}

/// Antigravity lists a session in `home/site` after a second; OpenCode
/// wants a sign-in.
const SLOW_HELPER: &str = r#"case "$req" in
  *'"agent":"antigravity"'*) sleep 1; site=$(cd ../../home/site && pwd); now=$(($(date +%s) * 1000))
    echo "{\"lists\":true,\"sessions\":[{\"id\":\"a1\",\"cwd\":\"$site\",\"updated_at\":$now}]}" ;;
  *) echo 'ttyl-sdk sessions: OpenCode needs auth: run `opencode auth login`' >&2; exit 1 ;;
esac"#;

/// Two repositories under `<root>/home`, and a Claude Code session in
/// `shop`: the files find `shop`, and SLOW_HELPER's Antigravity `site`.
fn shop_and_site(fx: &Fx) -> PathBuf {
    let home = fx.root.join("home");
    for repo in ["shop", "site"] {
        std::fs::create_dir_all(home.join(repo).join(".git")).unwrap();
        std::fs::write(home.join(repo).join(".git/config"), "").unwrap();
    }
    let id = "00000001-0000-4000-8000-000000000001";
    let record = serde_json::json!({"type": "user", "cwd": home.join("shop"), "sessionId": id,
        "message": {"role": "user", "content": "fix the login redirect"}});
    let transcript = home
        .join(".claude/projects/-shop")
        .join(format!("{id}.jsonl"));
    std::fs::create_dir_all(transcript.parent().unwrap()).unwrap();
    std::fs::write(&transcript, format!("{record}\n")).unwrap();
    home
}

fn names(v: &ScanView) -> Vec<String> {
    let mut n: Vec<String> = v.candidates.iter().map(|c| c.name.clone()).collect();
    n.sort();
    n
}

/// The `scan` events on `rx` until every scan in `ids` has heard from
/// every agent, by scan.
async fn scan_events(
    rx: &mut tokio::sync::broadcast::Receiver<StreamEvent>,
    ids: &[&str],
) -> HashMap<String, Vec<ScanView>> {
    let mut by_id: HashMap<String, Vec<ScanView>> = HashMap::new();
    let done = |by_id: &HashMap<String, Vec<ScanView>>| {
        ids.iter().all(|id| {
            by_id
                .get(*id)
                .and_then(|v| v.last())
                .is_some_and(|v| v.asking.is_empty())
        })
    };
    while !done(&by_id) {
        let ev = tokio::time::timeout(Duration::from_secs(10), rx.recv()).await;
        if let StreamEvent::Scan { scan } = ev.unwrap().unwrap() {
            by_id.entry(scan.id.clone()).or_default().push(scan);
        }
    }
    by_id
}

/// 5.5: a streamed scan answers with the files' candidates before any ACP
/// agent has listed, then sends a `scan` event per agent as each answers,
/// each the whole view so far. One that waits sends nothing.
#[tokio::test]
async fn a_streamed_scan_answers_with_the_files_then_one_event_per_agent() {
    let fx = Fx::new(SLOW_HELPER, &["agy", "opencode"]);
    let home = shop_and_site(&fx);
    let cfg = || {
        fx.core
            .scan_config()
            .at_home(&home, vec![fx.root.join("data")])
    };
    let mut rx = fx.core.event_sender().subscribe();
    let began = Instant::now();

    let first = fx
        .core
        .scan(cfg(), Arc::clone(&fx.catalog), true)
        .await
        .unwrap();

    assert!(
        began.elapsed() < Duration::from_millis(900),
        "the files' answer waited for an agent"
    );
    assert!(!first.id.is_empty());
    assert_eq!(first.asking, ["antigravity", "opencode"]);
    assert_eq!(names(&first), ["shop"]);
    let events = scan_events(&mut rx, &[&first.id])
        .await
        .remove(&first.id)
        .unwrap();
    assert_eq!(events.len(), 2, "one event per agent");
    let (signed_out, last) = (&events[0], &events[1]);
    assert_eq!(signed_out.asking, ["antigravity"]);
    assert_eq!(
        signed_out.unlisted,
        [Unlisted {
            agent: "opencode".into(),
            why: ListFailure::SignedOut
        }]
    );
    assert_eq!(signed_out.candidates, first.candidates);
    assert!(last.asking.is_empty());
    assert_eq!(names(last), ["shop", "site"]);
    assert_eq!(last.unlisted, signed_out.unlisted);

    let all = fx
        .core
        .scan(cfg(), Arc::clone(&fx.catalog), false)
        .await
        .unwrap();
    assert!(all.id.is_empty() && all.asking.is_empty());
    assert_eq!(names(&all), ["shop", "site"]);
    assert!(!matches!(rx.try_recv(), Ok(StreamEvent::Scan { .. })));
    let audited: u32 = fx
        .core
        .lock()
        .db
        .query_row(
            "SELECT count(*) FROM audit_log WHERE kind = 'import_scan'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(audited, 2, "each scan is audited once");
}

/// 5.5's review: a streamed scan that starts while another is still
/// asking the ACP agents joins that round, so each agent is asked once.
/// Each scan still answers with its own files at once, then sends one
/// event per agent under its own id. A scan after the round ends asks
/// again.
#[tokio::test]
async fn a_streamed_scan_joins_the_agents_another_is_still_asking() {
    let fx = Fx::new(SLOW_HELPER, &["agy", "opencode"]);
    let home = shop_and_site(&fx);
    let cfg = || {
        fx.core
            .scan_config()
            .at_home(&home, vec![fx.root.join("data")])
    };
    let mut rx = fx.core.event_sender().subscribe();
    let first = fx
        .core
        .scan(cfg(), Arc::clone(&fx.catalog), true)
        .await
        .unwrap();
    // OpenCode has answered and Antigravity is still listing.
    let ev = tokio::time::timeout(Duration::from_secs(10), rx.recv()).await;
    assert!(
        matches!(ev.unwrap().unwrap(), StreamEvent::Scan { scan } if scan.asking == ["antigravity"])
    );
    let began = Instant::now();

    let second = fx
        .core
        .scan(cfg(), Arc::clone(&fx.catalog), true)
        .await
        .unwrap();

    assert!(
        began.elapsed() < Duration::from_millis(900),
        "the files' answer waited for an agent"
    );
    assert_ne!(second.id, first.id);
    assert_eq!(second.asking, ["antigravity", "opencode"]);
    assert_eq!(names(&second), ["shop"]);
    let events = scan_events(&mut rx, &[&first.id, &second.id]).await;
    let joined = &events[&second.id];
    assert_eq!(joined.len(), 2, "one event per agent");
    assert_eq!(joined[0].asking, ["antigravity"]);
    assert_eq!(names(&joined[1]), ["shop", "site"]);
    assert_eq!(names(events[&first.id].last().unwrap()), ["shop", "site"]);
    let mut asked = fx.asked();
    asked.sort();
    assert_eq!(
        asked,
        ["antigravity", "opencode"],
        "an agent was asked twice"
    );

    fx.core
        .scan(cfg(), Arc::clone(&fx.catalog), false)
        .await
        .unwrap();
    assert_eq!(fx.asked().len(), 4, "a scan after the round asks again");
}

/// The agents the helper was asked to list, sorted.
fn lists(fx: &Fx) -> Vec<String> {
    let mut agents: Vec<String> = fx
        .requests()
        .iter()
        .filter(|r| r["op"] == "list")
        .map(|r| r["agent"].as_str().unwrap().to_owned())
        .collect();
    agents.sort();
    agents
}

fn sorted(listings: &[Listing]) -> Vec<(&str, Option<usize>)> {
    let mut ids = ids(listings);
    ids.sort();
    ids
}

/// The import of a candidate the sheet's scan showed takes the agents'
/// lists from that scan's round, so between them each agent is started to
/// list once: OpenCode deletes older logs whenever it starts.
#[tokio::test]
async fn an_import_after_a_scan_lists_no_agent_again() {
    let fx = Fx::new(SLOW_HELPER, &["agy", "opencode"]);
    let home = shop_and_site(&fx);
    let excluded = || vec![fx.root.join("data")];
    let scanned = fx
        .core
        .scan(
            fx.core.scan_config().at_home(&home, excluded()),
            Arc::clone(&fx.catalog),
            false,
        )
        .await
        .unwrap();
    let site = scanned
        .candidates
        .iter()
        .find(|c| c.name == "site")
        .unwrap();
    let req = ImportRequest {
        projects: vec![ImportProject {
            key: site.key.clone(),
            workspace: None,
        }],
    };

    let cfg = fx.core.listed_config(Arc::clone(&fx.catalog)).await;
    let grew = fx
        .core
        .run_import(&req, cfg.at_home(&home, excluded()))
        .await;

    assert_eq!(
        lists(&fx),
        ["antigravity", "opencode"],
        "the import started an agent the scan had listed"
    );
    let added: Vec<u32> = grew.iter().map(|p| p.added).collect();
    assert_eq!(added, [1], "Antigravity's session came in");
}

/// An import with no scan before it lists each agent once.
#[tokio::test]
async fn an_import_with_no_scan_lists_each_agent_once() {
    let fx = Fx::new(SLOW_HELPER, &["agy", "opencode"]);

    let cfg = fx.core.listed_config(Arc::clone(&fx.catalog)).await;

    assert_eq!(lists(&fx), ["antigravity", "opencode"]);
    assert_eq!(
        sorted(&cfg.acp),
        [("antigravity", Some(1)), ("opencode", None)]
    );
}

/// An import that starts while a scan still asks the agents waits for
/// that scan's answers instead of asking again.
#[tokio::test]
async fn an_import_during_a_scan_waits_for_its_answers() {
    let fx = Fx::new(SLOW_HELPER, &["agy", "opencode"]);
    let home = shop_and_site(&fx);
    let first = fx
        .core
        .scan(
            fx.core
                .scan_config()
                .at_home(&home, vec![fx.root.join("data")]),
            Arc::clone(&fx.catalog),
            true,
        )
        .await
        .unwrap();
    assert_eq!(first.asking, ["antigravity", "opencode"]);

    let cfg = fx.core.listed_config(Arc::clone(&fx.catalog)).await;

    assert_eq!(
        lists(&fx),
        ["antigravity", "opencode"],
        "an agent was asked twice"
    );
    assert_eq!(
        sorted(&cfg.acp),
        [("antigravity", Some(1)), ("opencode", None)],
        "the import didn't wait for Antigravity"
    );
}

/// The live check and timings (docs/PROJECTS-PHASE-5.md, 5.2): the real
/// worker and every installed agent that lists, from a throwaway data
/// folder, never the owner's. `TTYL_ACP_RUNS` lists per agent (5 by
/// default), one at a time. `TTYL_ACP_LOAD=<agent>:<session>:<folder>`
/// then loads one session, which must be a throwaway one, and lists again.
/// Prints counts, roles and times, never a title, a folder or a message:
///
/// ```text
/// TTYL_SCAN_SKIP=opencode \
/// TTYL_DATA_DIR=/tmp/t52/d TTYL_PROFILES_DIR=/tmp/t52/p TTYL_MEMORY_DIR=/tmp/t52/m \
/// TTYL_ACP_LOAD=antigravity:<id>:/tmp/t5/acp-load/antigravity \
/// cargo test -p ttyld --lib scan::acp::tests::live -- --ignored --nocapture
/// ```
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn live() {
    let var = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("set {k}"));
    let dirs = ["TTYL_DATA_DIR", "TTYL_PROFILES_DIR", "TTYL_MEMORY_DIR"].map(var);
    let worker = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../channel/src/sdk-main.ts");
    let sdk = crate::engine::CommandEngine::new(
        "bun".into(),
        vec![worker.canonicalize().unwrap().display().to_string()],
    );
    std::fs::create_dir_all(&dirs[0]).unwrap();
    let data = PathBuf::from(&dirs[0]);
    let core = Core::new(
        Config {
            data_dir: data.clone(),
            profiles_dir: dirs[1].clone().into(),
            memory_dir: dirs[2].clone().into(),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        Arc::new(sdk),
        crate::db::open(&data.join("ttyl.db")).unwrap(),
    )
    .unwrap();
    // ttyld's own catalog: it honours `TTYL_SCAN_SKIP`.
    let catalog = core.agents();
    let runs: usize = std::env::var("TTYL_ACP_RUNS").map_or(5, |r| r.parse().unwrap());
    let listers = catalog.listers();
    let list = |agent: &'static str| {
        let core = &core;
        async move {
            let began = Instant::now();
            let r = core.helper::<List>(agent, Op::List, LIST_DEADLINE).await;
            (r, began.elapsed().as_millis() as u64)
        }
    };
    println!("| Agent | Lists | Sessions | With a folder | Runs | p50 ms | min ms | max ms |");
    println!("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (agent, _) in &listers {
        let mut ms = Vec::new();
        let mut counts = std::collections::BTreeSet::new();
        let mut last = None;
        for _ in 0..runs {
            let (r, took) = list(agent.id).await;
            match r {
                Ok(l) => {
                    ms.push(took);
                    counts.insert(l.sessions.len());
                    last = Some(l);
                }
                Err(e) => eprintln!("{}: {e:#}", agent.id),
            }
        }
        ms.sort_unstable();
        let Some(l) = last else {
            println!("| {} | failed | | | {runs} | | | |", agent.id);
            continue;
        };
        println!(
            "| {} | {} | {:?} | {} | {} | {} | {} | {} |",
            agent.id,
            l.lists,
            counts,
            l.sessions.iter().filter(|s| s.cwd.is_some()).count(),
            ms.len(),
            ms[ms.len() / 2],
            ms[0],
            ms[ms.len() - 1],
        );
    }
    let Ok(spec) = std::env::var("TTYL_ACP_LOAD") else {
        return;
    };
    let mut parts = spec.splitn(3, ':');
    let (agent, session, folder) = (
        parts.next().unwrap(),
        parts.next().unwrap(),
        parts.next().unwrap(),
    );
    assert!(
        folder.starts_with("/tmp/") || folder.starts_with("/private/tmp/"),
        "load only a throwaway session"
    );
    let agent = agents::by_id(agent).unwrap().id;
    let find = |l: &List| {
        let i = l.sessions.iter().position(|s| s.id == session)?;
        Some((i, l.sessions[i].updated_at))
    };
    let before = list(agent).await.0.unwrap();
    let began = Instant::now();
    let messages = core
        .acp_history(agent, session, Path::new(folder))
        .await
        .unwrap();
    let took = began.elapsed().as_millis();
    let after = list(agent).await.0.unwrap();
    let roles: Vec<&str> = messages
        .iter()
        .map(|m| match m.role {
            Role::User => "user",
            Role::Agent => "agent",
        })
        .collect();
    println!(
        "load {agent}: {took} ms, {} messages {roles:?}",
        messages.len()
    );
    println!(
        "listed before (place, updated_at): {:?}; after: {:?}; sessions {} then {}",
        find(&before),
        find(&after),
        before.sessions.len(),
        after.sessions.len()
    );
}
