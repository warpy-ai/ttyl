//! The scan: the projects the owner
//! works on with other agents, from Claude Code's, Codex's and Gemini CLI's
//! session files, from Cursor's and Grok Build's session homes (family.rs),
//! and from the ACP agents that list their sessions (acp.rs). Each
//! transcript is read in place from the top until its
//! folder turns up, and the folder resolves to a project (resolve.rs).
//! `<data>/scan-cache.json` keeps what each file said under the file's
//! stamp, so an unchanged file costs a stat.
//!
//! It reads only what docs/PROJECTS.md, "Compliance", lists, writes only in
//! ttyl's data folder, and never decodes a `session-owner` record.

mod acp;
pub(crate) mod claude;
mod codex;
mod family;
mod gemini;
mod resolve;
#[cfg(test)]
mod tests;

pub(crate) use acp::Role;
#[cfg(test)]
pub(crate) use acp::{Listed, Listing};
pub(crate) use claude::slug as claude_slug;
pub(crate) use resolve::{git_root, real_path};

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::BufRead as _;
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::StreamExt as _;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use ttyl_api::api::{AgentCount, AgentScan, Candidate, ScanView, StreamEvent, Unlisted};

use crate::agents::Catalog;
use resolve::{Checkout, Place, Rules};

use super::backlog::{History, Keep, Said};
use super::{workspaces, Core, Result};

/// Transcripts read per agent, newest first.
const MAX_FILES: usize = 5_000;
/// Bytes read in one scan.
const MAX_BYTES: u64 = 64 << 20;
/// Bytes read from one file before the record with its folder starts.
const MAX_TOP: u64 = 1 << 20;
/// The longest record read: Claude keeps a pasted image in the record that
/// carries the folder, after the message.
const MAX_RECORD: u64 = 16 << 20;
/// What counts as recent.
const RECENT_MS: i64 = 30 * 24 * 3_600_000;
/// How long a folder has to answer.
const PROBE_LIMIT: Duration = Duration::from_secs(2);
/// How long a round's answers stand for an import. The import names
/// candidates from the sheet the owner just looked over, which shows the
/// latest round; an import later than this lists again.
const ROUND_FRESH: Duration = Duration::from_secs(10 * 60);
const CACHE_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) enum Agent {
    Claude,
    Codex,
    Gemini,
    /// An agent that listed its sessions over ACP, by its catalog id.
    Acp(&'static str),
}

impl Agent {
    /// Its id in ttyl's agent catalog (agents.rs).
    pub(crate) fn id(self) -> &'static str {
        match self {
            Agent::Claude => "claude",
            Agent::Codex => "codex",
            Agent::Gemini => "gemini",
            Agent::Acp(id) => id,
        }
    }
}

/// What the scan reads and leaves out.
pub(crate) struct ScanConfig {
    pub home: PathBuf,
    pub claude_home: PathBuf,
    pub codex_home: PathBuf,
    pub gemini_home: PathBuf,
    /// Cursor and Grok Build session homes ([`crate::agents::CURSOR_FAMILY`]).
    /// An empty home contributes no sessions.
    pub family: Vec<crate::agents::FamilyHome>,
    /// ttyld's data folder: the cache, and the copy of Codex's database.
    pub data_dir: PathBuf,
    pub rules: Rules,
    /// Native ids of sessions ttyl's own workers made or ran. An imported
    /// session's id is the owner's, so it isn't one.
    pub own: HashSet<String>,
    /// Each project's folders.
    pub workspaces: Vec<(u32, Vec<PathBuf>)>,
    /// What the ACP agents listed (acp.rs).
    pub acp: Vec<acp::Listing>,
    pub now: i64,
    pub probe_limit: Duration,
}

#[cfg(test)]
impl ScanConfig {
    /// Reads the agents' homes in `home` and leaves out only `excluded`:
    /// a fixture in a temporary folder, which a real scan would leave out.
    pub(crate) fn at_home(self, home: &Path, excluded: Vec<PathBuf>) -> ScanConfig {
        ScanConfig {
            home: home.to_path_buf(),
            claude_home: home.join(".claude"),
            codex_home: home.join(".codex"),
            gemini_home: home.join(".gemini"),
            family: crate::agents::family_homes_with(home, |_| None),
            rules: Rules::new(home, excluded, None),
            ..self
        }
    }
}

