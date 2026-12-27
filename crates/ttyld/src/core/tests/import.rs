//! The import against fixture homes in a
//! temporary folder: projects, one backlog session per conversation with
//! its title, folder and history, and an import that converges however
//! often it runs and wherever it stopped.

use std::cell::{Cell, RefCell};
use std::time::{Duration, SystemTime};

use serde_json::{json, Value};

use super::*;
use crate::core::scan::{self, Listed, Listing, ScanConfig};
use crate::engine::{Engine, LaunchSpec};
use ttyl_api::api::{ImportProgress, ImportProject, ImportRequest, ImportState, SessionView};

const DAY: i64 = 86_400_000;

/// Starts no mate; the ACP helper prints `answer.json` from the fixture,
/// or fails when there is none, and keeps each request in `loads`. A
/// quick call (5.7's team) keeps its question in `asked.json` and counts
/// itself in `asks`, waits while there is a `hold`, then prints
/// `team.json`, or fails when there is none.
struct Helper(PathBuf);

impl Engine for Helper {
    fn start(&self, _spec: &LaunchSpec) -> anyhow::Result<()> {
        Ok(())
    }
    fn stop(&self, _mate_id: &str) {}
    fn alive(&self, _mate_id: &str) -> Option<bool> {
        None
    }
    fn quick_command(&self) -> Option<std::process::Command> {
        let root = self.0.display();
        let mut c = std::process::Command::new("/bin/sh");
        c.args([
            "-c",
            &format!(
                r#"if [ "$TTYL_ASK" = 1 ]; then
                     cat > '{root}/asked.json'; echo >> '{root}/asks'
                     while [ -e '{root}/hold' ]; do sleep 0.02; done
                     cat '{root}/team.json'
                   else
                     cat >> '{root}/loads'; echo >> '{root}/loads'; cat '{root}/answer.json'
                   fi"#
            ),
        ]);
        Some(c)
    }
}

pub(super) struct Fx {
    _dir: tempfile::TempDir,
    pub(super) root: PathBuf,
    home: PathBuf,
    pub(super) core: Arc<Core>,
    n: Cell<u32>,
    /// What the ACP agents list, by agent.
    pub(super) listed: RefCell<Vec<(&'static str, Vec<Listed>)>>,
}

impl Fx {
    pub(super) fn new() -> Fx {
        let dir = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        let home = root.join("home");
        std::fs::create_dir_all(&home).unwrap();
        let core = Core::new(
            Config {
                data_dir: root.join("data"),
                profiles_dir: root.join("profiles"),
                memory_dir: root.join("memory"),
                channel_command: vec!["bun".into(), "channel.ts".into()],
            },
            Arc::new(Helper(root.clone())),
            crate::db::open_memory().unwrap(),
        )
        .unwrap();
        Fx {
            _dir: dir,
            root,
            home,
            core,
            n: Cell::new(0),
            listed: RefCell::default(),
        }
    }

    /// The scan the import runs: the fixture's homes, and what the ACP
    /// agents list.
    fn cfg(&self) -> ScanConfig {
        let mut cfg = self
            .core
            .scan_config()
            .at_home(&self.home, vec![self.root.join("tmp")]);
        cfg.acp = self
            .listed
            .borrow()
            .iter()
            .map(|&(agent, ref sessions)| Listing {
                agent,
                sessions: Ok(sessions.clone()),
            })
            .collect();
        cfg
    }

    /// A git checkout.
    pub(super) fn repo(&self, name: &str) -> PathBuf {
        let path = self.home.join(name);
        write(&path.join(".git/config"), "[core]\n\tbare = false\n");
        path
    }

    fn uuid(&self) -> String {
        self.n.set(self.n.get() + 1);
        let n = self.n.get();
        format!("{n:08x}-0000-4000-8000-{n:012x}")
    }

    /// A Claude transcript filed under the slug of `under`.
    fn claude_under(&self, under: &Path, id: &str, records: &[Value]) -> PathBuf {
        let slug: String = under
            .to_string_lossy()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .collect();
        let path = self
            .home
            .join(".claude/projects")
            .join(slug)
            .join(format!("{id}.jsonl"));
        let lines: Vec<String> = records.iter().map(Value::to_string).collect();
        write(&path, &(lines.join("\n") + "\n"));
        path
    }

    /// A Claude session in `cwd`: the owner asks `ask`, the agent answers.
    pub(super) fn claude(&self, cwd: &Path, ask: &str) -> (String, PathBuf) {
        let id = self.uuid();
        let path = self.claude_under(
            cwd,
            &id,
            &[
                owner(&id, cwd, ask, 1),
                reply(&id, cwd, &format!("msg_{id}"), "On it.", 2),
            ],
        );
        (id, path)
    }

    /// The scan's key for the checkout at `path`.
    fn key(&self, path: &Path) -> String {
        let path = path.to_string_lossy();
        scan::run(&self.cfg())
            .view
            .candidates
            .into_iter()
            .find(|c| c.path == path)
            .unwrap_or_else(|| panic!("no candidate at {path}"))
            .key
    }

