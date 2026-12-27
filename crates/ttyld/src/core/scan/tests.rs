//! The scan against fixture homes in a temporary folder.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::SystemTime;

use serde_json::json;
use ttyl_api::api::ListFailure;

use super::*;

const DAY_MS: i64 = 24 * 3_600_000;

struct Fx {
    _dir: tempfile::TempDir,
    root: PathBuf,
    home: PathBuf,
    n: std::cell::Cell<u32>,
}

impl Fx {
    fn new() -> Fx {
        let dir = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        let home = root.join("home");
        std::fs::create_dir_all(&home).unwrap();
        Fx {
            _dir: dir,
            root,
            home,
            n: std::cell::Cell::new(0),
        }
    }

    fn cfg(&self) -> ScanConfig {
        ScanConfig {
            home: self.home.clone(),
            claude_home: self.home.join(".claude"),
            codex_home: self.home.join(".codex"),
            gemini_home: self.home.join(".gemini"),
            family: crate::agents::family_homes_with(&self.home, |_| None),
            data_dir: self.root.join("data"),
            rules: Rules::new(&self.home, self.excluded(), None),
            own: HashSet::new(),
            workspaces: Vec::new(),
            acp: Vec::new(),
            now: crate::util::now_ms(),
            probe_limit: Duration::from_secs(2),
        }
    }

    /// The folders a real scan leaves out, inside the fixture: a temporary
    /// folder, Downloads, Codex's chats, and ttyl's own.
    fn excluded(&self) -> Vec<PathBuf> {
        vec![
            self.root.join("tmp"),
            self.home.join("Downloads"),
            self.home.join("Documents/Codex"),
            self.root.join("data"),
            self.home.join("ttyl/memory"),
            self.home.join("ttyl/profiles"),
        ]
    }

    fn dir(&self, path: &Path) -> PathBuf {
        std::fs::create_dir_all(path).unwrap();
        path.to_path_buf()
    }

    /// A git checkout whose `origin` is `acme/<name>`.
    fn repo(&self, path: &Path) -> PathBuf {
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        write(
            &path.join(".git/config"),
            &format!("[remote \"origin\"]\n\turl = git@github.com:acme/{name}.git\n"),
        );
        path.to_path_buf()
    }

    fn uuid(&self) -> String {
        self.n.set(self.n.get() + 1);
        let n = self.n.get();
        format!("{n:08x}-0000-4000-8000-{n:012x}")
    }

    /// A Claude transcript under its folder's slug.
    fn claude_file(&self, id: &str, records: &[serde_json::Value]) -> PathBuf {
        let lines: Vec<String> = records.iter().map(|r| r.to_string()).collect();
        self.claude_raw(id, &lines)
    }

    fn claude_raw(&self, id: &str, lines: &[String]) -> PathBuf {
        let path = self
            .home
            .join(".claude/projects/-slug")
            .join(format!("{id}.jsonl"));
        write(&path, &(lines.join("\n") + "\n"));
        path
    }

    /// One Claude session that ran in `cwd`; its id.
    fn claude_in(&self, cwd: &Path) -> String {
        let id = self.uuid();
        self.claude_file(&id, &[user(&id, cwd)]);
        id
    }
}

fn user(id: &str, cwd: &Path) -> serde_json::Value {
    json!({"type": "user", "cwd": cwd, "sessionId": id, "entrypoint": "cli",
           "message": {"role": "user", "content": "fix the login redirect"}})
}

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn set_mtime(path: &Path, at: SystemTime) {
    std::fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(at)
        .unwrap();
}

fn days_ago(days: i64) -> SystemTime {
    SystemTime::now() - Duration::from_millis((days * DAY_MS) as u64)
}

fn at<'a>(view: &'a ScanView, path: &Path) -> &'a Candidate {
    let path = path.to_string_lossy();
    view.candidates
        .iter()
        .find(|c| c.path == path)
        .unwrap_or_else(|| panic!("no candidate at {path}: {:?}", paths(view)))
}

fn paths(view: &ScanView) -> Vec<String> {
    view.candidates.iter().map(|c| c.path.clone()).collect()
}

fn row<'a>(view: &'a ScanView, agent: &str) -> &'a AgentScan {
    view.agents.iter().find(|a| a.agent == agent).unwrap()
}

fn counts(c: &Candidate) -> Vec<(&str, u32)> {
    c.agents
        .iter()
        .map(|a| (a.agent.as_str(), a.sessions))
        .collect()
}