/// What one transcript says, as the cache keeps it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Read {
    Session {
        id: String,
        /// The folder it started in. Gemini CLI's comes from
        /// `projects.json` instead.
        cwd: Option<String>,
        /// How a Claude session came in: `claude-desktop`, `sdk-ts`, `cli`.
        entrypoint: Option<String>,
    },
    /// A Codex thread ttyl started.
    Own,
    Skip(Skip),
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Skip {
    /// An id a resume can't take.
    NotResumable,
    Sidechain,
    Subagent,
    Compressed,
    /// A chat with no owner message.
    Empty,
    NoFolder,
    /// No folder in a record that starts within the first [`MAX_TOP`]
    /// bytes, or a record past [`MAX_RECORD`].
    TooLong,
    Unreadable,
}

/// A session the files or an agent's list say ran in a folder.
#[derive(Debug, Clone)]
pub(crate) struct Found {
    pub agent: Agent,
    pub native_id: String,
    /// The folder it started in.
    pub folder: Option<PathBuf>,
    /// Unix ms the transcript last changed, or the list's `updatedAt`.
    pub last: i64,
    pub source: Source,
}

/// Where a session's messages are.
#[derive(Debug, Clone)]
pub(crate) enum Source {
    /// Its transcript.
    File(PathBuf),
    /// The ACP agent that listed it, with the title the list gave.
    Acp { title: Option<String> },
}

/// What a scan found: the candidates, and each one's sessions by its key,
/// which an import brings in.
pub(crate) struct Survey {
    pub view: ScanView,
    pub sessions: HashMap<String, Vec<Found>>,
}

/// A transcript on disk, before it is read.
pub(crate) struct Transcript {
    pub path: PathBuf,
    /// `size:mtime_ns:dev:ino`, or `size:mtime_ns` on Windows.
    pub stamp: String,
    pub last: i64,
    pub size: u64,
}

pub(crate) fn transcript(path: PathBuf) -> Option<Transcript> {
    let m = std::fs::metadata(&path).ok().filter(|m| m.is_file())?;
    Some(Transcript {
        stamp: stamp_of(&m),
        last: mtime_ns(&m).div_euclid(1_000_000) as i64,
        size: m.len(),
        path,
    })
}

/// A transcript's [`Transcript::stamp`]. Windows has no inode on stable
/// Rust, so there size and mtime alone tell a changed file.
fn stamp_of(m: &std::fs::Metadata) -> String {
    let ns = mtime_ns(m);
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        format!("{}:{ns}:{}:{}", m.len(), m.dev(), m.ino())
    }
    #[cfg(not(unix))]
    format!("{}:{ns}", m.len())
}

/// When the file last changed, in nanoseconds since 1970.
#[cfg(unix)]
fn mtime_ns(m: &std::fs::Metadata) -> i128 {
    use std::os::unix::fs::MetadataExt;
    i128::from(m.mtime()) * 1_000_000_000 + i128::from(m.mtime_nsec())
}

/// When the file last changed, in nanoseconds since 1970.
#[cfg(not(unix))]
fn mtime_ns(m: &std::fs::Metadata) -> i128 {
    m.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos() as i128)
}

#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
struct Cache {
    version: u32,
    files: HashMap<String, Cached>,
    #[serde(default)]
    codex_roots: Option<codex::Roots>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Cached {
    stamp: String,
    read: Read,
}

impl Cache {
    fn load(path: &Path) -> Cache {
        std::fs::read(path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Cache>(&b).ok())
            .filter(|c| c.version == CACHE_VERSION)
            .unwrap_or_default()
    }

