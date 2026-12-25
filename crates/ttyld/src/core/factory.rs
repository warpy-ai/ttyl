//! The coding team (docs/SPEC.md, "Coding team"): mates handing work to each
//! other, merge cards the owner answers, a git worktree per mate, and the
//! pm, eng and review role profiles.
//!
//! Everything a mate does to another mate goes through here, is stored, and
//! is shown to the owner: a handoff lands in the receiving mate's box with
//! the sender's name on it, leaves a note in the sender's box, and joins a
//! run (one chain of handoffs) the huddle can show as a stand-up.

use std::process::Command;

use super::*;
use ttyl_api::api::{
    ActivityDay, ActivityView, CreateRoutine, FactoryView, HandoffView, IssueSource, MateRuns,
    MergeState, MergeView, PutWorkspace, RepoActivity, RoleView, RouteDecision, RouteState,
    RouteView, RunView,
};

/// Handoffs allowed in one run before mates must go back to the owner.
pub const MAX_RUN_HANDOFFS: u32 = 12;
/// Handoffs one mate may send in an hour.
pub const HANDOFFS_PER_HOUR: u32 = 30;
/// Longest task text a handoff carries; the rest belongs in a file.
pub const MAX_TASK_CHARS: usize = 4_000;

const PROFILE_CONFIG: &str = "ttyl.json";

const PM_PERSONA: &str = include_str!("../../../../profiles/pm/CLAUDE.md");
const PM_SETTINGS: &str = include_str!("../../../../profiles/pm/.claude/settings.json");
const ENG_PERSONA: &str = include_str!("../../../../profiles/eng/CLAUDE.md");
const ENG_SETTINGS: &str = include_str!("../../../../profiles/eng/.claude/settings.json");
const REVIEW_PERSONA: &str = include_str!("../../../../profiles/review/CLAUDE.md");
const REVIEW_SETTINGS: &str = include_str!("../../../../profiles/review/.claude/settings.json");

pub struct TeamRole {
    pub name: &'static str,
    pub blurb: &'static str,
    persona: &'static str,
    settings: &'static str,
    /// Integrations the role works through.
    pub needs: &'static [&'static str],
}

/// The runs the coding team worked on: a handoff from or to a mate named
/// or set up as one of the map's roles (pm, eng and review in the default
/// map), or a merge card. With a workspace, only the runs of the team in it.
pub(super) fn team_runs(workspace: Option<u32>, roles: &[String]) -> String {
    let list = roles
        .iter()
        .map(|r| format!("'{}'", r.replace('\'', "''")))
        .collect::<Vec<_>>()
        .join(", ");
    match workspace {
        Some(n) => format!(
            "SELECT h.run FROM handoffs h JOIN mates m ON m.id IN (h.from_id, h.to_id)
             WHERE m.workspace = {n}
               AND (m.name IN ({list}) OR m.profile IN ({list}))
             UNION SELECT g.run FROM merges g JOIN mates m ON m.id = g.mate_id
             WHERE g.run IS NOT NULL AND m.workspace = {n}"
        ),
        None => format!(
            "SELECT h.run FROM handoffs h JOIN mates m ON m.id IN (h.from_id, h.to_id)
             WHERE m.name IN ({list}) OR m.profile IN ({list})
             UNION SELECT run FROM merges WHERE run IS NOT NULL"
        ),
    }
}

/// The crew map for workspace `n`: the stored one, or the default with the
/// reason when the stored one is broken. Roles a map may use are the
/// built-in ones plus the names and profiles of mates in the workspace.
pub(super) fn crew_map(db: &Connection, data_dir: &Path, n: u32) -> crew::Loaded {
    crew::load(data_dir, n, &known_roles(db, n))
}

/// The roles workspace `n`'s map may use: the built-in ones plus the names
/// and profiles of its mates, sorted.
pub(super) fn known_roles(db: &Connection, n: u32) -> Vec<String> {
    let mut known: Vec<String> = ROLES.iter().map(|r| r.name.to_string()).collect();
    if let Ok(mut stmt) = db.prepare("SELECT name, profile FROM mates WHERE workspace = ?1") {
        let rows = stmt.query_map([n], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        });
        for (name, profile) in rows.into_iter().flatten().flatten() {
            known.extend([name, profile]);
        }
    }
    known.sort();
    known.dedup();
    known
}

/// Whether workspace `n` has the `crew` flag on (#603, #788). It does not
/// depend on the legacy `team` flag. Every Crew feature checks this, so each
/// ships dark.
pub(super) fn crew_on(db: &Connection, n: u32) -> bool {
    let s = workspaces::load(db, n);
    s.crew
}

/// The role a mate fills in `map`: its name when that is one of the map's
/// roles (a mate called `eng` on the default profile) or `{role}-N` of one
/// (`review-2`), else its profile.
pub(super) fn mate_role(map: &crew::CrewMap, rec: &Record) -> String {
    if let Some(n) = rec.name.as_deref() {
        if map.stages_for_role(n).next().is_some() {
            return n.to_string();
        }
        if let Some(s) = map
            .stages
            .iter()
            .find(|s| crew_queue::numbered_under(n, &s.role))
        {
            return s.role.clone();
        }
    }
    rec.profile.clone()
}

/// What the `crew` tool answers: the workspace's map, then per stage the
/// mates that work it, busy or idle, and the run a busy one is on.
pub(super) fn crew_status(inner: &Inner, mate_id: &str) -> Result<String, String> {
    let me = inner.live.get(mate_id).ok_or("you are not a live mate")?;
    let n = sessions::runs_in(&inner.db, &me.rec);
    // Only a coding team with Crew switched on has a crew; elsewhere the
    // tool says there is none.
    if !crew_on(&inner.db, n) {
        return Ok(String::new());
    }
    let loaded = crew_map(&inner.db, &inner.data_dir, n);
    let mut out = loaded.map.render(&mate_role(&loaded.map, &me.rec));
    out.push_str("\n\nWho works each stage now:\n");
    for s in &loaded.map.stages {
        let mut mates: Vec<&Live> = inner
            .live
            .values()
            .filter(|l| {
                !l.closing
                    && l.rec.workspace == n
                    && crew_queue::serves(l.rec.name.as_deref(), &l.rec.profile, &s.role)
            })
            .collect();
        mates.sort_by_key(|l| l.rec.number);
        out.push_str(&format!("- {} ({}):", s.name, s.role));
        if mates.is_empty() {
            out.push_str(" no mate; the owner can start one\n");
            continue;
        }
        out.push('\n');
        for l in mates {
            let busy = l.derived.status != Status::Waiting;
            out.push_str(&format!(
                "  {} {}",
                l.label(),
                if busy { "busy" } else { "idle" }
            ));
            if busy {
                let run: Option<(String, String)> = inner
                    .db
                    .query_row(
                        "SELECT run, task FROM handoffs WHERE to_id = ?1
                         ORDER BY created_at DESC LIMIT 1",
                        [&l.rec.id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()
                    .ok()
                    .flatten();
                if let Some((run, task)) = run {
                    out.push_str(&format!(", run {run}: {}", truncate(&task, 80)));
                }
            }
            out.push('\n');
        }
    }
    out.push_str(&crew_queue::queue_lines(inner, n));
    for w in &loaded.warnings {
        out.push_str(&format!("\nWarning: {w}"));
    }
    if let Some(e) = &loaded.error {
        out.push_str(&format!("\nThe crew map file has a problem: {e}"));
    }
    Ok(out)
}

/// Roles for `team_runs`: the workspace's map, or with no workspace the
/// default's plus every workspace's stored map.
fn team_roles(db: &Connection, data_dir: &Path, workspace: Option<u32>) -> Vec<String> {
    let mut maps = vec![];
    match workspace {
        Some(n) if crew_on(db, n) => maps.push(crew_map(db, data_dir, n).map),
        Some(_) => maps.push(crew::CrewMap::default_map()),
        None => {
            maps.push(crew::CrewMap::default_map());
            if let Ok(mut stmt) = db.prepare("SELECT n FROM workspaces") {
                let ns: Vec<u32> = stmt
                    .query_map([], |r| r.get(0))
                    .into_iter()
                    .flatten()
                    .flatten()
                    .collect();
                maps.extend(
                    ns.into_iter()
                        .filter(|n| crew_on(db, *n))
                        .map(|n| crew_map(db, data_dir, n).map),
                );
            }
        }
    }
    let mut roles: Vec<String> = vec![];
    for m in &maps {
        for r in m.roles() {
            if !roles.iter().any(|x| x == r) {
                roles.push(r.to_string());
            }
        }
    }
    roles
}

pub const ROLES: &[TeamRole] = &[
    TeamRole {
        name: "pm",
        blurb: "Picks up an issue, writes a short spec and hands it to eng",
        persona: PM_PERSONA,
        settings: PM_SETTINGS,
        needs: &["linear", "github"],
    },
    TeamRole {
        name: "eng",
        blurb: "Builds it in its own worktree, runs the tests and opens the PR",
        persona: ENG_PERSONA,
        settings: ENG_SETTINGS,
        needs: &["github"],
    },
    TeamRole {
        name: "review",
        blurb: "Reviews the PR, sends it back or asks you to merge",
        persona: REVIEW_PERSONA,
        settings: REVIEW_SETTINGS,
        needs: &["github"],
    },
];

/// The pm's weekday triage, created paused by setup.
pub const TRIAGE_SCHEDULE: &str = "0 9 * * 1-5";

/// Where a workspace's team can take its issues from: the integration's
/// id, and its name for people. The pm needs that integration connected.
pub const ISSUE_SOURCES: &[(&str, &str)] = &[
    ("linear", "Linear"),
    ("jira", "Jira"),
    ("github", "GitHub Issues"),
    ("gitlab", "GitLab"),
    ("clickup", "ClickUp"),
];
pub const DEFAULT_ISSUES: &str = "linear";

fn issues_name(id: &str) -> &'static str {
    ISSUE_SOURCES
        .iter()
        .find(|(i, _)| *i == id)
        .map(|(_, n)| *n)
        .unwrap_or("Linear")
}

/// The triage routine's prompt for an issue tracker.
pub fn triage_prompt(issues: &str) -> String {
    format!(
        "Triage: look in {} for the highest-priority issue assigned to me that nobody has \
         started. If there is one, write its spec and hand it to eng. If there is nothing \
         ready, say so in one line.",
        issues_name(issues)
    )
}

/// What the workspace context tells its mates about the team's tracker.
pub(super) fn issues_line(issues: &str, roles: &[&str]) -> String {
    let name = issues_name(issues);
    let team = roles.join(", ");
    format!(
        "This workspace's coding team ({team}) takes its issues from {name}: read, \
         comment on and move issues with the {name} tools, not another tracker's."
    )
}

/// Reads a profile's `ttyl.json` as an object (empty when missing).
fn read_profile_config(dir: &Path) -> serde_json::Value {
    std::fs::read_to_string(dir.join(PROFILE_CONFIG))
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .filter(|v| v.is_object())
        .unwrap_or_else(|| serde_json::json!({}))
}

/// The local checkouts a profile's mates each get a worktree of
/// (`"repos"` in its `ttyl.json`), on top of their workspace's. Paths that
/// aren't there are skipped. The team's role profiles don't set any: their
/// workspace gives them theirs.
pub fn profile_repos(dir: &Path) -> Vec<PathBuf> {
    read_profile_config(dir)
        .get("repos")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str())
                .map(PathBuf::from)
                .filter(|p| p.join(".git").exists())
                .collect()
        })
        .unwrap_or_default()
}