#[test]
fn claude_takes_the_first_folder_and_never_decodes_a_session_owner_record() {
    let fx = Fx::new();
    let shop = fx.repo(&fx.home.join("shop"));
    let elsewhere = fx.repo(&fx.home.join("elsewhere"));
    let id = fx.uuid();
    fx.claude_raw(
        &id,
        &[
            json!({"type": "session-owner", "cwd": elsewhere, "account": "a-1"}).to_string(),
            format!(
                "{{\"type\" : \"session-owner\", \"cwd\": \"{}\"}}",
                elsewhere.display()
            ),
            json!({"type": "summary", "summary": "login"}).to_string(),
            user(&id, &shop).to_string(),
        ],
    );
    DECODED.with(|d| d.borrow_mut().clear());

    let view = run(&fx.cfg()).view;

    assert_eq!(paths(&view), [shop.to_string_lossy()]);
    assert_eq!(counts(at(&view, &shop)), [("claude", 1)]);
    let decoded = DECODED.with(|d| d.borrow().clone());
    assert_eq!(decoded.len(), 2, "the summary and the user record");
    assert!(decoded.iter().all(|l| find(l, b"session-owner").is_none()));
}

#[test]
fn a_moved_claude_session_counts_toward_its_first_folder() {
    let fx = Fx::new();
    let first = fx.repo(&fx.home.join("first"));
    let moved = fx.repo(&fx.home.join("moved"));
    let id = fx.uuid();
    fx.claude_file(
        &id,
        &[
            user(&id, &first),
            json!({"type": "relocated", "relocatedCwd": moved, "cwd": moved}),
            user(&id, &moved),
        ],
    );

    let view = run(&fx.cfg()).view;

    assert_eq!(paths(&view), [first.to_string_lossy()]);
}

#[test]
fn a_fork_is_known_by_its_own_file_not_the_older_id_it_carries() {
    let fx = Fx::new();
    let shop = fx.repo(&fx.home.join("shop"));
    let older = fx.claude_in(&shop);
    let fork = fx.uuid();
    fx.claude_file(&fork, &[user(&older, &shop), user(&fork, &shop)]);
    let mut cfg = fx.cfg();
    cfg.own.insert(older);

    let view = run(&cfg).view;

    let claude = row(&view, "claude");
    assert_eq!((claude.sessions, claude.own, claude.in_project), (2, 1, 1));
    assert_eq!(at(&view, &shop).sessions, 1);
}

#[test]
fn claude_skips_sidechains_and_ids_a_resume_cant_take() {
    let fx = Fx::new();
    let shop = fx.repo(&fx.home.join("shop"));
    let side = fx.uuid();
    let mut rec = user(&side, &shop);
    rec["isSidechain"] = json!(true);
    fx.claude_file(&side, &[rec]);
    fx.claude_file("agent-1234", &[user("agent-1234", &shop)]);

    let view = run(&fx.cfg()).view;

    let claude = row(&view, "claude");
    assert_eq!((claude.sessions, claude.skipped), (2, 2));
    assert!(view.candidates.is_empty());
}

fn rollout(fx: &Fx, name: &str, meta: serde_json::Value) {
    let path = fx.home.join(".codex/sessions/2026/11/01").join(name);
    let lines = [
        json!({"type": "session_meta", "payload": meta}).to_string(),
        json!({"type": "response_item", "payload": {"type": "message", "role": "user"}})
            .to_string(),
    ];
    write(&path, &(lines.join("\n") + "\n"));
}

fn codex_state(fx: &Fx, roots: &[(&str, &Path)]) {
    let db = rusqlite::Connection::open(fx.home.join(".codex/state_5.sqlite")).unwrap();
    db.execute_batch(
        "CREATE TABLE threads (id TEXT PRIMARY KEY, project_id TEXT);
         CREATE TABLE project_roots (project_id TEXT, path TEXT, position INTEGER);",
    )
    .unwrap();
    for (i, (thread, root)) in roots.iter().enumerate() {
        let project = format!("p{i}");
        db.execute(
            "INSERT INTO threads VALUES (?1, ?2)",
            rusqlite::params![thread, project],
        )
        .unwrap();
        db.execute(
            "INSERT INTO project_roots VALUES (?1, ?2, 0)",
            rusqlite::params![project, root.to_string_lossy()],
        )
        .unwrap();
    }
}