    /// Written to a temporary file and renamed over the old one.
    fn save(&self, path: &Path) {
        let Ok(text) = serde_json::to_string(self) else {
            return;
        };
        let tmp = path.with_extension("json.tmp");
        if crate::util::write_private(&tmp, &text).is_ok() {
            let _ = std::fs::rename(&tmp, path);
        }
    }
}

/// Bytes read so far in this scan.
#[derive(Default)]
struct Budget {
    spent: u64,
}

/// Reads `path` a line at a time from the top until `each` makes something
/// of a line. `None` when the file ends first.
fn read_top(
    path: &Path,
    budget: &mut Budget,
    mut each: impl FnMut(&[u8]) -> Option<Read>,
) -> Option<Read> {
    let Ok(file) = std::fs::File::open(path) else {
        return Some(Read::Skip(Skip::Unreadable));
    };
    let mut lines = std::io::BufReader::new(file);
    let mut line = Vec::new();
    let mut read = 0;
    loop {
        if read >= MAX_TOP {
            return Some(Read::Skip(Skip::TooLong));
        }
        line.clear();
        match (&mut lines).take(MAX_RECORD).read_until(b'\n', &mut line) {
            Ok(0) => return None,
            Ok(n) if n as u64 == MAX_RECORD && !line.ends_with(b"\n") => {
                budget.spent += n as u64;
                return Some(Read::Skip(Skip::TooLong));
            }
            Ok(n) => {
                read += n as u64;
                budget.spent += n as u64;
            }
            Err(_) => return Some(Read::Skip(Skip::Unreadable)),
        }
        if session_owner(&line) {
            continue;
        }
        if let Some(out) = each(&line) {
            return Some(out);
        }
    }
}

/// Whether a line is a `session-owner` record, which holds account ids. It
/// is never decoded.
fn session_owner(line: &[u8]) -> bool {
    const TAG: &[u8] = b"\"session-owner\"";
    let mut from = 0;
    while let Some(i) = find(&line[from..], TAG) {
        let before = line[..from + i].trim_ascii_end();
        if let Some(b) = before.strip_suffix(b":") {
            if b.trim_ascii_end().ends_with(b"\"type\"") {
                return true;
            }
        }
        from += i + TAG.len();
    }
    false
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    memchr::memmem::find(hay, needle)
}

#[cfg(test)]
thread_local! {
    /// Every line [`decode`] was given, for the tests.
    static DECODED: std::cell::RefCell<Vec<Vec<u8>>> = std::cell::RefCell::default();
}

/// One JSONL record.
fn decode<T: DeserializeOwned>(line: &[u8]) -> Option<T> {
    #[cfg(test)]
    DECODED.with(|d| d.borrow_mut().push(line.to_vec()));
    serde_json::from_slice(line).ok()
}

/// What an import reads of a transcript, to its end.
pub(crate) struct Conversation {
    /// Where it resumes: the folder it started in, or the one a Claude
    /// `relocated` record moved its transcript to.
    pub folder: PathBuf,
    /// Older sessions' ids its records carry: the ones it resumed or forked.
    pub carries: Vec<String>,
    /// The name the owner or the agent gave it last.
    pub title: Option<String>,
    pub history: History,
    /// Bytes read.
    pub read: u64,
}

/// Reads the transcript at `path` of a session that started in `first` to
/// its end. Codex's titles live apart from its transcripts
/// ([`codex_titles`]).
pub(crate) fn conversation(
    agent: Agent,
    path: &Path,
    first: &Path,
    codex_titles: &HashMap<String, String>,
) -> std::io::Result<Conversation> {
    match agent {
        Agent::Claude => claude::conversation(path, first),
        Agent::Codex => codex::conversation(path, first, codex_titles),
        Agent::Gemini => gemini::conversation(path, first),
        Agent::Acp(id) if id == crate::agents::FAMILY_AGENT => family::conversation(path, first),
        Agent::Acp(id) => Err(std::io::Error::other(format!(
            "{id} keeps no transcript ttyl reads"
        ))),
    }
}

/// The name Codex gave each thread.
pub(crate) fn codex_titles(cfg: &ScanConfig) -> HashMap<String, String> {
    codex::titles(&cfg.codex_home)
}

/// Calls `each` with every line of `path` but `session-owner` records and
/// records past [`MAX_RECORD`], and returns the bytes it read.
fn each_line(path: &Path, mut each: impl FnMut(&[u8])) -> std::io::Result<u64> {
    let mut lines = std::io::BufReader::new(std::fs::File::open(path)?);
    let mut line = Vec::new();
    let mut read = 0;
    // In a record past MAX_RECORD, until its end.
    let mut long = false;
    loop {
        line.clear();
        let n = (&mut lines).take(MAX_RECORD).read_until(b'\n', &mut line)?;
        if n == 0 {
            return Ok(read);
        }
        read += n as u64;
        let ends = line.ends_with(b"\n");
        if long || (!ends && n as u64 == MAX_RECORD) {
            long = !ends;
            continue;
        }
        if !session_owner(&line) {
            each(&line);
        }
    }
}

/// What an agent writes in the owner's turn that the owner didn't type and
/// that doesn't open with a tag.
const PREAMBLE: [&str; 2] = ["# AGENTS.md", "Caveat:"];

/// A message of a history, when it has text someone typed or the agent
/// wrote. `at` is Unix ms, 0 when the record had no time.
///
/// An owner's turn that opens with a tag is the agent's or the app's: a
/// session context, a command and its output, a task notification, the
/// IDE's selection, ttyl's own channel. Claude Desktop puts a
/// `<system-reminder>` before what the owner typed, so that goes first.
pub(crate) fn said(owner: bool, text: &str, at: i64) -> Option<Said> {
    let mut text = text.trim();
    while let Some(rest) = owner
        .then(|| text.strip_prefix("<system-reminder>"))
        .flatten()
    {
        text = rest
            .split_once("</system-reminder>")
            .map_or("", |(_, after)| after.trim_start());
    }
    let made = (owner && text.starts_with('<')) || PREAMBLE.iter().any(|p| text.starts_with(p));
    (!text.is_empty() && !made).then(|| Said {
        owner,
        text: text.to_owned(),
        at,
    })
}

/// The text of a message's content: a string, or its text parts joined.
fn text_of(content: Option<&serde_json::Value>) -> String {
    use serde_json::Value;
    match content {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(parts)) => parts
            .iter()
            .filter(|p| {
                matches!(
                    p.get("type").and_then(Value::as_str),
                    None | Some("text" | "input_text" | "output_text")
                )
            })
            .filter_map(|p| p.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// Unix ms of an RFC 3339 time.
fn ms_of(at: Option<&str>) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(at?)
        .ok()
        .map(|t| t.timestamp_millis())
}

/// Where an agent keeps its transcripts.
type Files = fn(&ScanConfig) -> Vec<PathBuf>;
/// What one transcript says.
type Reader = fn(&Path, &mut Budget) -> Read;

/// The agents read from files, and how.
const FILE_AGENTS: [(Agent, Files, Reader); 3] = [
    (
        Agent::Claude,
        |cfg| claude::files(&cfg.claude_home),
        claude::read,
    ),
    (
        Agent::Codex,
        |cfg| codex::files(&cfg.codex_home),
        codex::read,
    ),
    (
        Agent::Gemini,
        |cfg| gemini::files(&cfg.gemini_home),
        gemini::read,
    ),
];

/// A folder's entries that aren't hidden.
fn entries(dir: &Path) -> Vec<std::fs::DirEntry> {
    std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
                .collect()
        })
        .unwrap_or_default()
}