    /// Imports the checkouts at `paths` and returns the progress it sent.
    pub(super) async fn import(&self, projects: &[(&Path, Option<u32>)]) -> Vec<ImportProgress> {
        let req = ImportRequest {
            projects: projects
                .iter()
                .map(|(path, workspace)| ImportProject {
                    key: self.key(path),
                    workspace: *workspace,
                })
                .collect(),
        };
        let mut rx = self.core.event_sender().subscribe();
        let grew = self.core.run_import(&req, self.cfg()).await;
        self.core.propose_teams(grew).await;
        let mut out = Vec::new();
        while let Ok(ev) = rx.try_recv() {
            if let StreamEvent::Import { progress } = ev {
                out.push(progress);
            }
        }
        out
    }

    /// Imports one checkout and returns how it ended.
    pub(super) async fn import_one(&self, path: &Path) -> ImportProgress {
        let end = self.import(&[(path, None)]).await.pop().unwrap();
        assert_eq!(end.state, ImportState::Done, "{end:?}");
        end
    }

    pub(super) fn sessions(&self, n: u32) -> Vec<SessionView> {
        self.core.workspace_sessions(n, None, 500).unwrap()
    }

    fn by_title(&self, n: u32, title: &str) -> SessionView {
        self.sessions(n)
            .into_iter()
            .find(|s| s.title == title)
            .unwrap_or_else(|| panic!("no session {title:?}"))
    }