#[test]
fn a_codex_chat_takes_its_project_from_the_database() {
    let fx = Fx::new();
    let shop = fx.repo(&fx.home.join("shop"));
    let chats = fx.dir(&fx.home.join("Documents/Codex/2026-11-01"));
    rollout(
        &fx,
        "rollout-a.jsonl",
        json!({"id": "t-filed", "cwd": chats}),
    );
    rollout(
        &fx,
        "rollout-b.jsonl",
        json!({"id": "t-loose", "cwd": chats}),
    );
    rollout(
        &fx,
        "rollout-c.jsonl",
        json!({"id": "t-shop", "cwd": shop, "source": "vscode"}),
    );
    rollout(
        &fx,
        "rollout-d.jsonl",
        json!({"id": "t-ttyl", "cwd": shop, "originator": "ttyl"}),
    );
    rollout(
        &fx,
        "rollout-e.jsonl",
        json!({"id": "t-sub", "cwd": shop, "source": {"subagent": {"review": 1}}}),
    );
    write(
        &fx.home
            .join(".codex/sessions/2025/01/01/rollout-f.jsonl.zst"),
        "zstd",
    );
    codex_state(&fx, &[("t-filed", &shop)]);

    let view = run(&fx.cfg()).view;

    let codex = row(&view, "codex");
    assert_eq!(
        (
            codex.sessions,
            codex.own,
            codex.skipped,
            codex.excluded,
            codex.in_project
        ),
        (6, 1, 2, 1, 2)
    );
    assert_eq!(counts(at(&view, &shop)), [("codex", 2)]);
    assert!(fx.root.join("data/scan/codex/state_5.sqlite").exists());
}

fn gemini_chat(fx: &Fx, name: &str, file: &str, owner: bool) {
    let mut lines = vec![json!({"sessionId": format!("g-{file}"), "projectHash": "h",
                                "startTime": "2026-12-01T00:00:00Z", "kind": "main"})
    .to_string()];
    if owner {
        lines.push(
            json!({"id": "1", "type": "user", "content": [{"text": "add a footer"}]}).to_string(),
        );
        lines.push(json!({"$set": {"lastUpdated": "2026-12-01T00:01:00Z"}}).to_string());
    }
    write(
        &fx.home
            .join(".gemini/tmp")
            .join(name)
            .join("chats")
            .join(file),
        &(lines.join("\n") + "\n"),
    );
}

#[test]
fn gemini_chats_map_to_folders_and_one_with_no_owner_message_is_skipped() {
    let fx = Fx::new();
    let shop = fx.repo(&fx.home.join("shop"));
    let blog = fx.repo(&fx.home.join("blog"));
    write(
        &fx.home.join(".gemini/projects.json"),
        &json!({"projects": {shop.to_string_lossy(): "shop", blog.to_string_lossy(): "blog"}})
            .to_string(),
    );
    let hashed = sha256_hex(&blog.to_string_lossy());
    gemini_chat(&fx, "shop", "session-1.jsonl", true);
    gemini_chat(&fx, "shop", "session-2.jsonl", false);
    gemini_chat(&fx, &hashed, "session-3.jsonl", true);
    gemini_chat(&fx, "unknown", "session-4.jsonl", true);

    let view = run(&fx.cfg()).view;

    let gemini = row(&view, "gemini");
    assert_eq!(
        (gemini.sessions, gemini.skipped, gemini.in_project),
        (4, 2, 2)
    );
    assert_eq!(counts(at(&view, &shop)), [("gemini", 1)]);
    assert_eq!(counts(at(&view, &blog)), [("gemini", 1)]);
}