/// One candidate project as it adds up.
struct Tally {
    checkout: Checkout,
    agents: BTreeMap<Agent, AgentCount>,
    sessions: u32,
    recent: u32,
    last: i64,
    worktrees: HashSet<PathBuf>,
    found: Vec<Found>,
}

fn entry<'a>(tallies: &'a mut HashMap<String, Tally>, c: &Checkout) -> &'a mut Tally {
    tallies.entry(c.key.clone()).or_insert_with(|| Tally {
        checkout: c.clone(),
        agents: BTreeMap::new(),
        sessions: 0,
        recent: 0,
        last: 0,
        worktrees: HashSet::new(),
        found: Vec::new(),
    })
}

impl Tally {
    fn add(&mut self, f: Found, recent: bool, via: Option<&PathBuf>) {
        let a = self.agents.entry(f.agent).or_insert_with(|| AgentCount {
            agent: f.agent.id().into(),
            ..Default::default()
        });
        a.sessions += 1;
        self.sessions += 1;
        if recent {
            a.recent += 1;
            self.recent += 1;
        }
        self.last = self.last.max(f.last);
        self.worktrees.extend(via.cloned());
        self.found.push(f);
    }
}

/// Scans every agent's session files, folds in what the ACP agents in
/// `cfg.acp` listed, and lists the projects they ran in.
pub(crate) fn run(cfg: &ScanConfig) -> Survey {
    let mut scan = Scan::files(cfg);
    for listing in &cfg.acp {
        scan.fold(cfg, listing);
    }
    scan.survey(cfg)
}

/// A scan as it goes: every agent's
/// session files first, then each ACP agent's list as it returns. A folder
/// is resolved once, when the first session in it turns up.
pub(crate) struct Scan {
    started: Instant,
    found: Vec<Found>,
    rows: BTreeMap<Agent, AgentScan>,
    places: HashMap<PathBuf, Place>,
    /// A budget ran out or a transcript was too long.
    truncated: bool,
    unlisted: Vec<Unlisted>,
}