/// Whether `name` is a team role profile (its `ttyl.json` names a role).
pub fn is_role_profile(profiles_dir: &Path, name: &str) -> bool {
    let valid = !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    valid
        && read_profile_config(&profiles_dir.join(name))
            .get("role")
            .is_some()
}

/// Moves the coding team from before it belonged to a workspace (one team
/// for the checkout in meta `factory_repo`) into the workspace that has
/// that checkout, or a new workspace for it when none does. Runs once at
/// startup, before the mates load.
pub(super) fn migrate_global_team(db: &Connection, profiles_dir: &Path) {
    let repo: Option<String> = db
        .query_row(
            "SELECT value FROM meta WHERE key = 'factory_repo'",
            [],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten();
    let Some(repo) = repo else {
        return;
    };
    let path = PathBuf::from(&repo);
    let home = workspaces::known(db)
        .into_iter()
        .find(|&n| {
            let s = workspaces::load(db, n);
            s.dirs.contains(&path) || s.all_repos().contains(&path)
        })
        .or_else(|| {
            // A new workspace, never 1: that's where new mates start.
            let n = workspaces::next_number(db).ok()?.max(2);
            let name: String = path
                .file_name()
                .map(|f| f.to_string_lossy().chars().take(24).collect())
                .unwrap_or_else(|| "Team".into());
            db.execute(
                "INSERT INTO workspaces (n, name, repos, context, updated_at)
                 VALUES (?1, ?2, ?3, '', ?4)",
                params![n, name, serde_json::json!([repo]).to_string(), now_ms()],
            )
            .ok()?;
            workspaces::note_number(db, n).ok()?;
            Some(n)
        });
    match home {
        Some(n) => {
            let _ = db.execute("UPDATE workspaces SET team = 1 WHERE n = ?1", [n]);
            let _ = db.execute(
                "UPDATE routines SET workspace = ?1
                 WHERE mate = 'pm' AND profile = 'pm'",
                [n],
            );
            // The team's open mates move in, unless the name is taken there.
            let _ = db.execute(
                "UPDATE mates SET workspace = ?1
                 WHERE closed_at IS NULL AND parent_id IS NULL
                   AND name IN ('pm', 'eng', 'review') AND profile = name
                   AND NOT EXISTS (SELECT 1 FROM mates o
                                   WHERE o.closed_at IS NULL AND o.workspace = ?1
                                     AND o.name = mates.name AND o.id != mates.id)",
                [n],
            );
            let _ = db.execute(
                "UPDATE sessions SET workspace = ?1
                 WHERE workspace != ?1
                   AND id IN (SELECT session_id FROM mates WHERE closed_at IS NULL AND workspace = ?1)",
                [n],
            );
            tracing::info!("moved the coding team for {repo} to workspace {n}");
        }
        None => {
            let _ = db.execute(
                "DELETE FROM routines WHERE mate = 'pm' AND profile = 'pm'",
                [],
            );
            tracing::warn!(
                "the coding team for {repo} has no workspace to move to; set it up again in a \
                 workspace's settings"
            );
        }
    }
    for role in ROLES {
        strip_profile_repos(&profiles_dir.join(role.name));
    }
    let _ = db.execute(
        "INSERT INTO audit_log (at, kind, mate_id, detail) VALUES (?1, 'team_moved', NULL, ?2)",
        params![
            now_ms(),
            match home {
                Some(n) => format!("{repo} → workspace {n}"),
                None => format!("{repo}: dropped"),
            }
        ],
    );
    let _ = db.execute("DELETE FROM meta WHERE key = 'factory_repo'", []);
}

/// Drops `"repos"` from a role profile's `ttyl.json`: the workspace gives
/// the team its repositories now.
fn strip_profile_repos(dir: &Path) {
    let mut cfg = read_profile_config(dir);
    if cfg
        .as_object_mut()
        .and_then(|o| o.remove("repos"))
        .is_some()
    {
        if let Ok(text) = serde_json::to_string_pretty(&cfg) {
            let _ = std::fs::write(dir.join(PROFILE_CONFIG), text + "\n");
        }
    }
}

pub use super::set::worktree_path;

pub(super) fn git_in(dir: &Path, args: &[&str]) -> std::io::Result<std::process::Output> {
    Command::new("git").arg("-C").arg(dir).args(args).output()
}

/// `git worktree` in `repo`, one at a time per repository: git reads the
/// entries of all worktrees, and dies on one another call has half written.
pub(super) fn git_worktree(repo: &Path, args: &[&str]) -> std::io::Result<std::process::Output> {
    type Turns = Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>;
    static TURNS: std::sync::OnceLock<Turns> = std::sync::OnceLock::new();
    let key = std::fs::canonicalize(repo).unwrap_or_else(|_| repo.to_owned());
    let turn = {
        let mut turns = TURNS
            .get_or_init(Default::default)
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        Arc::clone(turns.entry(key).or_default())
    };
    let _turn = turn.lock().unwrap_or_else(|e| e.into_inner());
    git_in(repo, &[&["worktree"], args].concat())
}

/// Gives a mate a detached worktree of each of its profile's repositories,
/// once, all repositories at the same time. The mate fetches and branches
/// itself (see the eng persona).
pub fn ensure_worktrees(spec: &LaunchSpec) {
    std::thread::scope(|s| {
        for repo in &spec.repos {
            let dest = worktree_path(&spec.workspace, &spec.repos, repo);
            if dest.exists() {
                continue;
            }
            s.spawn(move || {
                match git_worktree(repo, &["add", "--detach", &dest.display().to_string()]) {
                    Ok(out) if out.status.success() => super::set::init_submodules(&dest),
                    Ok(out) => tracing::warn!(
                        "git worktree add for {} failed: {}",
                        spec.mate_id,
                        String::from_utf8_lossy(&out.stderr).trim()
                    ),
                    Err(e) => tracing::warn!("could not run git for {}: {e}", spec.mate_id),
                }
            });
        }
    });
}

/// Removes a closed mate's worktrees when nothing would be lost: no
/// uncommitted changes, and HEAD is on a branch or already in one. Also
/// sweeps its parked lanes' warm slots (`workspace/lanes/*`, #584): none
/// of them will ever be leased again.
pub fn remove_worktrees(workspace: &Path, repos: &[PathBuf]) {
    remove_worktrees_in(workspace, repos);
    let lanes = workspace.join("lanes");
    let Ok(entries) = std::fs::read_dir(&lanes) else {
        return;
    };
    for slot in entries.flatten().map(|e| e.path()).filter(|p| p.is_dir()) {
        remove_worktrees_in(&slot, repos);
    }
}

fn remove_worktrees_in(workspace: &Path, repos: &[PathBuf]) {
    for repo in repos {
        let dest = worktree_path(workspace, repos, repo);
        if !dest.exists() {
            continue;
        }
        let clean = git_in(&dest, &["status", "--porcelain"])
            .is_ok_and(|o| o.status.success() && o.stdout.is_empty());
        let on_branch = git_in(&dest, &["branch", "--show-current"])
            .is_ok_and(|o| o.status.success() && !o.stdout.trim_ascii().is_empty());
        let reachable = git_in(&dest, &["branch", "-a", "--contains", "HEAD"])
            .is_ok_and(|o| o.status.success() && !o.stdout.trim_ascii().is_empty());
        if clean && (on_branch || reachable) {
            let _ = git_worktree(repo, &["remove", &dest.display().to_string()]);
        }
    }
}

/// `https://github.com/o/r/pull/12`, `github.com/o/r/pull/12` or `o/r#12`.
pub fn parse_pr(raw: &str) -> Option<(String, u64)> {
    let t = raw.trim().trim_end_matches('/');
    let ok = |s: &str| {
        !s.is_empty()
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    };
    let (repo, num) = if let Some((repo, num)) = t.split_once('#') {
        (repo.to_owned(), num)
    } else {
        let rest = t
            .trim_start_matches("https://")
            .trim_start_matches("http://")
            .strip_prefix("github.com/")?;
        let parts: Vec<&str> = rest.split('/').collect();
        if parts.len() < 4 || parts[2] != "pull" {
            return None;
        }
        (format!("{}/{}", parts[0], parts[1]), parts[3])
    };
    let (owner, name) = repo.split_once('/')?;
    if !ok(owner) || !ok(name) {
        return None;
    }
    let number: u64 = num.parse().ok().filter(|n| *n > 0)?;
    Some((format!("{owner}/{name}"), number))
}

pub(super) fn merge_state_str(s: MergeState) -> &'static str {
    match s {
        MergeState::Open => "open",
        MergeState::Merging => "merging",
        MergeState::Merged => "merged",
        MergeState::Declined => "declined",
    }
}