fn sha256_hex(s: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(s.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// A linked worktree of `main` at `at`, as `git worktree add` leaves it.
fn worktree(main: &Path, at: &Path, name: &str) {
    let gitdir = main.join(".git/worktrees").join(name);
    write(&gitdir.join("commondir"), "../..\n");
    write(&at.join(".git"), &format!("gitdir: {}\n", gitdir.display()));
}

#[test]
fn a_linked_worktree_counts_toward_its_main_checkout() {
    let fx = Fx::new();
    let shop = fx.repo(&fx.home.join("shop"));
    let wt = fx.dir(&fx.home.join("shop-wt"));
    worktree(&shop, &wt, "shop-wt");
    fx.claude_in(&wt);
    fx.claude_in(&fx.dir(&shop.join("src")));

    let view = run(&fx.cfg()).view;

    assert_eq!(paths(&view), [shop.to_string_lossy()]);
    let c = at(&view, &shop);
    assert_eq!((c.sessions, c.worktrees), (2, 1));
    assert_eq!(c.repo.as_deref(), Some("acme/shop"));
    assert_eq!(row(&view, "claude").via_worktree, 1);
}

#[test]
fn a_bare_repositorys_worktree_stands_alone() {
    let fx = Fx::new();
    let bare = fx.home.join("shop.git");
    write(&bare.join("config"), "[core]\n\tbare = true\n");
    let wt = fx.dir(&fx.home.join("shop-main"));
    write(&bare.join("worktrees/main/commondir"), "../..\n");
    write(
        &wt.join(".git"),
        &format!("gitdir: {}\n", bare.join("worktrees/main").display()),
    );
    fx.claude_in(&wt);

    let view = run(&fx.cfg()).view;

    assert_eq!(paths(&view), [wt.to_string_lossy()]);
    assert_eq!(at(&view, &wt).worktrees, 0);
}

#[test]
fn a_submodule_and_a_plain_folder_are_projects_of_their_own() {
    let fx = Fx::new();
    let shop = fx.repo(&fx.home.join("shop"));
    let lib = fx.dir(&shop.join("lib"));
    write(&shop.join(".git/modules/lib/config"), "[core]\n");
    write(&lib.join(".git"), "gitdir: ../.git/modules/lib\n");
    let notes = fx.dir(&fx.home.join("notes"));
    fx.claude_in(&shop);
    fx.claude_in(&lib);
    fx.claude_in(&notes);

    let view = run(&fx.cfg()).view;

    let mut found = paths(&view);
    found.sort();
    let mut want: Vec<String> = [&notes, &shop, &lib]
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    want.sort();
    assert_eq!(found, want);
    assert_eq!(at(&view, &notes).repo, None);
    assert_ne!(at(&view, &lib).key, at(&view, &shop).key);
}

#[test]
#[cfg(unix)]
fn a_symlinked_path_to_a_checkout_is_the_same_project() {
    let fx = Fx::new();
    let shop = fx.repo(&fx.home.join("shop"));
    let link = fx.home.join("work-shop");
    std::os::unix::fs::symlink(&shop, &link).unwrap();
    fx.claude_in(&shop);
    fx.claude_in(&link);

    let view = run(&fx.cfg()).view;

    assert_eq!(view.candidates.len(), 1);
    assert_eq!(at(&view, &shop).sessions, 2);
}

#[test]
fn a_gone_folder_joins_the_project_above_it_when_there_is_one() {
    let fx = Fx::new();
    let shop = fx.repo(&fx.home.join("shop"));
    let notes = fx.dir(&fx.home.join("notes"));
    let scratch = fx.dir(&fx.home.join("scratch"));
    fx.claude_in(&shop.join(".claude/worktrees/gone-1"));
    fx.claude_in(&notes);
    fx.claude_in(&notes.join("old-draft"));
    fx.claude_in(&scratch.join("old"));
    fx.claude_in(&fx.home.join("vanished/project"));

    let view = run(&fx.cfg()).view;

    let mut found = paths(&view);
    found.sort();
    let mut want = vec![
        notes.to_string_lossy().into_owned(),
        shop.to_string_lossy().into_owned(),
    ];
    want.sort();
    assert_eq!(
        found, want,
        "a plain folder takes a gone one only when it is a project itself"
    );
    assert_eq!(at(&view, &shop).sessions, 1);
    assert_eq!(at(&view, &notes).sessions, 2);
    let claude = row(&view, "claude");
    assert_eq!((claude.gone, claude.in_project), (4, 1));
}

#[test]
#[cfg(unix)]
fn every_exclusion_leaves_its_folder_out_as_given_and_through_a_link() {
    let fx = Fx::new();
    let downloads = fx.dir(&fx.home.join("Downloads/zip"));
    for folder in [
        PathBuf::from("/"),
        fx.home.clone(),
        fx.dir(&fx.root.join("tmp/t5/x")),
        downloads.clone(),
        fx.dir(&fx.home.join("Documents/Codex/2026-11-01")),
        fx.dir(&fx.root.join("data/mates/m_1")),
        fx.dir(&fx.home.join("ttyl/memory/shop")),
        fx.dir(&fx.home.join("ttyl/profiles/default")),
    ] {
        fx.claude_in(&folder);
    }
    let link = fx.home.join("zip-link");
    std::os::unix::fs::symlink(&downloads, &link).unwrap();
    fx.claude_in(&link);
    let allowed = fx.dir(&fx.root.join("tmp/r1"));
    write(&allowed.join(".git/config"), "");
    fx.claude_in(&allowed);
    let mut cfg = fx.cfg();
    cfg.rules = Rules::new(
        &fx.home,
        fx.excluded(),
        Some(&fx.root.join("tmp/r").to_string_lossy()),
    );

    let view = run(&cfg).view;

    assert_eq!(paths(&view), [allowed.to_string_lossy()]);
    assert_eq!(row(&view, "claude").excluded, 9);
}

#[test]
#[cfg(unix)]
fn a_folder_that_never_answers_is_skipped_within_its_timeout() {
    let fx = Fx::new();
    let stuck = fx.dir(&fx.home.join("stuck"));
    let fifo = stuck.join(".git");
    let made = std::process::Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap();
    assert!(made.success());
    let shop = fx.repo(&fx.home.join("shop"));
    fx.claude_in(&stuck);
    fx.claude_in(&shop);
    let mut cfg = fx.cfg();
    cfg.probe_limit = Duration::from_millis(500);

    let started = Instant::now();
    let view = run(&cfg).view;
    let first = started.elapsed();
    let started = Instant::now();
    let again = run(&cfg).view;
    let second = started.elapsed();
    // Lets the probe still waiting on the FIFO finish.
    std::thread::spawn(move || {
        let _ = std::fs::OpenOptions::new().write(true).open(fifo);
    });

    assert!(
        first >= cfg.probe_limit && first < Duration::from_secs(5),
        "{first:?}"
    );
    assert!(
        second < cfg.probe_limit,
        "skipped, not waited for again: {second:?}"
    );
    for v in [&view, &again] {
        assert_eq!(paths(v), [shop.to_string_lossy()]);
        assert!(v.truncated);
        assert_eq!(row(v, "claude").skipped, 1);
    }
}

#[test]
fn an_unchanged_file_is_not_read_again() {
    let fx = Fx::new();
    let a = fx.dir(&fx.home.join("proj-a"));
    let b = fx.dir(&fx.home.join("proj-b"));
    let id = fx.uuid();
    let file = fx.claude_file(&id, &[user(&id, &a)]);
    let mtime = std::fs::metadata(&file).unwrap().modified().unwrap();
    assert_eq!(paths(&run(&fx.cfg()).view), [a.to_string_lossy()]);

    // Same size, same mtime: the cache answers without opening it.
    let text = std::fs::read_to_string(&file)
        .unwrap()
        .replace("proj-a", "proj-b");
    std::fs::write(&file, text).unwrap();
    set_mtime(&file, mtime);
    assert_eq!(paths(&run(&fx.cfg()).view), [a.to_string_lossy()]);

    set_mtime(&file, mtime + Duration::from_secs(1));
    assert_eq!(paths(&run(&fx.cfg()).view), [b.to_string_lossy()]);
    assert!(fx.root.join("data/scan-cache.json").exists());
}

#[test]
fn a_file_with_no_folder_in_its_first_megabyte_truncates_the_view() {
    let fx = Fx::new();
    let shop = fx.repo(&fx.home.join("shop"));
    let id = fx.uuid();
    let big = json!({"type": "file-history-snapshot", "blob": "x".repeat(MAX_TOP as usize)});
    fx.claude_file(&id, &[big, user(&id, &shop)]);

    let view = run(&fx.cfg()).view;

    assert!(view.truncated);
    assert!(view.candidates.is_empty());
    assert_eq!(row(&view, "claude").skipped, 1);
}

#[test]
fn a_folder_record_past_a_megabyte_is_read_whole_when_it_starts_early() {
    let fx = Fx::new();
    let shop = fx.repo(&fx.home.join("shop"));
    let id = fx.uuid();
    // The folder comes after the message, past the first megabyte.
    let image = "i".repeat(MAX_TOP as usize + 4096);
    let first = format!(
        r#"{{"type":"user","message":{{"content":[{{"type":"image","data":"{image}"}}]}},"cwd":{},"sessionId":"{id}"}}"#,
        json!(shop)
    );
    fx.claude_raw(&id, &[json!({"type": "ai-title"}).to_string(), first]);

    let view = run(&fx.cfg()).view;

    assert!(!view.truncated);
    assert_eq!(counts(at(&view, &shop)), [("claude", 1)]);
}

#[test]
fn candidates_come_newest_first_and_only_new_recent_ones_are_ticked() {
    let fx = Fx::new();
    let fresh = fx.repo(&fx.home.join("fresh"));
    let known = fx.repo(&fx.home.join("known"));
    let old = fx.repo(&fx.home.join("old"));
    fx.claude_in(&fresh);
    let id = fx.claude_in(&known);
    set_mtime(
        &fx.home.join(format!(".claude/projects/-slug/{id}.jsonl")),
        days_ago(1),
    );
    let id = fx.claude_in(&old);
    set_mtime(
        &fx.home.join(format!(".claude/projects/-slug/{id}.jsonl")),
        days_ago(40),
    );
    let wt = fx.dir(&fx.home.join("known-wt"));
    worktree(&known, &wt, "known-wt");
    let mut cfg = fx.cfg();
    cfg.workspaces = vec![(7, vec![fx.home.join("elsewhere")]), (4, vec![wt])];

    let view = run(&cfg).view;

    let order: Vec<(String, u32, bool, Option<u32>)> = view
        .candidates
        .iter()
        .map(|c| (c.name.clone(), c.recent, c.ticked, c.workspace))
        .collect();
    assert_eq!(
        order,
        [
            ("fresh".into(), 1, true, None),
            ("known".into(), 1, false, Some(4)),
            ("old".into(), 0, false, None),
        ]
    );
}

/// Every file under `dir`: its size and mtime.
fn snapshot(dir: &Path) -> BTreeMap<PathBuf, (u64, SystemTime)> {
    let mut out = BTreeMap::new();
    let mut dirs = vec![dir.to_path_buf()];
    while let Some(d) = dirs.pop() {
        for e in std::fs::read_dir(&d).unwrap().flatten() {
            // Not `e.metadata()`: on Windows that is the copy in the parent
            // folder's listing, which NTFS brings up to date late.
            let m = std::fs::symlink_metadata(e.path()).unwrap();
            if m.is_dir() {
                dirs.push(e.path());
            }
            out.insert(e.path(), (m.len(), m.modified().unwrap()));
        }
    }
    out
}

#[test]
fn the_scan_writes_nothing_in_an_agents_home() {
    let fx = Fx::new();
    let shop = fx.repo(&fx.home.join("shop"));
    let chats = fx.dir(&fx.home.join("Documents/Codex/c"));
    fx.claude_in(&shop);
    rollout(&fx, "rollout-a.jsonl", json!({"id": "t-1", "cwd": chats}));
    codex_state(&fx, &[("t-1", &shop)]);
    write(
        &fx.home.join(".gemini/projects.json"),
        &json!({"projects": {shop.to_string_lossy(): "shop"}}).to_string(),
    );
    gemini_chat(&fx, "shop", "session-1.jsonl", true);
    let homes = [".claude", ".codex", ".gemini"].map(|h| fx.home.join(h));
    let before: Vec<_> = homes.iter().map(|h| snapshot(h)).collect();

    let first = run(&fx.cfg()).view;
    let again = run(&fx.cfg()).view;

    let after: Vec<_> = homes.iter().map(|h| snapshot(h)).collect();
    assert_eq!(before, after);
    assert_eq!(
        counts(at(&first, &shop)),
        [("claude", 1), ("codex", 1), ("gemini", 1)]
    );
    assert_eq!(first.candidates, again.candidates);
}

#[test]
fn ttyls_own_sessions_are_left_out_an_imported_one_counts_and_a_project_is_marked() {
    let fx = Fx::new();
    let core = Core::new(
        crate::core::Config {
            data_dir: fx.root.join("data"),
            profiles_dir: fx.root.join("profiles"),
            memory_dir: fx.root.join("memory"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        Arc::new(crate::engine::ManualEngine),
        crate::db::open_memory().unwrap(),
    )
    .unwrap();
    let shop = fx.repo(&fx.home.join("shop"));
    let [by_session, by_ledger, by_resume, imported, _theirs] =
        [(); 5].map(|_| fx.claude_in(&shop));
    {
        let inner = core.lock();
        inner
            .db
            .execute(
                "INSERT INTO sessions (id, workspace, title, state, agent, native_id, created_at, updated_at)
                 VALUES ('s_1', 1, 'login', 'done', 'claude', ?1, 0, 0)",
                [&by_session],
            )
            .unwrap();
        // An import brought this one in: it is still the owner's.
        inner
            .db
            .execute(
                "INSERT INTO sessions (id, workspace, title, state, agent, native_id, created_at, updated_at)
                 VALUES ('s_2', 3, 'cart', 'backlog', 'claude', ?1, 0, 0)",
                [&imported],
            )
            .unwrap();
        inner
            .db
            .execute(
                "INSERT INTO imports (session_id, agent, native_id, source, stamp, history, folder,
                                      gone, last_active, imported_at)
                 VALUES ('s_2', 'claude', ?1, 'f', '1:1:1:1', 'full', ?2, 0, 0, 0)",
                rusqlite::params![imported, shop.to_string_lossy()],
            )
            .unwrap();
        inner
            .db
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS native_ids (agent TEXT, native_id TEXT,
                                                        PRIMARY KEY (agent, native_id))",
            )
            .unwrap();
        inner
            .db
            .execute("INSERT INTO native_ids VALUES ('claude', ?1)", [&by_ledger])
            .unwrap();
        inner
            .db
            .execute(
                "INSERT INTO workspaces (n, dirs, updated_at) VALUES (3, ?1, 0)",
                [json!([shop]).to_string()],
            )
            .unwrap();
    }
    write(
        &fx.root.join("data/mates/m_1/sdk/session"),
        &format!("{by_resume}\n"),
    );
    let cfg = core.scan_config().at_home(&fx.home, fx.excluded());

    let view = run(&cfg).view;

    let claude = row(&view, "claude");
    assert_eq!((claude.own, claude.in_project), (3, 2));
    let c = at(&view, &shop);
    assert_eq!((c.workspace, c.ticked), (Some(3), false));
    assert_eq!(c.workspaces, [3]);
}

#[test]
fn a_checkout_lists_every_project_that_covers_it_once_in_number_order() {
    let fx = Fx::new();
    let shop = fx.repo(&fx.home.join("shop"));
    let src = fx.dir(&shop.join("src"));
    fx.claude_in(&shop);
    let mut cfg = fx.cfg();
    cfg.workspaces = vec![(7, vec![shop.clone()]), (3, vec![shop.clone(), src])];

    let view = run(&cfg).view;
    let candidate = at(&view, &shop);
    assert_eq!(candidate.workspaces, [3, 7]);
    assert_eq!(candidate.workspace, Some(3));
    assert!(!candidate.ticked);
}

fn listed(id: &str, cwd: Option<&Path>, days: i64) -> acp::Listed {
    acp::Listed {
        id: id.into(),
        cwd: cwd.map(|p| p.to_string_lossy().into_owned()),
        title: None,
        updated_at: Some(crate::util::now_ms() - days * DAY_MS),
    }
}

#[test]
fn an_acp_list_folds_into_the_candidates_through_the_same_rules() {
    let fx = Fx::new();
    let shop = fx.repo(&fx.home.join("shop"));
    let src = fx.dir(&shop.join("src"));
    fx.claude_in(&shop);
    let site = fx.repo(&fx.home.join("site"));
    // Where the probes ran, and where ttyld runs the helper: both left out.
    let probe = fx.dir(&fx.root.join("tmp/t5/acp/antigravity"));
    let scan = fx.dir(&fx.root.join("data/scan"));
    let mut cfg = fx.cfg();
    cfg.own.insert("ag-mine".into());
    cfg.acp = vec![
        acp::Listing {
            agent: "antigravity",
            sessions: Ok(vec![
                listed("ag-1", Some(&shop), 1),
                listed("ag-2", Some(&src), 40),
                listed("ag-3", Some(&probe), 1),
                listed("ag-4", Some(&scan), 1),
                listed("ag-mine", Some(&site), 1),
                listed("ag-5", None, 1),
            ]),
        },
        acp::Listing {
            agent: "opencode",
            sessions: Ok(vec![listed("oc-1", Some(&site), 2)]),
        },
    ];

    let view = run(&cfg).view;

    assert_eq!(
        counts(at(&view, &shop)),
        [("antigravity", 2), ("claude", 1)]
    );
    assert_eq!(at(&view, &shop).recent, 2);
    assert_eq!(counts(at(&view, &site)), [("opencode", 1)]);
    let ag = row(&view, "antigravity");
    assert_eq!(
        (
            ag.sessions,
            ag.in_project,
            ag.recent,
            ag.excluded,
            ag.own,
            ag.skipped
        ),
        (6, 2, 1, 2, 1, 1)
    );
    assert!(!view.truncated);
}

#[test]
fn an_agent_that_couldnt_list_is_named_with_why_and_gets_no_row() {
    let fx = Fx::new();
    let shop = fx.repo(&fx.home.join("shop"));
    fx.claude_in(&shop);
    let mut cfg = fx.cfg();
    cfg.acp = vec![acp::Listing {
        agent: "cursor",
        sessions: Err(ListFailure::SignedOut),
    }];

    let view = run(&cfg).view;

    assert_eq!(
        view.unlisted,
        [Unlisted {
            agent: "cursor".into(),
            why: ListFailure::SignedOut
        }]
    );
    // The files' part is whole: `unlisted` says what is missing.
    assert!(!view.truncated);
    assert_eq!(paths(&view), [shop.to_string_lossy()]);
    assert!(view.agents.iter().all(|a| a.agent != "cursor"));
}

/// 5.5: each ACP agent's list folds into what the files found, one at a
/// time, as a streamed scan's events carry them.
#[test]
fn folding_one_list_at_a_time_ends_where_one_run_does() {
    let fx = Fx::new();
    let shop = fx.repo(&fx.home.join("shop"));
    let site = fx.repo(&fx.home.join("site"));
    fx.claude_in(&shop);
    let mut cfg = fx.cfg();
    cfg.acp = vec![
        acp::Listing {
            agent: "antigravity",
            sessions: Ok(vec![
                listed("ag-1", Some(&shop), 1),
                listed("ag-2", Some(&site), 2),
            ]),
        },
        acp::Listing {
            agent: "opencode",
            sessions: Err(ListFailure::TimedOut),
        },
    ];

    let mut scan = Scan::files(&cfg);
    let files = scan.survey(&cfg).view;
    assert_eq!(paths(&files), [shop.to_string_lossy()]);
    assert!(files.agents.iter().all(|a| a.agent != "antigravity"));
    scan.fold(&cfg, &cfg.acp[0]);
    let one = scan.survey(&cfg).view;
    assert_eq!(counts(at(&one, &shop)), [("claude", 1), ("antigravity", 1)]);
    assert_eq!(counts(at(&one, &site)), [("antigravity", 1)]);
    // The tally starts over each time: a second look counts nothing twice.
    assert_eq!(scan.survey(&cfg).view.candidates, one.candidates);
    scan.fold(&cfg, &cfg.acp[1]);
    let both = scan.survey(&cfg).view;

    let all = run(&cfg).view;
    assert_eq!(both.candidates, all.candidates);
    assert_eq!(both.agents, all.agents);
    assert_eq!(both.unlisted, all.unlisted);
    assert_eq!(all.unlisted[0].why, ListFailure::TimedOut);
}

#[test]
#[cfg(unix)]
fn the_scan_never_reads_agent_credential_files() {
    use std::os::unix::fs::PermissionsExt;

    let fx = Fx::new();
    let shop = fx.repo(&fx.home.join("shop"));
    fx.claude_in(&shop);

    let canaries = [
        fx.home.join(".claude/.credentials.json"),
        fx.home.join(".codex/auth.json"),
        fx.home.join(".gemini/google_accounts.json"),
    ];
    for canary in &canaries {
        write(canary, "corrupt\0secret");
        std::fs::set_permissions(canary, std::fs::Permissions::from_mode(0o000)).unwrap();
    }

    let view = run(&fx.cfg()).view;

    for canary in &canaries {
        let _ = std::fs::set_permissions(canary, std::fs::Permissions::from_mode(0o600));
    }

    assert!(!view.truncated);
    assert_eq!(paths(&view), [shop.to_string_lossy()]);
    assert_eq!(counts(at(&view, &shop)), [("claude", 1)]);
}

fn family_meta(home: &Path, rel: &str, cwd: &Path, title: &str, conversation: bool) {
    write(
        &home.join(rel),
        &json!({
            "schemaVersion": 1,
            "cwd": cwd,
            "title": title,
            "hasConversation": conversation,
        })
        .to_string(),
    );
}

/// Cursor only, Grok Build only, and both: all of them Cursor sessions,
/// in one row. An empty chat is not a session.
#[test]
fn cursor_and_grok_build_sessions_come_from_whichever_homes_exist() {
    let id = "11111111-1111-4111-8111-111111111111";
    let other = "22222222-2222-4222-8222-222222222222";
    let empty = "33333333-3333-4333-8333-333333333333";

    let cursor_only = Fx::new();
    let shop = cursor_only.repo(&cursor_only.home.join("shop"));
    family_meta(
        &cursor_only.home,
        &format!(".cursor/acp-sessions/{id}/meta.json"),
        &shop,
        "Cursor chat",
        true,
    );
    let view = run(&cursor_only.cfg()).view;
    assert_eq!(counts(at(&view, &shop)), [("cursor", 1)]);
    assert!(view.agents.iter().all(|a| a.agent != "grok"));

    let grok_only = Fx::new();
    let shop = grok_only.repo(&grok_only.home.join("shop"));
    family_meta(
        &grok_only.home,
        &format!(".grok/acp-sessions/{id}/meta.json"),
        &shop,
        "Grok chat",
        true,
    );
    let view = run(&grok_only.cfg()).view;
    assert_eq!(counts(at(&view, &shop)), [("cursor", 1)]);
    assert!(view.agents.iter().all(|a| a.agent != "grok"));

    let both = Fx::new();
    let shop = both.repo(&both.home.join("shop"));
    family_meta(
        &both.home,
        &format!(".cursor/acp-sessions/{id}/meta.json"),
        &shop,
        "Cursor chat",
        true,
    );
    family_meta(
        &both.home,
        &format!(".cursor/acp-sessions/{empty}/meta.json"),
        &shop,
        "empty",
        false,
    );
    family_meta(
        &both.home,
        &format!(".grok/chats/ab/{other}/meta.json"),
        &shop,
        "Grok chat",
        true,
    );
    let view = run(&both.cfg()).view;
    assert_eq!(counts(at(&view, &shop)), [("cursor", 2)]);
    assert!(view.agents.iter().all(|a| a.agent != "grok"));
}