impl Scan {
    /// Reads every agent's session files and resolves their folders and
    /// the projects'.
    pub(crate) fn files(cfg: &ScanConfig) -> Scan {
        let started = Instant::now();
        let cache_path = cfg.data_dir.join("scan-cache.json");
        let old = Cache::load(&cache_path);
        let mut new = Cache {
            version: CACHE_VERSION,
            ..Default::default()
        };
        let mut budget = Budget::default();
        let mut truncated = false;
        let mut rows: BTreeMap<Agent, AgentScan> = BTreeMap::new();
        let mut found = Vec::new();
        let gemini_folders = gemini::folders(&cfg.gemini_home);
        let mut consume = |agent: Agent, paths: Vec<PathBuf>, read: Reader| {
            let row = rows.entry(agent).or_insert_with(|| AgentScan {
                agent: agent.id().into(),
                ..Default::default()
            });
            let mut files: Vec<Transcript> = paths.into_iter().filter_map(transcript).collect();
            row.sessions = files.len() as u32;
            files.sort_by_key(|t| std::cmp::Reverse(t.last));
            if files.len() > MAX_FILES {
                truncated = true;
                row.skipped += (files.len() - MAX_FILES) as u32;
                files.truncate(MAX_FILES);
            }
            for t in files {
                let key = t.path.to_string_lossy().into_owned();
                let read = match old.files.get(&key) {
                    Some(c) if c.stamp == t.stamp => c.read.clone(),
                    _ if budget.spent >= MAX_BYTES => {
                        truncated = true;
                        row.skipped += 1;
                        continue;
                    }
                    _ => read(&t.path, &mut budget),
                };
                match &read {
                    Read::Session { id, cwd, .. } => found.push(Found {
                        agent,
                        native_id: id.clone(),
                        folder: match agent {
                            Agent::Gemini => gemini::folder(&t.path, &gemini_folders),
                            _ => cwd.as_deref().map(PathBuf::from),
                        },
                        last: t.last,
                        source: Source::File(t.path.clone()),
                    }),
                    Read::Own => row.own += 1,
                    Read::Skip(why) => {
                        row.skipped += 1;
                        truncated |= *why == Skip::TooLong;
                    }
                }
                new.files.insert(
                    key,
                    Cached {
                        stamp: t.stamp,
                        read,
                    },
                );
            }
        };
        for (agent, files_of, read) in FILE_AGENTS {
            consume(agent, files_of(cfg), read);
        }
        // Every family home's sessions are Cursor's (Grok Build runs
        // cursor-agent), so they make one row. No sessions, no row, so a
        // Cursor that could not list still looks the way it did before
        // these files were read.
        let paths: Vec<PathBuf> = cfg
            .family
            .iter()
            .flat_map(|home| family::files(&home.root, home.id))
            .collect();
        if !paths.is_empty() {
            consume(Agent::Acp(crate::agents::FAMILY_AGENT), paths, family::read);
        }
        new.codex_roots = codex::place_chats(&mut found, cfg, old.codex_roots.as_ref());
        if new != old {
            new.save(&cache_path);
        }
        let projects = cfg.workspaces.iter().flat_map(|(_, dirs)| dirs.iter());
        let places = resolve::places(
            folders(&found).chain(projects.cloned()),
            &cfg.rules,
            cfg.probe_limit,
        );
        Scan {
            started,
            found,
            rows,
            places,
            truncated,
            unlisted: Vec::new(),
        }
    }

    /// Folds in what one ACP agent listed. Only the folders no session
    /// named before are resolved.
    pub(crate) fn fold(&mut self, cfg: &ScanConfig, listing: &acp::Listing) {
        let agent = Agent::Acp(listing.agent);
        let sessions = match &listing.sessions {
            Ok(sessions) => sessions,
            Err(why) => {
                self.unlisted.push(Unlisted {
                    agent: agent.id().into(),
                    why: *why,
                });
                return;
            }
        };
        // Sessions already read from this agent's files stay. A list that
        // names them again must not replace the row or count them twice.
        let known: HashSet<&str> = self
            .found
            .iter()
            .filter(|f| f.agent == agent)
            .map(|f| f.native_id.as_str())
            .collect();
        let added: Vec<&acp::Listed> = sessions
            .iter()
            .filter(|s| !known.contains(s.id.as_str()))
            .collect();
        if known.is_empty() {
            self.rows.insert(
                agent,
                AgentScan {
                    agent: agent.id().into(),
                    sessions: sessions.len() as u32,
                    ..Default::default()
                },
            );
        } else if let Some(row) = self.rows.get_mut(&agent) {
            row.sessions += added.len() as u32;
        }
        let at = self.found.len();
        self.found.extend(added.iter().map(|s| Found {
            agent,
            native_id: s.id.clone(),
            folder: s.cwd.as_deref().map(PathBuf::from),
            last: s.updated_at.unwrap_or(0),
            source: Source::Acp {
                title: s.title.clone(),
            },
        }));
        let new: Vec<PathBuf> = folders(&self.found[at..])
            .filter(|p| !self.places.contains_key(p))
            .collect();
        if !new.is_empty() {
            let places = resolve::places(new, &cfg.rules, cfg.probe_limit);
            self.places.extend(places);
        }
    }