pub(super) const MERGE_COLUMNS: &str =
    "id, mate_id, run, repo, number, summary, state, note, created_at, resolved_at,
     title, additions, deletions, files, review_state, ci_state";

pub(super) fn row_to_merge(r: &rusqlite::Row<'_>) -> rusqlite::Result<MergeView> {
    let repo: String = r.get(3)?;
    let number = r.get::<_, i64>(4)? as u64;
    let state: String = r.get(6)?;
    let count = |i: usize| -> rusqlite::Result<Option<u64>> {
        Ok(r.get::<_, Option<i64>>(i)?.map(|n| n.max(0) as u64))
    };
    Ok(MergeView {
        id: r.get(0)?,
        mate_id: r.get(1)?,
        run: r.get(2)?,
        url: format!("https://github.com/{repo}/pull/{number}"),
        repo,
        number,
        summary: r.get(5)?,
        state: match state.as_str() {
            "merging" => MergeState::Merging,
            "merged" => MergeState::Merged,
            "declined" => MergeState::Declined,
            _ => MergeState::Open,
        },
        note: r.get(7)?,
        created_at: r.get(8)?,
        resolved_at: r.get(9)?,
        set: Vec::new(),
        waiting: false,
        title: r.get(10)?,
        additions: count(11)?,
        deletions: count(12)?,
        files: count(13)?,
        review_state: r.get(14)?,
        ci_state: r.get(15)?,
        // Read from `crew_scores` by `fill_score`.
        score: None,
        scorer: None,
    })
}

const HANDOFF_COLUMNS: &str =
    "id, run, from_id, from_label, to_id, to_label, task, msg_id, created_at";

fn row_to_handoff(r: &rusqlite::Row<'_>) -> rusqlite::Result<HandoffView> {
    Ok(HandoffView {
        id: r.get(0)?,
        run: r.get(1)?,
        from_id: r.get(2)?,
        from_label: r.get(3)?,
        to_id: r.get(4)?,
        to_label: r.get(5)?,
        task: r.get(6)?,
        msg_id: r.get(7)?,
        created_at: r.get(8)?,
    })
}