    /// A session's history, oldest first.
    fn history(&self, session: &str) -> Vec<String> {
        let inner = self.core.lock();
        let mut stmt = inner
            .db
            .prepare(
                "SELECT text FROM messages WHERE session_id = ?1 AND mate_id = '' ORDER BY seq",
            )
            .unwrap();
        stmt.query_map([session], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    fn count(&self, sql: &str) -> i64 {
        self.core
            .lock()
            .db
            .query_row(sql, [], |r| r.get(0))
            .unwrap()
    }

    /// Every backlog session's agent, native id and message count.
    fn backlog(&self) -> Vec<(String, String, i64)> {
        let inner = self.core.lock();
        let mut stmt = inner
            .db
            .prepare(
                "SELECT s.agent, s.native_id, (SELECT count(*) FROM messages m WHERE m.session_id = s.id)
                 FROM sessions s WHERE s.state = 'backlog' ORDER BY s.native_id",
            )
            .unwrap();
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    fn workspaces(&self) -> Vec<u32> {
        workspaces::rows(&self.core.lock().db)
    }
}

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn append(path: &Path, records: &[Value]) {
    use std::io::Write as _;
    let mut f = std::fs::OpenOptions::new().append(true).open(path).unwrap();
    for r in records {
        writeln!(f, "{r}").unwrap();
    }
}

fn set_mtime(path: &Path, days_ago: i64) {
    let at = SystemTime::now() - Duration::from_millis((days_ago * DAY) as u64);
    std::fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(at)
        .unwrap();
}

/// An RFC 3339 time `n` minutes into 1 Dec 2026.
fn minute(n: i64) -> String {
    chrono::DateTime::from_timestamp_millis(1_795_996_800_000 + n * 60_000)
        .unwrap()
        .to_rfc3339()
}

fn owner(id: &str, cwd: &Path, text: &str, at: i64) -> Value {
    json!({"type": "user", "cwd": cwd, "sessionId": id, "timestamp": minute(at),
           "message": {"role": "user", "content": text}})
}

fn reply(id: &str, cwd: &Path, msg: &str, text: &str, at: i64) -> Value {
    json!({"type": "assistant", "cwd": cwd, "sessionId": id, "timestamp": minute(at),
           "message": {"id": msg, "role": "assistant",
                       "content": [{"type": "text", "text": text}]}})
}

/// A Codex rollout in `cwd`.
fn rollout(fx: &Fx, id: &str, cwd: &Path, said: &[(&str, &str)]) -> PathBuf {
    let path = fx
        .home
        .join(format!(".codex/sessions/2026/12/01/rollout-{id}.jsonl"));
    let mut lines = vec![json!({"type": "session_meta", "timestamp": minute(0),
                                "payload": {"id": id, "cwd": cwd, "originator": "codex_cli"}})
    .to_string()];
    for (i, (role, text)) in said.iter().enumerate() {
        let kind = if *role == "user" {
            "input_text"
        } else {
            "output_text"
        };
        lines.push(
            json!({"type": "response_item", "timestamp": minute(i as i64 + 1),
                   "payload": {"type": "message", "role": role,
                               "content": [{"type": kind, "text": text}]}})
            .to_string(),
        );
    }
    write(&path, &(lines.join("\n") + "\n"));
    path
}

/// A Gemini CLI chat in `folder`, registered in `projects.json`.
fn gemini(fx: &Fx, folder: &Path, id: &str, said: &[(&str, &str)]) -> PathBuf {
    write(
        &fx.home.join(".gemini/projects.json"),
        &json!({"projects": {folder.to_string_lossy(): "shop"}}).to_string(),
    );
    let path = fx
        .home
        .join(format!(".gemini/tmp/shop/chats/session-{id}.jsonl"));
    // Gemini CLI opens each chat with a context of its own in the owner's
    // place.
    let mut lines = vec![
        json!({"sessionId": id, "kind": "main"}).to_string(),
        json!({"type": "user", "content": [{"text": "<session_context>\nThis is the Gemini CLI."}]})
            .to_string(),
    ];
    for (i, (kind, text)) in said.iter().enumerate() {
        let content = if *kind == "user" {
            json!([{"text": text}])
        } else {
            json!(text)
        };
        lines.push(
            json!({"type": kind, "timestamp": minute(i as i64), "content": content}).to_string(),
        );
    }
    write(&path, &(lines.join("\n") + "\n"));
    path
}

#[tokio::test]
async fn an_import_makes_the_project_and_one_backlog_session_per_conversation() {
    let fx = Fx::new();
    let shop = fx.repo("shop");
    let web = shop.join("web");
    std::fs::create_dir_all(&web).unwrap();
    // A conversation and its resume: the newer file carries the older id.
    let (older, older_path) = fx.claude(&shop, "fix the login redirect");
    set_mtime(&older_path, 2);
    let resumed = fx.uuid();
    let resumed_path = fx.claude_under(
        &shop,
        &resumed,
        &[
            owner(&older, &shop, "fix the login redirect", 1),
            reply(&older, &shop, "msg_a", "On it.", 2),
            owner(&resumed, &shop, "and the logout path", 3),
            json!({"type": "assistant", "isApiErrorMessage": true, "sessionId": resumed,
                   "message": {"content": [{"type": "text", "text": "API Error: overloaded"}]}}),
            reply(&resumed, &shop, "msg_b", "Both fixed.", 4),
            json!({"type": "custom-title", "customTitle": "Login fix", "sessionId": resumed}),
        ],
    );
    set_mtime(&resumed_path, 1);
    // 250 messages, with no title of its own.
    let long = fx.uuid();
    let said: Vec<Value> = (0..250)
        .map(|i| match i % 2 {
            0 => owner(&long, &shop, &format!("message {i}"), i),
            _ => reply(
                &long,
                &shop,
                &format!("msg_{i}"),
                &format!("message {i}"),
                i,
            ),
        })
        .collect();
    fx.claude_under(&shop, &long, &said);
    // Moved to web, and filed under web's slug: it resumes there.
    let moved = fx.uuid();
    fx.claude_under(
        &web,
        &moved,
        &[
            owner(&moved, &shop, "split the checkout page", 1),
            json!({"type": "relocated", "relocatedCwd": web, "sessionId": moved}),
            reply(&moved, &web, "msg_m", "Split.", 2),
        ],
    );
    rollout(
        &fx,
        "th-cart",
        &shop,
        &[
            ("user", "the cart totals are off"),
            ("assistant", "Rounding."),
        ],
    );
    write(
        &fx.home.join(".codex/session_index.jsonl"),
        &(json!({"id": "th-cart", "thread_name": "Cart totals"}).to_string() + "\n"),
    );
    gemini(
        &fx,
        &shop,
        "g-1",
        &[
            ("user", "why is the build slow\nit takes minutes"),
            ("gemini", "Cold cache."),
        ],
    );
    // Older than 30 days: left where it is.
    let (_, stale) = fx.claude(&shop, "an old question");
    set_mtime(&stale, 40);

    let progress = fx.import(&[(&shop, None)]).await;

    let end = progress.last().unwrap();
    let n = end.workspace.unwrap();
    assert_eq!(
        (end.state, end.done, end.of, end.added, end.refreshed),
        (ImportState::Done, 5, 6, 5, 0),
        "six files in 30 days are five conversations"
    );
    assert_eq!(
        (progress[0].state, progress[0].done, progress[0].workspace),
        (ImportState::Running, 0, Some(n))
    );
    let made = fx.core.workspace(n).unwrap();
    assert_eq!(
        (made.name.as_deref(), made.dirs.clone(), made.worktrees),
        (Some("shop"), vec![shop.display().to_string()], false)
    );
    let mut got: Vec<(String, String, String)> = fx
        .sessions(n)
        .into_iter()
        .map(|s| {
            assert_eq!(
                (s.state, s.mate_id.as_deref()),
                (SessionState::Backlog, None)
            );
            let from = s.imported.unwrap();
            (s.agent, s.title, from.folder)
        })
        .collect();
    got.sort();
    let at = |p: &Path| p.display().to_string();
    assert_eq!(
        got,
        [
            ("claude".into(), "Login fix".into(), at(&shop)),
            ("claude".into(), "message 0".into(), at(&shop)),
            ("claude".into(), "split the checkout page".into(), at(&web)),
            ("codex".into(), "Cart totals".into(), at(&shop)),
            ("gemini".into(), "why is the build slow".into(), at(&shop)),
        ]
    );
    let login = fx.by_title(n, "Login fix");
    assert_eq!(
        fx.history(&login.id),
        [
            "fix the login redirect",
            "On it.",
            "and the logout path",
            "Both fixed."
        ]
    );
    let kept = fx.history(&fx.by_title(n, "message 0").id);
    assert_eq!(kept.len(), 200);
    assert_eq!(kept[..3], ["message 0", "message 51", "message 52"]);
    assert_eq!(kept[199], "message 249");
    let native: String = fx
        .core
        .lock()
        .db
        .query_row(
            "SELECT native_id FROM imports WHERE session_id = ?1",
            [&login.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        native, resumed,
        "the newest file stands for its conversation"
    );
}

#[tokio::test]
async fn a_second_import_adds_nothing() {
    let fx = Fx::new();
    let shop = fx.repo("shop");
    fx.claude(&shop, "fix the login redirect");
    gemini(&fx, &shop, "g-1", &[("user", "why is the build slow")]);
    fx.import_one(&shop).await;
    let before = (
        fx.backlog(),
        fx.workspaces(),
        fx.count("SELECT count(*) FROM messages"),
    );

    let again = fx.import_one(&shop).await;

    assert_eq!((again.done, again.added, again.refreshed), (2, 0, 0));
    assert_eq!(again.unchanged, 2);
    assert_eq!(
        (
            fx.backlog(),
            fx.workspaces(),
            fx.count("SELECT count(*) FROM messages")
        ),
        before
    );
}

#[tokio::test]
async fn a_changed_transcript_refreshes_its_session_only_while_it_is_in_the_backlog() {
    let fx = Fx::new();
    let shop = fx.repo("shop");
    let (id, path) = fx.claude(&shop, "fix the login redirect");
    let n = fx.import_one(&shop).await.workspace.unwrap();
    let session = fx.by_title(n, "fix the login redirect").id;

    append(&path, &[owner(&id, &shop, "now the logout path", 3)]);
    let end = fx.import_one(&shop).await;

    assert_eq!((end.added, end.refreshed), (0, 1));
    assert_eq!(
        fx.history(&session),
        ["fix the login redirect", "On it.", "now the logout path"]
    );

    // A mate has it now: it is the mate's.
    fx.core
        .lock()
        .db
        .execute(
            "UPDATE sessions SET mate_id = 'm_1', state = 'waiting' WHERE id = ?1",
            [&session],
        )
        .unwrap();
    append(&path, &[owner(&id, &shop, "and the signup form", 4)]);
    let end = fx.import_one(&shop).await;

    assert_eq!((end.added, end.refreshed), (0, 0));
    assert_eq!(fx.history(&session).len(), 3);
}

/// The project's backlog list follows the stream (app/src/lib/backlog.ts):
/// a session an import adds or refreshes is on it, one it leaves alone is
/// not.
#[tokio::test]
async fn each_session_an_import_adds_or_refreshes_is_on_the_stream() {
    let fx = Fx::new();
    let shop = fx.repo("shop");
    let (id, path) = fx.claude(&shop, "fix the login redirect");
    let mut rx = fx.core.event_sender().subscribe();
    let mut told = || {
        let mut out = Vec::new();
        while let Ok(ev) = rx.try_recv() {
            if let StreamEvent::Session { session } = ev {
                out.push((session.id, session.state, session.workspace, session.title));
            }
        }
        out
    };
    let backlog = |n: u32, title: &str| {
        let s = fx.by_title(n, title);
        (s.id, SessionState::Backlog, n, title.to_owned())
    };

    let n = fx.import_one(&shop).await.workspace.unwrap();
    assert_eq!(told(), [backlog(n, "fix the login redirect")]);

    fx.import_one(&shop).await;
    assert_eq!(told(), []);

    append(&path, &[owner(&id, &shop, "now the logout path", 3)]);
    fx.import_one(&shop).await;
    assert_eq!(told(), [backlog(n, "fix the login redirect")]);
}

/// The history keeps what the owner typed. Claude Desktop's reminder before
/// it goes; a turn that opens with a tag (a command, a task notification,
/// ttyl's own channel) isn't the owner's.
#[tokio::test]
async fn the_history_keeps_what_the_owner_typed() {
    let fx = Fx::new();
    let shop = fx.repo("shop");
    let id = fx.uuid();
    fx.claude_under(
        &shop,
        &id,
        &[
            owner(&id, &shop, "<command-name>/clear</command-name>", 1),
            owner(
                &id,
                &shop,
                "<system-reminder>\nNo linked sessions.\n</system-reminder>\nfix the login redirect",
                2,
            ),
            reply(&id, &shop, "msg_1", "On it.", 3),
            owner(
                &id,
                &shop,
                "<task-notification>\n<status>completed</status>\n</task-notification>",
                4,
            ),
            owner(&id, &shop, "<system-reminder>only this</system-reminder>", 5),
            reply(&id, &shop, "msg_2", "Fixed.", 6),
        ],
    );
    let ttyls = fx.uuid();
    fx.claude_under(
        &shop,
        &ttyls,
        &[
            owner(
                &ttyls,
                &shop,
                "<channel source=\"ttyl\">fix the cart</channel>",
                1,
            ),
            reply(&ttyls, &shop, "msg_3", "Done.", 2),
        ],
    );

    let n = fx.import_one(&shop).await.workspace.unwrap();

    let sessions = fx.sessions(n);
    assert_eq!(
        sessions
            .iter()
            .map(|s| s.title.as_str())
            .collect::<Vec<_>>(),
        ["fix the login redirect"]
    );
    assert_eq!(
        fx.history(&sessions[0].id),
        ["fix the login redirect", "On it.", "Fixed."]
    );
}

/// A `derived-from` record names the session this one was started from,
/// whose conversation stays its own.
#[tokio::test]
async fn a_session_started_from_another_keeps_both_conversations() {
    let fx = Fx::new();
    let shop = fx.repo("shop");
    let (parent, parent_path) = fx.claude(&shop, "plan the release");
    set_mtime(&parent_path, 1);
    let child = fx.uuid();
    fx.claude_under(
        &shop,
        &child,
        &[
            json!({"type": "derived-from", "sessionId": child, "v": 1,
                   "sessions": [{"id": parent, "type": "session", "via": "side"}]}),
            owner(&child, &shop, "write the changelog", 1),
        ],
    );

    let n = fx.import_one(&shop).await.workspace.unwrap();

    let mut titles: Vec<String> = fx.sessions(n).into_iter().map(|s| s.title).collect();
    titles.sort();
    assert_eq!(titles, ["plan the release", "write the changelog"]);
}

/// A resume or fork made after the import is a new file carrying the
/// older id: the backlog session takes it on rather than a second one.
#[tokio::test]
async fn a_resume_made_after_an_import_refreshes_its_conversation() {
    let fx = Fx::new();
    let shop = fx.repo("shop");
    let (older, older_path) = fx.claude(&shop, "fix the login redirect");
    set_mtime(&older_path, 1);
    let n = fx.import_one(&shop).await.workspace.unwrap();
    let session = fx.by_title(n, "fix the login redirect").id;

    let resumed = fx.uuid();
    fx.claude_under(
        &shop,
        &resumed,
        &[
            owner(&older, &shop, "fix the login redirect", 1),
            reply(&older, &shop, "msg_a", "On it.", 2),
            owner(&resumed, &shop, "and the logout path", 3),
        ],
    );
    let end = fx.import_one(&shop).await;

    assert_eq!((end.added, end.refreshed), (0, 1));
    assert_eq!(
        fx.backlog(),
        [("claude".to_owned(), resumed, 3)],
        "one session, known by the newest id"
    );
    assert_eq!(fx.history(&session).last().unwrap(), "and the logout path");
}

/// ttyl's own ids (its workers' ledger, a session it ran, a mate's resume
/// file) stay out; an id an import brought in is the owner's, so the scan
/// counts it and the next import refreshes it.
#[tokio::test]
async fn ttyls_own_sessions_stay_out_and_an_imported_one_is_refreshed() {
    let fx = Fx::new();
    let shop = fx.repo("shop");
    let (mine, mine_path) = fx.claude(&shop, "fix the login redirect");
    let [(ledger, _), (ran, _), (resumed, _)] = [
        "a worker made this",
        "a mate ran this",
        "a mate resumes this",
    ]
    .map(|t| fx.claude(&shop, t));
    {
        let inner = fx.core.lock();
        inner
            .db
            .execute("INSERT INTO native_ids VALUES ('claude', ?1)", [&ledger])
            .unwrap();
        inner
            .db
            .execute(
                "INSERT INTO sessions (id, workspace, title, state, agent, native_id, created_at, updated_at)
                 VALUES ('se_ran', 7, 'login', 'done', 'claude', ?1, 0, 0)",
                [&ran],
            )
            .unwrap();
    }
    write(&fx.root.join("data/mates/m_1/sdk/session"), &resumed);

    let n = fx.import_one(&shop).await.workspace.unwrap();

    assert_eq!(
        fx.sessions(n)
            .into_iter()
            .map(|s| s.title)
            .collect::<Vec<_>>(),
        ["fix the login redirect"]
    );
    let claude = |view: &ttyl_api::api::ScanView| {
        let a = view.agents.iter().find(|a| a.agent == "claude").unwrap();
        (a.own, a.in_project)
    };
    assert_eq!(claude(&scan::run(&fx.cfg()).view), (3, 1));

    append(&mine_path, &[owner(&mine, &shop, "now the logout path", 3)]);
    let end = fx.import_one(&shop).await;

    assert_eq!((end.added, end.refreshed), (0, 1));
    assert_eq!(fx.backlog().len(), 1);
}

#[tokio::test]
async fn chats_with_no_owner_message_and_ttyls_codex_threads_are_left_out() {
    let fx = Fx::new();
    let shop = fx.repo("shop");
    fx.claude(&shop, "fix the login redirect");
    // Only the agent and a tool's result: nothing the owner typed.
    let quiet = fx.uuid();
    fx.claude_under(
        &shop,
        &quiet,
        &[
            json!({"type": "user", "cwd": shop, "sessionId": quiet,
                   "message": {"role": "user", "content": [{"type": "tool_result", "content": "ok"}]}}),
            reply(&quiet, &shop, "msg_q", "Done.", 1),
        ],
    );
    gemini(&fx, &shop, "g-1", &[("gemini", "Hello.")]);
    let path = rollout(&fx, "th-ttyl", &shop, &[("user", "a mate's task")]);
    let text = std::fs::read_to_string(&path)
        .unwrap()
        .replace("codex_cli", "ttyl");
    write(&path, &text);

    let progress = fx.import_one(&shop).await;
    assert_eq!(progress.left_out, 2);
    let n = progress.workspace.unwrap();

    assert_eq!(
        fx.sessions(n)
            .into_iter()
            .map(|s| s.title)
            .collect::<Vec<_>>(),
        ["fix the login redirect"]
    );
}

#[tokio::test]
async fn an_import_into_an_existing_project_adds_to_it() {
    let fx = Fx::new();
    let shop = fx.repo("shop");
    let lib = fx.repo("lib");
    let other = fx.repo("other");
    fx.claude(&shop, "fix the login redirect");
    fx.claude(&lib, "bump the parser");
    let dirs = |paths: &[&Path]| Some(paths.iter().map(|p| p.display().to_string()).collect());
    let made = |paths: &[&Path]| {
        fx.core
            .create_workspace(ttyl_api::api::PutWorkspace {
                dirs: dirs(paths),
                ..Default::default()
            })
            .unwrap()
            .workspace
            .n
    };
    let mine = made(&[&other]);
    let covering = made(&[&lib]);
    let projects = fx.workspaces();

    let progress = fx.import(&[(&shop, Some(mine)), (&lib, None)]).await;

    let ends: Vec<Option<u32>> = progress
        .iter()
        .filter(|p| p.state == ImportState::Done)
        .map(|p| p.workspace)
        .collect();
    assert_eq!(ends, [Some(mine), Some(covering)]);
    assert_eq!(fx.workspaces(), projects, "no new project");
    assert_eq!(
        fx.core.workspace(mine).unwrap().dirs,
        [other.display().to_string(), shop.display().to_string()]
    );
    assert_eq!(fx.sessions(mine)[0].title, "fix the login redirect");
    assert_eq!(fx.sessions(covering)[0].title, "bump the parser");
    // The project covers the checkout now, so it takes the next import.
    fx.claude(&shop, "and the logout path");
    assert_eq!(fx.import_one(&shop).await.workspace, Some(mine));
}

#[tokio::test]
async fn an_import_prefers_the_requested_project_for_a_shared_checkout() {
    let fx = Fx::new();
    let shop = fx.repo("shop");
    fx.claude(&shop, "fix the login redirect");
    let make_project = || {
        fx.core
            .create_workspace(ttyl_api::api::PutWorkspace {
                dirs: Some(vec![shop.display().to_string()]),
                ..Default::default()
            })
            .unwrap()
            .workspace
            .n
    };
    let lower = make_project();
    let higher = make_project();
    assert!(lower < higher);

    let progress = fx.import(&[(&shop, Some(higher))]).await;

    let end = progress.last().unwrap();
    assert_eq!(end.state, ImportState::Done, "{end:?}");
    assert_eq!(end.workspace, Some(higher));
    assert_eq!(end.added, 1);
    assert!(fx.sessions(lower).is_empty());
    assert_eq!(fx.sessions(higher)[0].title, "fix the login redirect");
}

#[tokio::test]
#[cfg(unix)]
async fn a_load_that_fails_leaves_pending_and_the_next_import_fills_it() {
    use axum::body::{to_bytes, Body};
    use axum::http::{Request, StatusCode};
    use tower::ServiceExt as _;

    let fx = Fx::new();
    let shop = fx.repo("shop");
    fx.listed.borrow_mut().push((
        "antigravity",
        vec![Listed {
            id: "ag-1".into(),
            cwd: Some(shop.display().to_string()),
            title: Some("Deploy notes".into()),
            updated_at: Some(crate::util::now_ms() - DAY),
        }],
    ));
    let loads = || {
        std::fs::read_to_string(fx.root.join("loads"))
            .unwrap_or_default()
            .lines()
            .filter(|l| !l.is_empty())
            .count()
    };

    let progress = fx.import_one(&shop).await;
    assert_eq!(progress.pending, 1);
    let n = progress.workspace.unwrap();

    let list_import = || async {
        let log = fx.root.join("loads");
        let before = std::fs::read(&log).unwrap();
        let response = crate::api::router(fx.core.clone())
            .oneshot(
                Request::builder()
                    .uri(format!("/v1/workspaces/{n}/sessions?state=backlog"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let sessions: Vec<Value> = serde_json::from_slice(&body).unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(
            std::fs::read(log).unwrap(),
            before,
            "listing backlog must send no ACP list or load requests"
        );
        sessions[0]["imported"].clone()
    };

    let s = fx.by_title(n, "Deploy notes");
    assert_eq!(
        (s.agent.as_str(), fx.history(&s.id).len()),
        ("antigravity", 0)
    );
    let state = || -> String {
        fx.core
            .lock()
            .db
            .query_row(
                "SELECT history FROM imports WHERE native_id = 'ag-1'",
                [],
                |r| r.get(0),
            )
            .unwrap()
    };
    assert_eq!(state(), "pending");
    let pending = list_import().await;
    assert_eq!(pending["kept"], false);
    assert_eq!(pending["untouched"], true);
    assert_eq!(
        pending["resume"],
        json!({"kind": "history", "why": "history_pending"})
    );

    write(
        &fx.root.join("answer.json"),
        &json!({"messages": [{"role": "user", "text": "deploy the preview"},
                             {"role": "agent", "text": "Deployed."}]})
        .to_string(),
    );
    let end = fx.import_one(&shop).await;

    assert_eq!((end.added, end.refreshed), (0, 1));
    assert_eq!(fx.history(&s.id), ["deploy the preview", "Deployed."]);
    assert_eq!(state(), "full");
    assert_eq!(end.pending, 0);
    assert_eq!(loads(), 2);
    let full = list_import().await;
    assert_eq!(full["kept"], true);
    assert_eq!(full["untouched"], true);
    assert_eq!(full["resume"], json!({"kind": "native"}));
    assert_eq!(fx.import_one(&shop).await.unchanged, 1);
    assert_eq!(
        loads(),
        2,
        "a session in at its updatedAt isn't loaded again"
    );
}

/// An import cut short (ttyld quitting, a crash) leaves whole sessions,
/// and the next one adds the rest without a duplicate.
#[tokio::test]
async fn a_crash_after_any_session_resumes_without_duplicates() {
    for cut in [0, 20] {
        let fx = Fx::new();
        let shop = fx.repo("shop");
        for i in 0..45 {
            let (_, path) = fx.claude(&shop, &format!("question {i}"));
            set_mtime(&path, 1 + i % 20);
        }
        let key = fx.key(&shop);
        let projects = fx.workspaces().len();
        let req = ImportRequest {
            projects: vec![ImportProject {
                key,
                workspace: None,
            }],
        };
        let mut rx = fx.core.event_sender().subscribe();
        let reached = async {
            loop {
                if let Ok(StreamEvent::Import { progress }) = rx.recv().await {
                    if progress.done >= cut && progress.workspace.is_some() {
                        return;
                    }
                }
            }
        };
        tokio::select! {
            biased;
            _ = reached => {}
            _ = fx.core.run_import(&req, fx.cfg()) => panic!("it should stop after {cut}"),
        }
        let kept = fx.backlog().len();
        assert!((cut as usize..45).contains(&kept), "{kept} after {cut}");

        fx.import_one(&shop).await;

        let all = fx.backlog();
        assert_eq!(all.len(), 45, "after {cut}");
        assert!(all.iter().all(|(_, _, messages)| *messages == 2));
        assert_eq!(
            fx.workspaces().len(),
            projects + 1,
            "one project, after {cut}"
        );
    }
}

#[tokio::test]
async fn an_import_names_each_project_once_and_only_projects_that_exist() {
    let fx = Fx::new();
    let one = |key: &str, workspace| ImportProject {
        key: key.into(),
        workspace,
    };
    let refused =
        |projects: Vec<ImportProject>| fx.core.import(ImportRequest { projects }).unwrap_err();

    assert!(matches!(refused(vec![]), CoreError::BadRequest(_)));
    assert!(matches!(
        refused(vec![one("inode:1:2", None), one("inode:1:2", None)]),
        CoreError::BadRequest(_)
    ));
    assert!(matches!(
        refused(vec![one("inode:1:2", Some(9))]),
        CoreError::NotFound(_)
    ));
}

fn family_chat(fx: &Fx, home: &str, cwd: &Path, title: &str, user: &str) {
    let id = fx.uuid();
    let dir = fx.home.join(home).join("acp-sessions").join(id);
    write(
        &dir.join("meta.json"),
        &json!({"schemaVersion": 1, "cwd": cwd, "title": title}).to_string(),
    );
    let db = rusqlite::Connection::open(dir.join("store.db")).unwrap();
    db.execute_batch("CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB NOT NULL)")
        .unwrap();
    let user = json!({"role": "user", "content": user}).to_string();
    let reply =
        json!({"role": "assistant", "content": [{"type": "text", "text": "Done."}]}).to_string();
    db.execute(
        "INSERT INTO blobs (id, data) VALUES ('u', ?1)",
        rusqlite::params![user.into_bytes()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO blobs (id, data) VALUES ('a', ?1)",
        rusqlite::params![reply.into_bytes()],
    )
    .unwrap();
}

async fn imported(homes: &[(&str, &str)]) -> Vec<(String, String, Vec<String>)> {
    let fx = Fx::new();
    let shop = fx.repo("shop");
    for (home, title) in homes {
        family_chat(&fx, home, &shop, title, title);
    }
    let end = fx.import_one(&shop).await;
    let mut got: Vec<(String, String, Vec<String>)> = fx
        .sessions(end.workspace.unwrap())
        .into_iter()
        .map(|s| (s.agent, s.title, fx.history(&s.id)))
        .collect();
    got.sort();
    got
}

/// Grok Build keeps sessions under its agent host, with `workspacePaths`
/// and `session.sqlite` instead of `cwd` and `store.db`. They come in as
/// Cursor sessions: Grok Build's agent is cursor-agent.
#[tokio::test]
async fn grok_build_agent_host_sessions_import_as_cursor() {
    let fx = Fx::new();
    let shop = fx.repo("shop");
    let id = fx.uuid();
    let dir = fx.home.join(".grok/agent-host-daemon/sessions").join(&id);
    write(
        &dir.join("meta.json"),
        &json!({
            "schemaVersion": 1,
            "title": "Grok host",
            "workspacePaths": [shop],
        })
        .to_string(),
    );
    let db = rusqlite::Connection::open(dir.join("session.sqlite")).unwrap();
    db.execute_batch("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value BLOB)")
        .unwrap();
    let user = json!({"role": "user", "content": "From grok"}).to_string();
    let reply =
        json!({"role": "assistant", "content": [{"type": "text", "text": "Heard."}]}).to_string();
    db.execute(
        "INSERT INTO cursorDiskKV (key, value) VALUES ('agentKv:blob:u', ?1)",
        rusqlite::params![user.into_bytes()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO cursorDiskKV (key, value) VALUES ('agentKv:blob:a', ?1)",
        rusqlite::params![reply.into_bytes()],
    )
    .unwrap();

    let end = fx.import_one(&shop).await;
    let got: Vec<_> = fx
        .sessions(end.workspace.unwrap())
        .into_iter()
        .map(|s| (s.agent, s.title, fx.history(&s.id)))
        .collect();
    assert_eq!(
        got,
        vec![(
            "cursor".into(),
            "Grok host".into(),
            vec!["From grok".into(), "Heard.".into()]
        )]
    );
}

#[tokio::test]
async fn cursor_only_grok_build_only_and_both_homes_import_as_cursor() {
    assert_eq!(
        imported(&[(".cursor", "Cursor chat")]).await,
        vec![(
            "cursor".into(),
            "Cursor chat".into(),
            vec!["Cursor chat".into(), "Done.".into()]
        )]
    );
    assert_eq!(
        imported(&[(".grok", "Grok chat")]).await,
        vec![(
            "cursor".into(),
            "Grok chat".into(),
            vec!["Grok chat".into(), "Done.".into()]
        )]
    );
    assert_eq!(
        imported(&[(".cursor", "Cursor chat"), (".grok", "Grok chat")]).await,
        vec![
            (
                "cursor".into(),
                "Cursor chat".into(),
                vec!["Cursor chat".into(), "Done.".into()]
            ),
            (
                "cursor".into(),
                "Grok chat".into(),
                vec!["Grok chat".into(), "Done.".into()]
            ),
        ]
    );
}

/// The live check's recall: on a copy of a
/// throwaway ttyld's database after an import, a new mate in project
/// `TTYL_LIVE_PROJECT` asks recall at `project` scope. Prints the answer.
///
/// ```text
/// TTYL_LIVE_DB=/tmp/t53/recall/ttyl.db TTYL_LIVE_PROJECT=1 TTYL_LIVE_QUERY=lighthouse \
/// cargo test -p ttyld --lib core::tests::import::live_recall -- --ignored --nocapture
/// ```
#[tokio::test]
#[ignore]
async fn live_recall() {
    let var = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("set {k}"));
    let db = PathBuf::from(var("TTYL_LIVE_DB"));
    let dir = db.parent().unwrap();
    let core = Core::new(
        Config {
            data_dir: dir.join("d"),
            profiles_dir: dir.join("p"),
            memory_dir: dir.join("m"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        Arc::new(crate::engine::ManualEngine),
        crate::db::open(&db).unwrap(),
    )
    .unwrap();
    core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
    let mate = core
        .create(CreateMate {
            workspace: Some(var("TTYL_LIVE_PROJECT").parse().unwrap()),
            ..Default::default()
        })
        .unwrap();
    let (conn, _rx) = connect(&core, &mate.id);
    let frame = ChannelFrame::Recall {
        req: 1,
        query: var("TTYL_LIVE_QUERY"),
        scope: ttyl_api::channel::RecallScope::Project,
    };
    match core.channel_frame(&mate.id, conn, frame) {
        Some(DaemonFrame::Answer { text, .. }) => println!("{text}"),
        other => panic!("no answer: {other:?}"),
    }
}

/// Every file under `dir`, with its bytes and when it was last written.
fn tree(dir: &Path) -> Vec<(PathBuf, Vec<u8>, SystemTime)> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(at) = stack.pop() {
        for entry in std::fs::read_dir(&at).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            if entry.file_type().unwrap().is_dir() {
                stack.push(path);
            } else {
                let meta = std::fs::metadata(&path).unwrap();
                let bytes = std::fs::read(&path).unwrap();
                out.push((path, bytes, meta.modified().unwrap()));
            }
        }
    }
    out.sort();
    out
}

/// The import only reads the agents' own history: no transcript is written,
/// moved or removed, by a first import or by the retry a second one makes
/// (#1081, "Original history is untouched").
#[tokio::test]
async fn an_import_writes_nothing_in_the_agents_own_folders() {
    let fx = Fx::new();
    let shop = fx.repo("shop");
    fx.claude(&shop, "fix the login redirect");
    gemini(&fx, &shop, "g-1", &[("user", "why is the build slow")]);
    rollout(
        &fx,
        "th-cart",
        &shop,
        &[("user", "the cart totals are off")],
    );
    let before = tree(&fx.home);
    assert!(before.len() > 3, "the fixture wrote no transcripts");

    fx.import_one(&shop).await;
    let after_one = tree(&fx.home);
    fx.import_one(&shop).await;

    assert_eq!(after_one, before);
    assert_eq!(tree(&fx.home), before);
}