    /// The candidates as they stand, and each one's sessions.
    pub(crate) fn survey(&self, cfg: &ScanConfig) -> Survey {
        let mut truncated = self.truncated;
        let mut rows = self.rows.clone();
        let since = cfg.now - RECENT_MS;
        let mut tallies: HashMap<String, Tally> = HashMap::new();
        let mut gone = Vec::new();
        for f in &self.found {
            let row = rows.get_mut(&f.agent).expect("every agent has a row");
            if cfg.own.contains(&f.native_id) {
                row.own += 1;
                continue;
            }
            let Some(place) = f.folder.as_ref().and_then(|p| self.places.get(p)) else {
                row.skipped += 1;
                continue;
            };
            let recent = f.last >= since;
            match place {
                Place::Excluded => row.excluded += 1,
                Place::Slow => {
                    row.skipped += 1;
                    truncated = true;
                }
                Place::Gone { above } => {
                    row.gone += 1;
                    if let Some(c) = above {
                        gone.push((f, c, recent));
                    }
                }
                Place::Project { checkout, via } => {
                    row.in_project += 1;
                    row.recent += u32::from(recent);
                    row.via_worktree += u32::from(via.is_some());
                    entry(&mut tallies, checkout).add(f.clone(), recent, via.as_ref());
                }
            }
        }
        // A folder since deleted joins the project above it: a checkout, or
        // a plain folder that is a project of its own.
        for (f, c, recent) in gone {
            if c.git || tallies.contains_key(&c.key) {
                entry(&mut tallies, c).add(f.clone(), recent, None);
            }
        }

        let mut covered: HashMap<&str, Vec<u32>> = HashMap::new();
        let mut workspaces: Vec<&(u32, Vec<PathBuf>)> = cfg.workspaces.iter().collect();
        workspaces.sort_by_key(|(n, _)| *n);
        for (n, dirs) in workspaces {
            for d in dirs {
                if let Some(Place::Project { checkout, .. }) = self.places.get(d) {
                    let projects = covered.entry(checkout.key.as_str()).or_default();
                    if projects.last() != Some(n) {
                        projects.push(*n);
                    }
                }
            }
        }

        let mut sessions = HashMap::new();
        let mut candidates: Vec<Candidate> = tallies
            .into_values()
            .map(|t| {
                sessions.insert(t.checkout.key.clone(), t.found);
                let workspaces = covered
                    .get(t.checkout.key.as_str())
                    .cloned()
                    .unwrap_or_default();
                let workspace = workspaces.first().copied();
                let mut agents: Vec<AgentCount> = t.agents.into_values().collect();
                agents.sort_by_key(|a| std::cmp::Reverse(a.sessions));
                Candidate {
                    name: t
                        .checkout
                        .root
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_default(),
                    path: t.checkout.root.to_string_lossy().into_owned(),
                    key: t.checkout.key,
                    repo: t.checkout.repo,
                    agents,
                    sessions: t.sessions,
                    recent: t.recent,
                    last_active: t.last,
                    worktrees: t.worktrees.len() as u32,
                    ticked: workspace.is_none() && t.recent > 0,
                    workspace,
                    workspaces,
                }
            })
            .collect();
        candidates.sort_by(|a, b| {
            b.last_active
                .cmp(&a.last_active)
                .then_with(|| a.path.cmp(&b.path))
        });

        Survey {
            view: ScanView {
                candidates,
                agents: rows.into_values().collect(),
                took_ms: self.started.elapsed().as_millis() as u64,
                truncated,
                unlisted: self.unlisted.clone(),
                ..Default::default()
            },
            sessions,
        }
    }
}

/// What a scan shows now, with its id and the agents still listing.
fn view_of(scan: &Scan, cfg: &ScanConfig, id: &str, asking: &[&str]) -> ScanView {
    let mut view = scan.survey(cfg).view;
    view.id = id.into();
    view.asking = asking.iter().map(|a| (*a).into()).collect();
    view
}

/// The absolute folders `found` names.
fn folders(found: &[Found]) -> impl Iterator<Item = PathBuf> + '_ {
    found
        .iter()
        .filter_map(|f| f.folder.clone())
        .filter(|p| p.is_absolute())
}