/// The run a mate is working in. Its live claim names it first; failing
/// that, the run of the newest delivered message that starts work: a
/// handoff carries one; owner chat and routines have none, so they start a
/// new run. Wrap-ups, memory passes and Crew feed digests (a handoff with no
/// run) don't start work and are skipped.
pub(super) fn current_run(inner: &Inner, mate_id: &str) -> Option<String> {
    if let Some((_, run, _)) = super::crew_claims::held_on(&inner.db, mate_id, None) {
        return Some(run);
    }
    inner
        .db
        .query_row(
            "SELECT run FROM messages
             WHERE mate_id = ?1 AND role = 'user' AND kind NOT IN ('system', 'memory_pass', 'wrap_up')
               AND NOT (kind = 'handoff' AND run IS NULL)
               AND delivered_at IS NOT NULL
             ORDER BY seq DESC LIMIT 1",
            [mate_id],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()
        .ok()
        .flatten()
        .flatten()
}

/// Who a handoff goes to.
enum Receiver {
    Mate(String),
    /// A name no mate or profile has: a new mate the owner may accept.
    Proposed(String),
}

/// A handoff on its way to its receiver: who sent it, from which project,
/// in which run, and what.
#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
pub(super) struct Handing {
    pub from: String,
    pub from_label: String,
    pub workspace: u32,
    pub run: String,
    pub task: String,
    pub context: Option<String>,
    /// When the sender handed it off.
    pub at: i64,
}

/// The handoff route `id` holds, when it is a mate's handoff that waited
/// as a proposal.
pub(super) fn held_handoff(inner: &Inner, id: &str) -> rusqlite::Result<Option<Handing>> {
    let row = inner
        .db
        .query_row(
            "SELECT r.from_id, m.number, m.name, r.workspace, r.run, r.text, r.context,
                    r.created_at
             FROM routes r LEFT JOIN mates m ON m.id = r.from_id
             WHERE r.id = ?1 AND r.from_id IS NOT NULL AND r.run IS NOT NULL",
            [id],
            |r| {
                let number: Option<u32> = r.get(1)?;
                let name: Option<String> = r.get(2)?;
                Ok(Handing {
                    from: r.get(0)?,
                    from_label: match (number, name) {
                        (Some(n), Some(name)) => format!("#{n} {name}"),
                        (Some(n), None) => format!("#{n}"),
                        _ => "a closed mate".into(),
                    },
                    workspace: r.get(3)?,
                    run: r.get(4)?,
                    task: r.get(5)?,
                    context: r.get(6)?,
                    at: r.get(7)?,
                })
            },
        )
        .optional()?;
    Ok(row)
}

impl Core {
    /// Open merge requests make their mate's icon show `ask`.
    pub(super) fn open_merges_of(inner: &Inner, mate_id: &str) -> usize {
        inner
            .db
            .query_row(
                "SELECT COUNT(*) FROM merges WHERE mate_id = ?1 AND state IN ('open', 'merging')",
                [mate_id],
                |r| r.get(0),
            )
            .unwrap_or(0)
    }

    /// Finds the mate a handoff goes to: by number any open mate, by name
    /// one in the roster of the workspace the sender works in, starting one
    /// there when a profile of that name exists. Any other name a new mate
    /// can have becomes a proposal to the owner. Returns `Err` with a
    /// message for the sender.
    fn handoff_target(&self, from: &str, to: &str) -> Result<Receiver, String> {
        let want = to
            .trim()
            .trim_start_matches(['@', '#'])
            .to_ascii_lowercase();
        if want.is_empty() {
            return Err("say who to hand this to: a mate's name or number".into());
        }
        let (found, from_ws) = {
            let inner = self.lock();
            let open = || inner.live.values().filter(|l| !l.closing);
            let from_ws = inner
                .live
                .get(from)
                .map_or(1, |l| sessions::runs_in(&inner.db, &l.rec));
            let hit = match want.parse::<u32>().ok() {
                Some(n) => match open().find(|l| l.rec.number == n) {
                    Some(l) => Some(l.rec.id.clone()),
                    None => return Err(format!("no mate #{want} is open")),
                },
                None => super::by_name(&inner, &want, Some(from_ws)).map(|l| l.rec.id.clone()),
            };
            (hit, from_ws)
        };
        let id = match found {
            Some(id) => id,
            None => {
                if self.profile_dir(&want).is_err() {
                    let inner = self.lock();
                    // No mate anywhere has it: a new mate the owner may
                    // start. One outside this roster must be invited first.
                    if router::valid_name(&want) && super::by_name(&inner, &want, None).is_none() {
                        return Ok(Receiver::Proposed(want));
                    }
                    let mut there: Vec<(u32, String)> = roster::roster(&inner, from_ws)
                        .filter(|l| l.rec.id != from)
                        .map(|l| (l.rec.number, l.label()))
                        .collect();
                    there.sort();
                    let names: Vec<String> = there.into_iter().map(|(_, s)| s).collect();
                    return Err(format!(
                        "no mate named `{want}` is in {} and there is no `{want}` profile to \
                         start one in. Mates there: {}",
                        workspaces::title(&inner.db, from_ws),
                        if names.is_empty() {
                            "none".into()
                        } else {
                            names.join(", ")
                        }
                    ));
                }
                self.create(CreateMate {
                    profile: Some(want.clone()),
                    name: Some(want.clone()),
                    workspace: Some(from_ws),
                    ..Default::default()
                })
                .map_err(|e| format!("could not start a `{want}` mate: {e}"))?
                .id
            }
        };
        if id == from {
            return Err("that's you; hand it to another mate".into());
        }
        Ok(Receiver::Mate(id))
    }

    /// Handoffs `from` sent in the last hour, and handoffs in `run`. A
    /// proposal counts from when it was sent until the owner gives it to a
    /// mate, when its handoff counts instead; one the owner declined still
    /// counts.
    pub(super) fn handoffs_sent(
        inner: &Inner,
        from: &str,
        run: Option<&str>,
        now: i64,
    ) -> (u32, u32) {
        let count = |sql: &str, p: &[&dyn rusqlite::ToSql]| -> u32 {
            inner.db.query_row(sql, p, |r| r.get(0)).unwrap_or(0)
        };
        let hour = now - 3_600_000;
        let sent = count(
            "SELECT (SELECT COUNT(*) FROM handoffs WHERE from_id = ?1 AND created_at > ?2)
                  + (SELECT COUNT(*) FROM routes WHERE from_id = ?1 AND created_at > ?2
                       AND state IN ('proposed', 'undone'))",
            &[&from, &hour],
        );
        let hops = run.map_or(0, |run| {
            count(
                "SELECT (SELECT COUNT(*) FROM handoffs WHERE run = ?1)
                      + (SELECT COUNT(*) FROM routes WHERE from_id IS NOT NULL AND run = ?1
                           AND state IN ('proposed', 'undone'))",
                &[&run],
            )
        });
        let (qs, qh) = crew_queue::queued_count(&inner.db, from, run, hour);
        (sent + qs, hops + qh)
    }

    /// The `handoff` tool. `None` when the frame came on a stale connection;
    /// `Some(text)` in the result is the tool's answer when it isn't the
    /// usual one: a proposal's.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn on_handoff(
        &self,
        from: &str,
        conn: u64,
        to: &str,
        task: &str,
        context: Option<&str>,
        needs: &[String],
        epoch: Option<i64>,
        cwd: Option<&str>,
        keep: bool,
    ) -> Option<Result<Option<String>, String>> {
        let live = |inner: &Inner| {
            inner
                .live
                .get(from)
                .and_then(|l| l.channel.as_ref())
                .map(|c| c.0)
                == Some(conn)
        };
        {
            let inner = self.lock();
            if !live(&inner) {
                return None;
            }
            // A worker whose claim moved on hands nothing off.
            let run = current_run(&inner, from);
            if let Err(e) = crew_claims::fence(&inner.db, from, run.as_deref(), epoch, "handoff") {
                return Some(Err(e));
            }
        }
        let task = task.trim();
        if task.is_empty() {
            return Some(Err("the task is empty".into()));
        }
        let now = now_ms();
        {
            let inner = self.lock();
            let run = current_run(&inner, from);
            let (sent, hops) = Self::handoffs_sent(&inner, from, run.as_deref(), now);
            if sent >= HANDOFFS_PER_HOUR {
                return Some(Err(format!(
                    "you've handed off {sent} times this hour; stop and reply to the owner"
                )));
            }
            if hops >= MAX_RUN_HANDOFFS {
                return Some(Err(format!(
                    "this run has had {hops} handoffs; reply to the owner with where it \
                     stands instead"
                )));
            }
        }
        if let Some(result) =
            self.submit_review_ci(from, conn, to, task, context, needs, epoch, cwd)
        {
            return Some(result.map(|text| {
                Some(if keep {
                    format!("{text} `keep` doesn't apply: your task ends once it passes.")
                } else {
                    text
                })
            }));
        }
        // A stage of the crew map goes to its queue or a free mate of its
        // role; a role with no mate at all starts one as a name would.
        let (stage, to, fallback) = {
            let inner = self.lock();
            match crew_queue::stage_target(&inner, from, to) {
                Some(st) => {
                    let n = inner
                        .live
                        .get(from)
                        .map_or(1, |l| sessions::runs_in(&inner.db, &l.rec));
                    if crew_queue::role_mates(&inner, n, &st.role)
                        .iter()
                        .any(|l| l.rec.id != from)
                    {
                        (Some(st), to.to_owned(), None)
                    } else {
                        let role = st.role.clone();
                        (None, role, Some(st))
                    }
                }
                None => (None, to.to_owned(), None),
            }
        };
        if stage.is_none() && !needs.is_empty() {
            return Some(Err(
                "`needs` only works on a handoff to a crew stage".to_owned()
            ));
        }
        // The map's `guard:` for the edge into the stage (#563).
        if let Some(st) = &stage {
            if let Err(e) = self.check_guards(from, st, cwd) {
                return Some(Err(e));
            }
        }
        // The role fallback lands in that stage too, so its guard runs before
        // `handoff_target` can start a mate or propose one (#655).
        if let Some(st) = &fallback {
            if let Err(e) = self.check_guards(from, st, cwd) {
                return Some(Err(e));
            }
        }
        let receiver = if stage.is_some() {
            None
        } else {
            match self.handoff_target(from, &to) {
                Ok(r) => Some(r),
                Err(e) => return Some(Err(e)),
            }
        };
        // A handoff by name or number, or the fallback to a role's own mate,
        // lands in the stage its receiver's role serves: the guards of the
        // edge into it apply there too (#655).
        if let Some(Receiver::Mate(id)) = &receiver {
            let stages = crew_queue::stages_served_by(&self.lock(), from, id);
            for st in &stages {
                if let Err(e) = self.check_guards(from, st, cwd) {
                    return Some(Err(e));
                }
            }
        }
        let mut inner = self.lock();
        if !live(&inner) {
            return None;
        }
        let h = Handing {
            from: from.to_owned(),
            from_label: inner.live.get(from).map(Live::label).unwrap_or_default(),
            workspace: inner
                .live
                .get(from)
                .map_or(1, |l| sessions::runs_in(&inner.db, &l.rec)),
            run: current_run(&inner, from).unwrap_or_else(|| new_id("r")),
            task: truncate(task, MAX_TASK_CHARS),
            context: context
                .map(str::trim)
                .filter(|c| !c.is_empty())
                .map(|c| truncate(c, MAX_TASK_CHARS)),
            at: now,
        };
        if let Some(st) = stage {
            if let Err(e) = crew_tasks::check_needs(&inner.db, h.workspace, needs) {
                return Some(Err(e));
            }
            let routed = self.hand_to_stage(&mut inner, &h, &st, needs, keep);
            let done = if keep {
                "your own task stays with you: `wait` on this one, or go on"
            } else {
                "you're done with this"
            };
            return Some(match routed {
                Ok(crew_queue::Routed::Taken(to, id)) => {
                    drop(inner);
                    self.switch_due(Some(&to));
                    Ok(Some(format!(
                        "Handed to stage `{}` as task {id} (pass it in `needs` to wait on it).",
                        st.stage
                    )))
                }
                Ok(crew_queue::Routed::Queued(place, id)) => {
                    drop(inner);
                    self.drain_queues();
                    Ok(Some(format!(
                        "No {} mate is free: task {id} queued in stage `{}` at place {place}. A \
                         free one pulls it; {done}.",
                        st.role, st.stage
                    )))
                }
                Ok(crew_queue::Routed::Waiting(id)) => Ok(Some(format!(
                    "Task {id} for stage `{}` waits on the tasks it needs and is queued when \
                     they all complete; {done}.",
                    st.stage
                ))),
                Ok(crew_queue::Routed::Blocked(id, why)) => Ok(Some(format!(
                    "Task {id} for stage `{}` is blocked: {why}. The owner decides (retry, \
                     continue without it, or cancel the run); {done}.",
                    st.stage
                ))),
                Err(e) => Err(e.to_string()),
            });
        }

        let to_id = match receiver.expect("a mate target when no stage") {
            Receiver::Mate(id) => id,
            Receiver::Proposed(name) => {
                return Some(self.propose_handoff(&mut inner, &h, &name, keep).map(Some));
            }
        };
        let Some(to_label) = inner.live.get(&to_id).map(Live::label) else {
            return Some(Err("that mate just closed".into()));
        };
        // Taken before the task lands, which counts as the receiver's activity.
        let stalled = inner
            .live
            .get(&to_id)
            .filter(|l| l.derived.status == Status::Stalled)
            .map(|l| now - l.last_activity_at);
        let sent = self
            .hand_over_from(&mut inner, &h, &format!("Handed to {to_label}"), keep)
            .and_then(|()| self.receive_handoff(&mut inner, &h, &to_id, None, None));
        if let Err(e) = sent {
            return Some(Err(e.to_string()));
        }
        drop(inner);
        // Into its session in the run now, unless it is mid-turn; then the
        // tick does it once the turn ends.
        self.switch_due(Some(&to_id));
        // Not into a wedged turn's queue, unseen.
        Some(Ok(
            stalled.map(|q| self.handoff_to_stalled(&to_id, &to_label, q))
        ))
    }

    /// The sender's side of handoff `h`: its work is answered and waits in
    /// the run, and its box notes `what` (`Handed to #2 eng`) with the task.
    /// With `keep` the sender goes on with its own task after this one.
    pub(super) fn hand_over_from(
        &self,
        inner: &mut Inner,
        h: &Handing,
        what: &str,
        keep: bool,
    ) -> Result<()> {
        sessions::note_run(&inner.db, &h.run, h.workspace, &h.task, h.at)?;
        sessions::hand_over(&inner.db, &h.from, &h.run, keep)?;
        // Handing off ends the sender's claim, unless it goes on after.
        if !keep {
            crew_claims::complete(
                &inner.db,
                &h.from,
                Some(&h.run),
                crew_tasks::Outcome::Done,
                "handed off",
            );
        }
        self.note_handoff_from(inner, h, what, keep)
    }

    pub(super) fn note_handoff_from(
        &self,
        inner: &mut Inner,
        h: &Handing,
        what: &str,
        keep: bool,
    ) -> Result<()> {
        // Handing off answers what the sender was working on.
        if !keep {
            mark_answered(inner, &h.from, None, h.at)?;
        }
        let mut note = insert_message(
            inner,
            &h.from,
            Role::System,
            EventKind::Handoff,
            &format!("{what}: {}", first_line(&h.task)),
            None,
            None,
            None,
        )?;
        inner.db.execute(
            "UPDATE messages SET run = ?2, delivered_at = ?3, answered_at = ?3 WHERE id = ?1",
            params![note.id, h.run, h.at],
        )?;
        note.run = Some(h.run.clone());
        self.emit(StreamEvent::Message { message: note });
        if let Some(l) = inner.live.get_mut(&h.from).filter(|_| !keep) {
            if matches!(l.reported, Some((ChannelState::Working, _))) {
                l.reported = Some((ChannelState::Done, h.at));
                l.reported_note = None;
            }
        }
        self.refresh(inner, &h.from, false);
        let _ = self.publish_session(inner, &h.from);
        Ok(())
    }

    /// The receiver's side of handoff `h`: mate `to` gets it in its session
    /// in the run, where it waits until the mate is in it, and the run gains
    /// a step. `route` is the owner's accept or reassign of a handoff that
    /// waited as a proposal, which the message records. The caller then
    /// runs `switch_due` for `to`, without the lock.
    pub(super) fn receive_handoff(
        &self,
        inner: &mut Inner,
        h: &Handing,
        to: &str,
        route: Option<About>,
        stage: Option<&str>,
    ) -> Result<MessageView> {
        let Some((to_label, to_rec)) = inner.live.get(to).map(|l| (l.label(), l.rec.clone()))
        else {
            return Err(CoreError::NotFound(format!("no open mate `{to}`")));
        };
        let now = now_ms();
        // The receiver continues its own conversation in the run: the
        // message waits in that session until the mate is in it. A new one
        // is in the run's workspace when the receiver is in its roster.
        let run_workspace = sessions::run_workspace(&inner.db, &h.run)?.unwrap_or(h.workspace);
        let session = sessions::of_run(&inner.db, &to_rec, &h.run, run_workspace, &h.task, now)?;
        // Straight to a mate: it holds the run from here, so its `complete`
        // ends it (#675). Before the message, which carries the epoch.
        if stage.is_none() {
            crew_claims::take_direct(&inner.db, h, &to_rec.profile, to);
            crew_claims::bind_session(&inner.db, to, &h.run);
            // Work handed back to a mate that waits for it.
            let kinds = [crew_waits::TASKS, crew_waits::TIME];
            crew_waits::told(&inner.db, to, &h.run, &kinds, "work came back to it");
        }
        let content = match &h.context {
            Some(c) => format!("{}\n\n{c}", h.task),
            None => h.task.clone(),
        };
        // A task the router queued from a say with files carries them (#914).
        let attached = stage
            .map(|st| crew_tasks::attachments_of(&inner.db, h, st))
            .unwrap_or_default();
        let content = with_attachment_list(&content, &attached);
        let mut msg = insert_message(
            inner,
            to,
            Role::User,
            EventKind::Handoff,
            &content,
            None,
            None,
            None,
        )?;
        inner.db.execute(
            "UPDATE messages SET from_label = ?2, run = ?3, session_id = ?4 WHERE id = ?1",
            params![msg.id, h.from_label, h.run, session],
        )?;
        if msg.session.as_deref() == Some(session.as_str()) {
            inner.db.execute(
                "UPDATE sessions SET state = ?2 WHERE id = ?1",
                params![session, SessionState::Active.as_str()],
            )?;
        }
        if !attached.is_empty() {
            inner.db.execute(
                "UPDATE messages SET attachments = ?2 WHERE id = ?1",
                params![msg.id, serde_json::to_string(&attached).unwrap_or_default()],
            )?;
            msg.attachments = attached;
        }
        msg.from = Some(h.from_label.clone());
        msg.run = Some(h.run.clone());
        msg.session = Some(session);
        match route {
            Some(About::Route(id)) => {
                msg.route = Some(Box::new(routes::link(&inner.db, &id, &msg)?));
            }
            Some(About::Reassign(old, n, decision)) => {
                msg.route = Some(Box::new(routes::replace(inner, &old, n, &msg, decision)?));
            }
            _ => {}
        }
        let handoff = HandoffView {
            id: new_id("h"),
            run: h.run.clone(),
            from_id: h.from.clone(),
            from_label: h.from_label.clone(),
            to_id: to.to_owned(),
            to_label,
            task: h.task.clone(),
            msg_id: msg.id.clone(),
            // When the sender sent it: the limits count it from then.
            created_at: h.at,
        };
        inner.db.execute(
            &format!(
                "INSERT INTO handoffs ({HANDOFF_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)"
            ),
            params![
                handoff.id,
                handoff.run,
                handoff.from_id,
                handoff.from_label,
                handoff.to_id,
                handoff.to_label,
                handoff.task,
                handoff.msg_id,
                handoff.created_at
            ],
        )?;
        self.emit(StreamEvent::Message {
            message: msg.clone(),
        });
        if let Some(l) = inner.live.get_mut(to) {
            l.last_user_msg_at = Some(now);
            l.last_activity_at = now;
            l.nudged_at = None;
        }
        let detail = match stage {
            Some(st) => format!(
                "to stage {st} ({}): {}",
                handoff.to_label,
                truncate(&h.task, 200)
            ),
            None => format!("to {}: {}", handoff.to_label, truncate(&h.task, 200)),
        };
        crew_events::record_for(&inner.db, &h.from, "handoff", Some(&h.run), &detail);
        Self::audit(
            inner,
            "handoff",
            Some(&h.from),
            &format!("to {to} in {} ({} chars)", h.run, content.len()),
        );
        let _ = self.flush(inner, to);
        self.refresh(inner, to, false);
        let _ = self.publish_session(inner, to);
        self.handoff_talk(inner, h, &handoff);
        self.emit(StreamEvent::Handoff { handoff });
        Ok(msg)
    }

    /// A handoff to `name`, which no mate in the sender's project has and no
    /// profile starts, waits as a proposal for the owner
    /// (docs/PROJECTS-PHASE-4.md, 4.6). The sender's part is done, as with
    /// any handoff; the new mate gets it once the owner accepts. Returns the
    /// tool's answer.
    fn propose_handoff(
        &self,
        inner: &mut Inner,
        h: &Handing,
        name: &str,
        keep: bool,
    ) -> Result<String, String> {
        let proposed = (|| -> Result<RouteView> {
            let id = new_id("rt");
            let decision = RouteDecision::Propose {
                name: name.to_owned(),
                role: truncate(&first_line(&h.task), router::ROLE_CHARS),
                mate_id: None,
            };
            inner.db.execute(
                "INSERT INTO routes (id, workspace, rule, decision, state, text, from_id, run,
                                     context, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    id,
                    h.workspace,
                    RouteRule::Handoff.as_str(),
                    serde_json::to_string(&decision).map_err(anyhow::Error::from)?,
                    RouteState::Proposed.as_str(),
                    h.task,
                    h.from,
                    h.run,
                    h.context,
                    h.at
                ],
            )?;
            self.hand_over_from(
                inner,
                h,
                &format!("Proposed a new mate `{name}` to the owner"),
                keep,
            )?;
            Ok(routes::view(&inner.db, &id)?)
        })();
        let route = proposed.map_err(|e| e.to_string())?;
        Self::audit(inner, "route_proposed", Some(&h.from), &route.id);
        self.emit(StreamEvent::Route { route });
        Ok(format!(
            "proposed a new mate `{name}` to the owner; it gets the task once they accept. \
             Now reply to the person with one line"
        ))
    }

    /// The `request_merge` tool: files a merge card for the owner. It shows
    /// at once; what GitHub says of the pull request fills in once it
    /// answers (core/merge_facts.rs).
    pub(super) fn on_request_merge(
        self: &Arc<Self>,
        inner: &mut Inner,
        mate_id: &str,
        pr: &str,
        summary: &str,
    ) -> Result<(), String> {
        let (repo, number) = parse_pr(pr).ok_or_else(|| {
            format!("`{pr}` isn't a pull request; pass its URL or owner/repo#number")
        })?;
        let summary = truncate(summary.trim(), 600);
        if summary.is_empty() {
            return Err("say in a line or two why it's ready to merge".into());
        }
        let merged: bool = inner
            .db
            .query_row(
                "SELECT 1 FROM merges WHERE repo = ?1 AND number = ?2 AND state = 'merged'",
                params![repo, number as i64],
                |_| Ok(()),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .is_some();
        if merged {
            // Nothing to ask: end the review claim and say so (#939).
            Self::end_review_claim(inner, mate_id, &repo, number, "already merged");
            return Err(format!("{repo}#{number} is already merged; no card needed"));
        }
        Self::link_prs(inner, mate_id, &[(repo.clone(), number)]);
        let now = now_ms();
        let existing: Option<String> = inner
            .db
            .query_row(
                "SELECT id FROM merges WHERE repo = ?1 AND number = ?2 AND state IN ('open', 'merging')",
                params![repo, number as i64],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let run = current_run(inner, mate_id);
        let id = match existing {
            Some(id) => {
                inner
                    .db
                    .execute(
                        "UPDATE merges SET summary = ?2, mate_id = ?3, note = NULL WHERE id = ?1",
                        params![id, summary, mate_id],
                    )
                    .map_err(|e| e.to_string())?;
                id
            }
            None => {
                let id = new_id("pr");
                inner
                    .db
                    .execute(
                        "INSERT INTO merges (id, mate_id, run, repo, number, summary, state, created_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'open', ?7)",
                        params![id, mate_id, run, repo, number as i64, summary, now],
                    )
                    .map_err(|e| e.to_string())?;
                id
            }
        };
        let mut note = insert_message(
            inner,
            mate_id,
            Role::System,
            EventKind::Handoff,
            &format!("Asked you to merge {repo}#{number}"),
            None,
            None,
            None,
        )
        .map_err(|e| e.to_string())?;
        let _ = inner.db.execute(
            "UPDATE messages SET run = ?2, delivered_at = ?3, answered_at = ?3 WHERE id = ?1",
            params![note.id, run, now],
        );
        note.run = run;
        self.emit(StreamEvent::Message { message: note });
        Self::audit(
            inner,
            "merge_request",
            Some(mate_id),
            &format!("{repo}#{number}"),
        );
        if let Some(m) = Self::merge_row(inner, &id) {
            self.emit(StreamEvent::Merge { merge: m });
        }
        // The review is done once the card is asked (`review -> end when
        // approved and the merge card is asked`).
        Self::end_review_claim(inner, mate_id, &repo, number, "the merge card is asked");
        self.fetch_merge_facts(repo, number);
        Ok(())
    }

    /// End the review claim `mate_id` holds on `repo#number`. A claim on
    /// another pull request goes on.
    fn end_review_claim(inner: &Inner, mate_id: &str, repo: &str, number: u64, why: &str) {
        // Every review claim the mate holds, not just its newest: another
        // task, or a direct one on the same run, stays where it is.
        let claims: Vec<(String, String, Option<String>)> = inner
            .db
            .prepare(
                "SELECT id, task, context FROM crew_claims
                 WHERE mate_id = ?1 AND state = 'claimed' AND stage = 'review'",
            )
            .and_then(|mut s| {
                s.query_map([mate_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                    .map(|rows| rows.flatten().collect())
            })
            .unwrap_or_default();
        let ws = super::sessions::workspace_of(&inner.db, mate_id)
            .ok()
            .flatten();
        let bare_ok =
            ws.is_none_or(|w| !super::crew_tasks::number_collides(&inner.db, w, repo, number));
        for (id, task, context) in claims {
            // The facts row is empty on a first card (`fetch_merge_facts` runs
            // after), so the task's own closing issues count too: `Review PR
            // #942 (closes #920)` is about #942.
            let mut closes = super::crew_tasks::closes_of(&inner.db, repo, number);
            closes.extend(super::crew_tasks::closing_issues(&task));
            if super::crew_tasks::names_only_in(
                &task,
                context.as_deref(),
                bare_ok,
                repo,
                number,
                &closes,
            ) {
                super::crew_claims::complete_claim(&inner.db, &id, why);
            }
        }
    }

    pub(super) fn merge_row(inner: &Inner, id: &str) -> Option<MergeView> {
        let mut m = inner
            .db
            .query_row(
                &format!("SELECT {MERGE_COLUMNS} FROM merges WHERE id = ?1"),
                [id],
                row_to_merge,
            )
            .optional()
            .ok()
            .flatten()?;
        Self::fill_set(inner, &mut m);
        Self::fill_score(inner, &mut m);
        Some(m)
    }

    /// Open merge cards, plus those answered in the last day.
    pub fn merges(&self) -> Result<Vec<MergeView>> {
        let inner = self.lock();
        let mut stmt = inner.db.prepare(&format!(
            "SELECT {MERGE_COLUMNS} FROM merges
             WHERE state IN ('open', 'merging') OR resolved_at > ?1
             ORDER BY created_at"
        ))?;
        let rows = stmt.query_map([now_ms() - 86_400_000], row_to_merge)?;
        let mut out: Vec<MergeView> = rows.collect::<rusqlite::Result<_>>()?;
        for m in &mut out {
            Self::fill_set(&inner, m);
            Self::fill_score(&inner, m);
        }
        Ok(out)
    }

    /// Handoffs and merged pull requests per local day over the last
    /// `days` days, merges per repository, and the runs that reached a
    /// merge per day, the crew's and each mate's, for the Team tab's graph
    /// and the Project home's Activity tab. Only the coding team's runs
    /// count, not mates passing work around outside it. The counts come
    /// from handoffs and merge cards, so a Claude, Codex or ACP mate counts
    /// the same.
    pub fn activity(&self, days: u32, workspace: Option<u32>) -> Result<ActivityView> {
        let inner = self.lock();
        let since = now_ms() - i64::from(days.clamp(7, 400)) * 86_400_000;
        let runs = team_runs(
            workspace,
            &team_roles(&inner.db, &inner.data_dir, workspace),
        );
        let in_ws = match workspace {
            Some(n) => format!("AND mate_id IN (SELECT id FROM mates WHERE workspace = {n})"),
            None => String::new(),
        };
        let mut stmt = inner.db.prepare(&format!(
            "SELECT day, COUNT(*) FROM (
                 SELECT date(created_at / 1000, 'unixepoch', 'localtime') AS day
                 FROM handoffs WHERE created_at >= ?1 AND run IN ({runs})
                 UNION ALL
                 SELECT date(resolved_at / 1000, 'unixepoch', 'localtime')
                 FROM merges WHERE state = 'merged' AND resolved_at >= ?1 {in_ws}
             ) GROUP BY day ORDER BY day"
        ))?;
        let days = stmt
            .query_map([since], |r| {
                Ok(ActivityDay {
                    date: r.get(0)?,
                    count: r.get(1)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        let mut stmt = inner.db.prepare(&format!(
            "SELECT repo, COUNT(*) AS n FROM merges
             WHERE state = 'merged' AND resolved_at >= ?1 {in_ws}
             GROUP BY repo ORDER BY n DESC, repo LIMIT 5"
        ))?;
        let repos = stmt
            .query_map([since], |r| {
                Ok(RepoActivity {
                    repo: r.get(0)?,
                    merged: r.get(1)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        // A run ships on the day of its first merged pull request.
        let shipped_runs = format!(
            "SELECT run, MIN(resolved_at) AS at FROM merges
             WHERE state = 'merged' AND run IN ({runs})
             GROUP BY run HAVING at >= ?1"
        );
        let mut stmt = inner.db.prepare(&format!(
            "SELECT date(at / 1000, 'unixepoch', 'localtime') AS day, COUNT(*)
             FROM ({shipped_runs}) GROUP BY day ORDER BY day"
        ))?;
        let shipped = stmt
            .query_map([since], |r| {
                Ok(ActivityDay {
                    date: r.get(0)?,
                    count: r.get(1)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        // Who took part in each shipped run: who handed it off, took it, or
        // merged it. UNION keeps each mate once per run.
        let mut stmt = inner.db.prepare(&format!(
            "SELECT p.id, date(s.at / 1000, 'unixepoch', 'localtime') AS day, COUNT(*)
             FROM ({shipped_runs}) s JOIN (
                 SELECT run, from_id AS id FROM handoffs
                 UNION SELECT run, to_id FROM handoffs
                 UNION SELECT run, mate_id FROM merges WHERE run IS NOT NULL
             ) p ON p.run = s.run
             GROUP BY p.id, day ORDER BY p.id, day"
        ))?;
        let rows: Vec<(String, String, u32)> = stmt
            .query_map([since], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut mate_runs: Vec<MateRuns> = vec![];
        for (mate_id, date, count) in rows {
            if mate_runs.last().is_none_or(|m| m.mate_id != mate_id) {
                let role = Self::activity_role(&inner, &mate_id);
                mate_runs.push(MateRuns {
                    mate_id,
                    role,
                    days: vec![],
                });
            }
            if let Some(m) = mate_runs.last_mut() {
                m.days.push(ActivityDay { date, count });
            }
        }
        Ok(ActivityView {
            days,
            repos,
            shipped,
            mate_runs,
        })
    }

    /// The role `mate_id` fills in its workspace's crew map, for the words
    /// its activity row uses: `router` for the router, empty for an id no
    /// mate holds now.
    fn activity_role(inner: &Inner, mate_id: &str) -> String {
        if mate_id == "router" {
            return mate_id.to_string();
        }
        let Some(l) = inner.live.get(mate_id) else {
            return String::new();
        };
        let n = sessions::runs_in(&inner.db, &l.rec);
        let map = if crew_on(&inner.db, n) {
            crew_map(&inner.db, &inner.data_dir, n).map
        } else {
            crew::CrewMap::default_map()
        };
        mate_role(&map, &l.rec)
    }

    /// The newest runs, each with its steps and merge cards. With
    /// `team_only`, just the coding team's runs: those that went through
    /// pm, eng or review, or ended in a merge card. With `workspace`, just
    /// the runs of the team in that workspace.
    pub fn runs(
        &self,
        limit: u32,
        team_only: bool,
        workspace: Option<u32>,
    ) -> Result<Vec<RunView>> {
        let inner = self.lock();
        let filter = match (team_only, workspace) {
            (true, w) => format!(
                "WHERE run IN ({})",
                team_runs(w, &team_roles(&inner.db, &inner.data_dir, w))
            ),
            // Any mate's runs in workspace `n`: where the run started, or a
            // merge card one of its mates filed.
            (false, Some(n)) => format!(
                "WHERE run IN (SELECT id FROM runs WHERE workspace = {n}
                   UNION SELECT g.run FROM merges g JOIN mates m ON m.id = g.mate_id
                   WHERE g.run IS NOT NULL AND m.workspace = {n})"
            ),
            (false, None) => String::new(),
        };
        let mut stmt = inner.db.prepare(&format!(
            "SELECT run, MIN(created_at), MAX(created_at) FROM handoffs {filter}
             GROUP BY run ORDER BY MAX(created_at) DESC LIMIT ?1"
        ))?;
        let heads: Vec<(String, i64, i64)> = stmt
            .query_map([limit.clamp(1, 50)], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let mut out = Vec::new();
        for (id, started_at, mut updated_at) in heads {
            let steps: Vec<HandoffView> = inner
                .db
                .prepare(&format!(
                    "SELECT {HANDOFF_COLUMNS} FROM handoffs WHERE run = ?1 ORDER BY created_at"
                ))?
                .query_map([&id], row_to_handoff)?
                .collect::<rusqlite::Result<_>>()?;
            let mut merges: Vec<MergeView> = inner
                .db
                .prepare(&format!(
                    "SELECT {MERGE_COLUMNS} FROM merges WHERE run = ?1 ORDER BY created_at"
                ))?
                .query_map([&id], row_to_merge)?
                .collect::<rusqlite::Result<_>>()?;
            for m in &mut merges {
                Self::fill_set(&inner, m);
                Self::fill_score(&inner, m);
                updated_at = updated_at.max(m.resolved_at.unwrap_or(m.created_at));
            }
            let active = sessions::active_step_view(&inner.db, &id)?;
            out.push(RunView {
                id,
                started_at,
                updated_at,
                steps,
                merges,
                active,
            });
        }
        Ok(out)
    }

    /// Marks a merge card as merging and returns what to merge with which
    /// profile's GitHub sign-in: `(profile, owner/repo, number)`.
    pub fn begin_merge(&self, id: &str) -> Result<(String, String, u64)> {
        let mut inner = self.lock();
        let m = Self::merge_row(&inner, id)
            .ok_or_else(|| CoreError::NotFound(format!("no merge request `{id}`")))?;
        if m.state != MergeState::Open {
            return Err(CoreError::Conflict(format!(
                "{}#{} is already {}",
                m.repo,
                m.number,
                merge_state_str(m.state)
            )));
        }
        let profile: String = inner.db.query_row(
            "SELECT profile FROM mates WHERE id = ?1",
            [&m.mate_id],
            |r| r.get(0),
        )?;
        inner.db.execute(
            "UPDATE merges SET state = 'merging', note = NULL WHERE id = ?1",
            [id],
        )?;
        Self::audit(
            &inner,
            "merge_approved",
            Some(&m.mate_id),
            &format!("{}#{}", m.repo, m.number),
        );
        if let Some(m) = Self::merge_row(&inner, id) {
            self.emit(StreamEvent::Merge { merge: m });
        }
        self.refresh(&mut inner, &m.mate_id.clone(), false);
        Ok((profile, m.repo, m.number))
    }

    /// Records how a merge went. A failure puts the card back to open with
    /// the reason, so the owner can try again once it's fixed.
    pub fn finish_merge(
        &self,
        id: &str,
        result: std::result::Result<String, String>,
    ) -> Result<MergeView> {
        let mut inner = self.lock();
        let m = Self::merge_row(&inner, id)
            .ok_or_else(|| CoreError::NotFound(format!("no merge request `{id}`")))?;
        // Settled already (the poller saw GitHub's merge first, #795): the
        // mate was told once, and a late failure of the call doesn't undo it.
        if m.state == MergeState::Merged {
            return Ok(m);
        }
        let now = now_ms();
        let pr = format!("{}#{}", m.repo, m.number);
        match &result {
            Ok(sha) => {
                inner.db.execute(
                    "UPDATE merges SET state = 'merged', note = ?2, resolved_at = ?3 WHERE id = ?1",
                    params![id, sha, now],
                )?;
                Self::audit(&inner, "merged", Some(&m.mate_id), &pr);
                let ended = Self::drop_settled_tasks(&inner, &m.mate_id, &m.repo, m.number, true);
                for holder in ended {
                    let tell = format!(
                        "{pr} was merged, so your claim on it is over. Reply with one line.",
                    );
                    self.tell(&mut inner, &holder, &tell, None);
                }
                let tell = format!(
                    "The owner approved and ttyl merged {pr} ({}). Don't merge it again. \
                     Reply with one line for the team stand-up.",
                    m.url
                );
                self.tell(&mut inner, &m.mate_id, &tell, m.run.as_deref());
                if let Some(origin) = m.run.as_deref().and_then(|r| Self::run_origin(&inner, r)) {
                    if origin != m.mate_id {
                        let tell = format!(
                            "{pr} from your run was merged ({}). Close out the issue it came \
                             from (mark it done and link the PR), then reply with a one-line \
                             stand-up: what shipped and anything left over.",
                            m.url
                        );
                        self.tell(&mut inner, &origin, &tell, m.run.as_deref());
                    }
                }
            }
            Err(why) => {
                inner.db.execute(
                    "UPDATE merges SET state = 'open', note = ?2 WHERE id = ?1",
                    params![id, truncate(why, 300)],
                )?;
                Self::audit(
                    &inner,
                    "merge_failed",
                    Some(&m.mate_id),
                    &format!("{pr}: {why}"),
                );
            }
        }
        let out = Self::merge_row(&inner, id).expect("merge row");
        self.emit(StreamEvent::Merge { merge: out.clone() });
        self.refresh(&mut inner, &m.mate_id, false);
        Ok(out)
    }

    pub fn decline_merge(&self, id: &str, note: Option<String>) -> Result<MergeView> {
        let mut inner = self.lock();
        let m = Self::merge_row(&inner, id)
            .ok_or_else(|| CoreError::NotFound(format!("no merge request `{id}`")))?;
        if m.state != MergeState::Open {
            return Err(CoreError::Conflict(format!(
                "{}#{} is already {}",
                m.repo,
                m.number,
                merge_state_str(m.state)
            )));
        }
        let note = note
            .map(|n| truncate(n.trim(), 600))
            .filter(|n| !n.is_empty());
        inner.db.execute(
            "UPDATE merges SET state = 'declined', note = ?2, resolved_at = ?3, wait_green = 0
             WHERE id = ?1",
            params![id, note, now_ms()],
        )?;
        let pr = format!("{}#{}", m.repo, m.number);
        Self::audit(&inner, "merge_declined", Some(&m.mate_id), &pr);
        let tell = match &note {
            Some(n) => format!("The owner isn't merging {pr} yet: \"{n}\". Don't merge it yourself. Act on the note if it asks for changes, otherwise wait."),
            None => format!("The owner isn't merging {pr} yet. Don't merge it yourself; wait for instructions."),
        };
        self.tell(&mut inner, &m.mate_id, &tell, m.run.as_deref());
        let out = Self::merge_row(&inner, id).expect("merge row");
        self.emit(StreamEvent::Merge { merge: out.clone() });
        self.refresh(&mut inner, &m.mate_id, false);
        Ok(out)
    }

    /// Closes a card whose pull request was closed on GitHub without
    /// merging (#795): nothing is left to merge, and the mate is told.
    pub(super) fn decline_merge_closed(&self, id: &str) -> Result<MergeView> {
        let mut inner = self.lock();
        let m = Self::merge_row(&inner, id)
            .ok_or_else(|| CoreError::NotFound(format!("no merge request `{id}`")))?;
        if !matches!(m.state, MergeState::Open | MergeState::Merging) {
            return Ok(m);
        }
        inner.db.execute(
            "UPDATE merges SET state = 'declined', note = ?2, resolved_at = ?3, wait_green = 0
             WHERE id = ?1",
            params![
                id,
                "The pull request was closed on GitHub without merging.",
                now_ms()
            ],
        )?;
        let pr = format!("{}#{}", m.repo, m.number);
        Self::audit(&inner, "merge_closed", Some(&m.mate_id), &pr);
        Self::drop_settled_tasks(&inner, &m.mate_id, &m.repo, m.number, false);
        let tell = format!(
            "{pr} was closed on GitHub without merging, so its merge request is over. Don't merge it."
        );
        self.tell(&mut inner, &m.mate_id, &tell, m.run.as_deref());
        let out = Self::merge_row(&inner, id).expect("merge row");
        self.emit(StreamEvent::Merge { merge: out.clone() });
        self.refresh(&mut inner, &m.mate_id, false);
        Ok(out)
    }

    /// A pull request merged or closed (#906): the queued tasks that name
    /// only it have no work left.
    pub(super) fn drop_settled_tasks(
        inner: &Inner,
        mate_id: &str,
        repo: &str,
        number: u64,
        merged: bool,
    ) -> Vec<String> {
        match super::sessions::workspace_of(&inner.db, mate_id) {
            Ok(Some(ws)) => {
                let closes = super::crew_tasks::closes_of(&inner.db, repo, number);
                super::crew_tasks::drop_for_pr(&inner.db, ws, repo, number, &closes, merged)
            }
            _ => Vec::new(),
        }
    }

    /// The mate that started a run.
    pub(super) fn run_origin(inner: &Inner, run: &str) -> Option<String> {
        inner
            .db
            .query_row(
                "SELECT from_id FROM handoffs WHERE run = ?1 ORDER BY created_at LIMIT 1",
                [run],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten()
    }

    /// A message from ttyl itself to an open mate (not shown in its box).
    pub(super) fn tell(&self, inner: &mut Inner, mate_id: &str, text: &str, run: Option<&str>) {
        if inner.live.get(mate_id).is_none_or(|l| l.closing) {
            return;
        }
        let Ok(msg) = insert_message(
            inner,
            mate_id,
            Role::User,
            EventKind::System,
            text,
            None,
            None,
            None,
        ) else {
            return;
        };
        let _ = inner.db.execute(
            "UPDATE messages SET run = ?2 WHERE id = ?1",
            params![msg.id, run],
        );
        if let Some(run) = run {
            // In the mate's session of that run, when it has one: it may work
            // on something else by now, and goes there once its turn ends.
            let _ = inner.db.execute(
                "UPDATE messages SET session_id = COALESCE(
                    (SELECT id FROM sessions WHERE mate_id = ?2 AND run_id = ?3), session_id)
                 WHERE id = ?1",
                params![msg.id, mate_id, run],
            );
            let kinds = [crew_waits::MERGE];
            crew_waits::told(&inner.db, mate_id, run, &kinds, "its merge card is settled");
        }
        let now = now_ms();
        if let Some(l) = inner.live.get_mut(mate_id) {
            l.last_user_msg_at = Some(now);
            l.last_activity_at = now;
        }
        let _ = self.flush(inner, mate_id);
        self.refresh(inner, mate_id, false);
    }

    // ---- team setup -----------------------------------------------------

    /// Sets the coding team up in workspace `n`: installs the pm, eng and
    /// review profiles, marks the workspace, adds a paused weekday triage
    /// routine for its pm, and starts the three mates there. The team works
    /// in the workspace's repositories, each mate in its own worktree (this
    /// turns `worktrees` on); a workspace whose first directory is inside a
    /// git checkout and has none gets that checkout added.
    pub fn setup_team(self: &Arc<Self>, n: u32) -> Result<FactoryView> {
        workspaces::check_n(n)?;
        let ws = workspaces::load(&self.lock().db, n);
        if ws.all_repos().is_empty() {
            let top = ws
                .dirs
                .first()
                .and_then(|d| git_in(d, &["rev-parse", "--show-toplevel"]).ok())
                .filter(|o| o.status.success())
                .map(|o| PathBuf::from(String::from_utf8_lossy(&o.stdout).trim()))
                .filter(|t| t.join(".git").is_dir());
            let Some(top) = top else {
                return Err(CoreError::BadRequest(format!(
                    "add a git repository to workspace {n} first: the team works in the \
                     workspace's repositories"
                )));
            };
            self.put_workspace(
                n,
                PutWorkspace {
                    dirs: Some(
                        ws.dirs
                            .iter()
                            .map(|d| d.display().to_string())
                            .chain([top.display().to_string()])
                            .collect(),
                    ),
                    ..Default::default()
                },
            )?;
        }
        for role in ROLES {
            self.install_profile(role.name, role.persona, Some(role.settings))?;
            let dir = self.cfg.profiles_dir.join(role.name);
            let mut cfg = read_profile_config(&dir);
            cfg["role"] = serde_json::json!(role.name);
            if let Some(o) = cfg.as_object_mut() {
                o.remove("repos");
            }
            let text = serde_json::to_string_pretty(&cfg).map_err(anyhow::Error::from)?;
            std::fs::write(dir.join(PROFILE_CONFIG), text + "\n")?;
        }
        {
            let inner = self.lock();
            inner.db.execute(
                "INSERT INTO workspaces (n, context, updated_at, team, worktrees)
                 VALUES (?1, '', ?2, 1, 1)
                 ON CONFLICT(n) DO UPDATE SET team = 1, worktrees = 1",
                params![n, now_ms()],
            )?;
            Self::audit(&inner, "team_setup", None, &format!("workspace {n}"));
        }
        let has_triage = self
            .routines()?
            .iter()
            .any(|r| r.mate == "pm" && r.profile == "pm" && r.workspace == n);
        if !has_triage {
            self.create_routine(CreateRoutine {
                mate: "pm".into(),
                profile: Some("pm".into()),
                workspace: n,
                schedule: TRIAGE_SCHEDULE.into(),
                prompt: triage_prompt(&self.team_issues(n)),
                enabled: Some(false),
                title: Some("Triage new issues".into()),
                ..Default::default()
            })?;
        }
        // The three show up in the workspace right away; with no room left
        // they start on their first handoff instead.
        for role in ROLES {
            let open = {
                let inner = self.lock();
                name_taken(&inner, role.name, n, None)
            };
            if open {
                continue;
            }
            if let Err(e) = self.create(CreateMate {
                profile: Some(role.name.into()),
                name: Some(role.name.into()),
                workspace: Some(n),
                ..Default::default()
            }) {
                tracing::info!("not starting {} in workspace {n} yet: {e}", role.name);
                break;
            }
        }
        let view = self.workspace(n)?;
        self.emit(StreamEvent::Workspace { workspace: view });
        self.team(n)
    }

    /// Takes the coding team out of workspace `n`: its triage routine goes,
    /// and pm, eng and review stay open as ordinary mates until closed.
    pub fn remove_team(&self, n: u32) -> Result<FactoryView> {
        workspaces::check_n(n)?;
        {
            let inner = self.lock();
            inner
                .db
                .execute("UPDATE workspaces SET team = 0 WHERE n = ?1", [n])?;
            Self::audit(&inner, "team_removed", None, &format!("workspace {n}"));
        }
        let triage: Vec<String> = self
            .routines()?
            .into_iter()
            .filter(|r| r.mate == "pm" && r.profile == "pm" && r.workspace == n)
            .map(|r| r.id)
            .collect();
        for id in triage {
            self.delete_routine(&id)?;
        }
        let view = self.workspace(n)?;
        self.emit(StreamEvent::Workspace { workspace: view });
        self.team(n)
    }

    /// Where workspace `n`'s team takes its issues from.
    fn team_issues(&self, n: u32) -> String {
        self.lock()
            .db
            .query_row(
                "SELECT team_issues FROM workspaces WHERE n = ?1",
                [n],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()
            .ok()
            .flatten()
            .flatten()
            .unwrap_or_else(|| DEFAULT_ISSUES.into())
    }

    /// Picks the issue tracker workspace `n`'s team works from. The triage
    /// routine follows unless the owner rewrote its prompt, and the mates
    /// there hear about it with the workspace context.
    pub fn set_team_issues(&self, n: u32, issues: &str) -> Result<FactoryView> {
        workspaces::check_n(n)?;
        if !ISSUE_SOURCES.iter().any(|(id, _)| *id == issues) {
            return Err(CoreError::BadRequest(format!(
                "the team can take issues from {}",
                ISSUE_SOURCES
                    .iter()
                    .map(|(id, _)| *id)
                    .collect::<Vec<_>>()
                    .join(", ")
            )));
        }
        let old = self.team_issues(n);
        {
            let inner = self.lock();
            inner.db.execute(
                "INSERT INTO workspaces (n, context, updated_at, team_issues) VALUES (?1, '', ?2, ?3)
                 ON CONFLICT(n) DO UPDATE SET team_issues = ?3",
                params![n, now_ms(), issues],
            )?;
            Self::audit(
                &inner,
                "team_issues",
                None,
                &format!("workspace {n}: {issues}"),
            );
        }
        let triage = self.routines()?.into_iter().find(|r| {
            r.mate == "pm"
                && r.profile == "pm"
                && r.workspace == n
                && r.prompt == triage_prompt(&old)
        });
        if let Some(r) = triage {
            self.patch_routine(
                &r.id,
                ttyl_api::api::PatchRoutine {
                    prompt: Some(triage_prompt(issues)),
                    ..Default::default()
                },
            )?;
        }
        {
            let mut inner = self.lock();
            let ids: Vec<String> = inner
                .live
                .values()
                .filter(|l| !l.closing && l.rec.workspace == n)
                .map(|l| l.rec.id.clone())
                .collect();
            for id in ids {
                workspaces::push_context(&mut inner, &id);
            }
        }
        self.team(n)
    }

    /// The coding team in workspace `n`.
    pub fn team(&self, n: u32) -> Result<FactoryView> {
        workspaces::check_n(n)?;
        let (on, repos) = {
            let inner = self.lock();
            let ws = workspaces::load(&inner.db, n);
            (workspaces::team_on(&inner.db, n), ws.all_repos())
        };
        let issues = self.team_issues(n);
        let integrations = self.integrations().ok();
        let roles = ROLES
            .iter()
            .map(|role| {
                let installed = self
                    .cfg
                    .profiles_dir
                    .join(role.name)
                    .join("CLAUDE.md")
                    .exists();
                let connected = integrations
                    .map(|i| i.connected(role.name))
                    .unwrap_or_default();
                let mate = {
                    let inner = self.lock();
                    by_name(&inner, role.name, Some(n)).map(|l| l.rec.id.clone())
                };
                RoleView {
                    role: role.name.into(),
                    blurb: role.blurb.into(),
                    installed,
                    mate,
                    missing: role_needs(role, &issues)
                        .into_iter()
                        .filter(|n| !connected.iter().any(|c| c == n))
                        .collect(),
                }
            })
            .collect();
        let routine_id = self
            .routines()?
            .into_iter()
            .find(|r| r.mate == "pm" && r.profile == "pm" && r.workspace == n)
            .map(|r| r.id);
        Ok(FactoryView {
            workspace: n,
            on,
            issues,
            issue_sources: ISSUE_SOURCES
                .iter()
                .map(|(id, name)| IssueSource {
                    id: (*id).into(),
                    name: (*name).into(),
                })
                .collect(),
            repos: repos.iter().map(|r| r.display().to_string()).collect(),
            roles,
            routine_id,
        })
    }
}

/// The integrations a role works through in a team taking issues from
/// `issues`: pm needs that tracker and GitHub, the others GitHub.
fn role_needs(role: &TeamRole, issues: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for n in role.needs {
        let n = if *n == "linear" { issues } else { n };
        if !out.iter().any(|o| o == n) {
            out.push(n.to_string());
        }
    }
    out
}

pub(super) fn first_line(s: &str) -> String {
    truncate(s.lines().next().unwrap_or(""), 120)
}

#[cfg(test)]
mod tests {
    use super::{git_in, git_worktree, parse_pr};

    #[test]
    fn worktrees_of_one_repository_can_be_asked_for_at_once() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path().join("repo");
        std::fs::create_dir(&repo).unwrap();
        for args in [
            &["init", "-q"][..],
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@example.com",
                "commit",
                "-q",
                "--allow-empty",
                "-m",
                "base",
            ],
        ] {
            assert!(git_in(&repo, args).unwrap().status.success());
        }
        std::thread::scope(|s| {
            for k in 0..12 {
                let (repo, dest) = (&repo, temp.path().join(format!("m{k}")).join("repo"));
                s.spawn(move || {
                    let dest = dest.display().to_string();
                    let out = git_worktree(repo, &["add", "--detach", &dest]).unwrap();
                    let said = String::from_utf8_lossy(&out.stderr);
                    assert!(out.status.success(), "{said}");
                });
            }
        });
    }

    #[test]
    fn pull_request_references() {
        let want = Some(("warpy-ai/ttyl".to_string(), 12));
        assert_eq!(parse_pr("https://github.com/warpy-ai/ttyl/pull/12"), want);
        assert_eq!(parse_pr("github.com/warpy-ai/ttyl/pull/12/files"), want);
        assert_eq!(parse_pr("warpy-ai/ttyl#12"), want);
        assert_eq!(parse_pr("warpy-ai/ttyl#0"), None);
        assert_eq!(parse_pr("https://gitlab.com/a/b/pull/1"), None);
        assert_eq!(parse_pr("a b/c#1"), None);
        assert_eq!(parse_pr("https://github.com/a/b/issues/3"), None);
    }
}