/// One agent's answer in a round: `None` from one whose `initialize`
/// offers no list.
type Answer = (&'static str, Option<Arc<acp::Listing>>);

/// One round of asking every listing ACP agent for its sessions (5.5). A
/// scan that starts while a round is still asking joins it, so a reopened
/// sheet doesn't start every agent again, and the import takes the
/// answers of a round that began within [`ROUND_FRESH`].
#[derive(Clone)]
pub(super) struct Round {
    began: Instant,
    asked: Arc<[&'static str]>,
    /// The answers so far, in the order they came. Closed once every
    /// agent has answered.
    answers: watch::Receiver<Vec<Answer>>,
}

impl Core {
    /// `GET /v1/import/candidates`: the projects other agents' sessions ran
    /// in. With `stream`, it answers with the files' candidates at once and
    /// each ACP agent's list follows as a `scan` event (5.5); without, it
    /// answers once every agent has listed.
    pub async fn import_candidates(self: &Arc<Self>, stream: bool) -> Result<ScanView> {
        let catalog = Arc::clone(&self.agents);
        self.scan(self.scan_config(), catalog, stream).await
    }

    /// Scans with `cfg`: the files on a blocking thread, then every ACP
    /// agent `catalog` lists, folded in as each answers. The agents are
    /// asked at once, or not again when another scan's round still asks
    /// them. Each scan is audited once, as `import_scan` with its counts
    /// and time, never a folder.
    pub(super) async fn scan(
        self: &Arc<Self>,
        cfg: ScanConfig,
        catalog: Arc<Catalog>,
        stream: bool,
    ) -> Result<ScanView> {
        let cfg = Arc::new(cfg);
        let files = {
            let cfg = Arc::clone(&cfg);
            tokio::task::spawn_blocking(move || Scan::files(&cfg))
                .await
                .map_err(anyhow::Error::from)?
        };
        let round = self.round(catalog, Duration::ZERO);
        if !stream {
            return self
                .finish_scan(files, cfg, round, String::new(), |_| {})
                .await;
        }
        let id = crate::util::new_id("scan");
        let first = view_of(&files, &cfg, &id, &round.asked);
        let core = Arc::clone(self);
        tokio::spawn(async move {
            let emit = |scan: &ScanView| core.emit(StreamEvent::Scan { scan: scan.clone() });
            if let Err(e) = core.finish_scan(files, cfg, round, id, emit).await {
                tracing::warn!("a scan failed after its files: {e:#}");
            }
        });
        Ok(first)
    }

    /// The round still asking or begun within `fresh`, or a new one that
    /// asks each of `catalog`'s listers at once.
    fn round(self: &Arc<Self>, catalog: Arc<Catalog>, fresh: Duration) -> Round {
        let mut slot = self.scan_round.lock().unwrap_or_else(|e| e.into_inner());
        let reusable = |r: &&Round| !r.answers.is_closed() || r.began.elapsed() < fresh;
        if let Some(round) = slot.as_ref().filter(reusable) {
            return round.clone();
        }
        let began = Instant::now();
        let listers = catalog.listers();
        let asked = listers.iter().map(|(a, _)| a.id).collect();
        let (tx, answers) = watch::channel(Vec::new());
        let core = Arc::clone(self);
        tokio::spawn(async move {
            let mut lists: futures_util::stream::FuturesUnordered<_> = listers
                .into_iter()
                .map(|(agent, stamp)| {
                    let (core, catalog) = (&core, &catalog);
                    async move {
                        let listing = core
                            .list_one(catalog, agent.id, stamp, acp::LIST_DEADLINE)
                            .await;
                        (agent.id, listing.map(Arc::new))
                    }
                })
                .collect();
            while let Some(answer) = lists.next().await {
                tx.send_modify(|answers| answers.push(answer));
            }
        });
        let round = Round {
            began,
            asked,
            answers,
        };
        *slot = Some(round.clone());
        round
    }

    /// Folds each of `round`'s answers into `scan` as it comes and hands
    /// `each` the view after it. Returns the last view.
    async fn finish_scan(
        &self,
        mut scan: Scan,
        cfg: Arc<ScanConfig>,
        round: Round,
        id: String,
        mut each: impl FnMut(&ScanView),
    ) -> Result<ScanView> {
        let Round {
            asked, mut answers, ..
        } = round;
        let mut asking = asked.to_vec();
        let mut last = None;
        loop {
            let folded = asked.len() - asking.len();
            let fresh = answers.borrow_and_update()[folded..].to_vec();
            for (agent, listing) in fresh {
                asking.retain(|a| *a != agent);
                if let Some(listing) = listing {
                    // Resolves folders: off the async threads.
                    let cfg = Arc::clone(&cfg);
                    scan = tokio::task::spawn_blocking(move || {
                        scan.fold(&cfg, &listing);
                        scan
                    })
                    .await
                    .map_err(anyhow::Error::from)?;
                }
                let view = view_of(&scan, &cfg, &id, &asking);
                each(&view);
                last = Some(view);
            }
            if asking.is_empty() || answers.changed().await.is_err() {
                break;
            }
        }
        let view = last.unwrap_or_else(|| view_of(&scan, &cfg, &id, &asking));
        let agents: Vec<String> = view
            .agents
            .iter()
            .map(|a| format!("{} {}/{}", a.agent, a.in_project, a.sessions))
            .collect();
        let unlisted: Vec<&str> = view.unlisted.iter().map(|u| u.agent.as_str()).collect();
        let detail = format!(
            "{} candidates; in projects/sessions {}; {} ms{}{}",
            view.candidates.len(),
            agents.join(", "),
            view.took_ms,
            if unlisted.is_empty() {
                String::new()
            } else {
                format!("; couldn't list {}", unlisted.join(", "))
            },
            if view.truncated { "; truncated" } else { "" }
        );
        Self::audit(&self.lock(), "import_scan", None, &detail);
        Ok(view)
    }

    /// What a scan reads, with what every ACP agent in `catalog` lists, for
    /// the import: the answers of the round still asking or begun within
    /// [`ROUND_FRESH`], so the agents the sheet's scan listed aren't
    /// started again. OpenCode deletes older logs whenever it starts.
    pub(super) async fn listed_config(self: &Arc<Self>, catalog: Arc<Catalog>) -> ScanConfig {
        let mut answers = self.round(catalog, ROUND_FRESH).answers;
        while answers.changed().await.is_ok() {}
        let acp = answers
            .borrow()
            .iter()
            .filter_map(|(_, listing)| listing.as_deref().cloned())
            .collect();
        ScanConfig {
            acp,
            ..self.scan_config()
        }
    }

    pub(super) fn scan_config(&self) -> ScanConfig {
        let home = crate::paths::home();
        let mut own = HashSet::new();
        let mut projects = Vec::new();
        {
            let inner = self.lock();
            // A session an import brought in keeps the owner's id, which
            // isn't ttyl's own: the next import refreshes it (5.3).
            for sql in [
                "SELECT s.native_id FROM sessions s LEFT JOIN imports i ON i.session_id = s.id
                 WHERE s.native_id IS NOT NULL AND i.session_id IS NULL",
                "SELECT native_id FROM native_ids",
            ] {
                if let Ok(mut stmt) = inner.db.prepare(sql) {
                    if let Ok(ids) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                        own.extend(ids.flatten());
                    }
                }
            }
            for n in workspaces::rows(&inner.db) {
                projects.push((n, workspaces::load(&inner.db, n).dirs));
            }
        }
        // Each mate's resume file (core/sessions.rs `resume_file`).
        for mate in entries(&self.cfg.data_dir.join("mates")) {
            for f in entries(&mate.path().join("sdk")) {
                let name = f.file_name().to_string_lossy().into_owned();
                let resume = name == "session"
                    || name == "codex-thread"
                    || (name.starts_with("acp-") && name.ends_with("-session"));
                let id = resume
                    .then(|| std::fs::read_to_string(f.path()).ok())
                    .flatten();
                own.extend(
                    id.map(|id| id.trim().to_owned())
                        .filter(|id| !id.is_empty()),
                );
            }
        }
        // The installed ttyl's folders are its own, as are this one's.
        let mut under = vec![
            PathBuf::from("/tmp"),
            PathBuf::from("/private/tmp"),
            std::env::temp_dir(),
            home.join("Downloads"),
            home.join("Documents/Codex"),
        ];
        for (configured, default) in [
            (&self.cfg.data_dir, crate::paths::data_dir()),
            (&self.cfg.memory_dir, crate::paths::memory_dir()),
            (&self.cfg.profiles_dir, crate::paths::profiles_dir()),
        ] {
            under.push(configured.clone());
            under.push(default);
        }
        let allow = std::env::var("TTYL_SCAN_ALLOW").ok();
        ScanConfig {
            rules: Rules::new(&home, under, allow.as_deref()),
            claude_home: crate::paths::claude_home(),
            codex_home: crate::paths::codex_home(),
            gemini_home: crate::paths::gemini_home(),
            family: crate::agents::family_homes(&home),
            data_dir: self.cfg.data_dir.clone(),
            own,
            workspaces: projects,
            acp: Vec::new(),
            now: crate::util::now_ms(),
            probe_limit: PROBE_LIMIT,
            home,
        }
    }
}
