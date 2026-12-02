//! The recall index's cost (docs/PROJECTS-PHASE-3.md, 3.5,
//! docs/PROJECTS-PHASE-4.md, 4.3, and docs/PROJECTS-PHASE-5.md, 5.0): 500
//! memory subject files, 1,000 sessions of five owner messages each, across
//! two workspaces of ten mates each, and 600 backlog sessions of 100
//! history messages each, half the owner's (the owner's 30 days held 553).
//! The words follow a Zipf curve over 3,000 made-up words, so a few are in
//! most rows and most are rare, as in prose. Run it in release:
//!
//! ```text
//! cargo test --release -p ttyld --test recall_perf -- --ignored --nocapture
//! ```
//!
//! `RECALL_PERF_SESSIONS=10000` runs it with that many sessions instead, and
//! `RECALL_PERF_BACKLOG=0` without the backlog.
//!
//! It times writing the sessions and putting the backlog, then the first
//! recall, which builds the index from nothing (cold), then 200 more, each
//! of which brings the index up to date and searches it, and a recall with
//! no words to search for, which only brings it up to date. It fails above
//! [`COLD_LIMIT`] cold at 1,000 sessions or 50 ms at p95. It prints the
//! index's size on disk.

use std::sync::Arc;
use std::time::{Duration, Instant};

use rusqlite::{params, Connection};
use tokio::sync::mpsc;
use ttyl_api::channel::{ChannelFrame, DaemonFrame, RecallScope};
use ttyld::core::backlog::{self, Entry, History, HistoryState, Said};
use ttyld::core::{Config, Core};
use ttyld::engine::ManualEngine;

const MATES: usize = 20;
const SUBJECTS_PER_PROJECT: usize = 100;
const SUBJECTS_PER_MATE: usize = 15;
const REQUESTS_PER_SESSION: usize = 5;
/// Each backlog session's history: owner messages and replies in turn.
const HISTORY: usize = 100;
const VOCABULARY: usize = 3_000;
const WARMUP: usize = 20;
const ROUNDS: usize = 200;
/// Trunk's cold build before 5.0 (4a61cbc) at 1,000 sessions and no backlog
/// on the owner's Mac, 61.7 ms (median of 10 release runs taken in turn with
/// 5.0's, 58.8 to 67.0), plus 50%, which 5.0 must keep with its 600 backlog
/// sessions too. The 114 ms limit before it was 4.3's 76.0 ms plus 50%.
/// Other session counts only print their cold build.
const COLD_LIMIT: Duration = Duration::from_millis(92);

/// A seeded xorshift, so every run indexes the same text.
struct Words {
    state: u64,
    /// Cumulative Zipf weights over the vocabulary.
    cdf: Vec<f64>,
}

impl Words {
    fn new() -> Self {
        let mut total = 0.0;
        let cdf = (0..VOCABULARY)
            .map(|r| {
                total += 1.0 / (r as f64 + 1.0);
                total
            })
            .collect();
        Words {
            state: 0x9e37_79b9_7f4a_7c15,
            cdf,
        }
    }

    fn next(&mut self) -> u64 {
        self.state ^= self.state << 13;
        self.state ^= self.state >> 7;
        self.state ^= self.state << 17;
        self.state
    }

    /// One made-up word, like `kelomi`, from its Zipf rank.
    fn word(&mut self) -> String {
        let x = (self.next() % 1_000_000) as f64 / 1_000_000.0 * self.cdf[VOCABULARY - 1];
        let rank = self.cdf.partition_point(|&c| c < x);
        const SYLLABLES: [&str; 16] = [
            "ka", "lo", "mi", "ne", "ru", "ta", "vo", "si", "pe", "da", "go", "bu", "fe", "zo",
            "hi", "wa",
        ];
        let mut n = rank + 17;
        let mut w = String::new();
        while n > 0 {
            w.push_str(SYLLABLES[n % 16]);
            n /= 16;
        }
        w
    }

    fn text(&mut self, words: usize) -> String {
        (0..words)
            .map(|_| self.word())
            .collect::<Vec<_>>()
            .join(" ")
    }
}

/// How many sessions the run indexes: `RECALL_PERF_SESSIONS`, else 1,000.
fn sessions() -> usize {
    std::env::var("RECALL_PERF_SESSIONS")
        .ok()
        .and_then(|n| n.parse().ok())
        .unwrap_or(1_000)
}

/// How many backlog sessions the run puts: `RECALL_PERF_BACKLOG`, else 600.
fn backlog() -> usize {
    std::env::var("RECALL_PERF_BACKLOG")
        .ok()
        .and_then(|n| n.parse().ok())
        .unwrap_or(600)
}

fn mate(i: usize) -> String {
    format!("c_perf{i:02}")
}

/// Mates 0 to 9 work in workspace 1, 10 to 19 in workspace 2; each has a
/// twentieth of the sessions, of five owner messages of 40 words, most with
/// an outcome.
fn build(path: &std::path::Path, words: &mut Words, sessions: usize) {
    let mut db = ttyld::db::open(path).unwrap();
    let tx = db.transaction().unwrap();
    let start = 1_700_000_000_000_i64;
    for i in 0..MATES {
        let workspace = 1 + (i / 10) as u32;
        tx.execute(
            "INSERT INTO mates (id, number, name, profile, slot, secret, created_at, workspace,
                                session_id)
             VALUES (?1, ?2, ?3, 'default', ?4, 'x', ?5, ?6, ?7)",
            params![
                mate(i),
                i + 1,
                format!("m{i:02}"),
                i % 9,
                start,
                workspace,
                format!("se_now{i:02}")
            ],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO sessions (id, workspace, mate_id, title, state, agent, created_at,
                                   updated_at)
             VALUES (?1, ?2, ?3, 'New session', 'active', 'claude', ?4, ?4)",
            params![format!("se_now{i:02}"), workspace, mate(i), start],
        )
        .unwrap();
    }
    for n in 0..sessions {
        let i = n % MATES;
        let workspace = 1 + (i / 10) as u32;
        let at = start + 1_000 * n as i64;
        let id = format!("se_perf{n:04}");
        let outcome = (n % 4 != 0).then(|| words.text(12));
        tx.execute(
            "INSERT INTO sessions (id, workspace, mate_id, title, state, agent, created_at,
                                   updated_at, outcome, wrapped_at)
             VALUES (?1, ?2, ?3, ?4, 'waiting', 'claude', ?5, ?5, ?6, 1)",
            params![id, workspace, mate(i), words.text(8), at, outcome],
        )
        .unwrap();
        for k in 0..REQUESTS_PER_SESSION {
            let seq = n * REQUESTS_PER_SESSION + k;
            tx.execute(
                "INSERT INTO messages (id, seq, mate_id, role, kind, text, created_at, session_id)
                 VALUES (?1, ?2, ?3, 'user', 'chat', ?4, ?5, ?6)",
                params![
                    format!("m_perf{seq:05}"),
                    seq + 1,
                    mate(i),
                    words.text(40),
                    at + k as i64,
                    id
                ],
            )
            .unwrap();
        }
    }
    tx.commit().unwrap();
}

/// `count` imported Codex conversations, half in each workspace, put in
/// their backlog as an import does: [`HISTORY`] messages of 40 words each,
/// the owner's and the agent's in turn.
fn put_backlog(path: &std::path::Path, words: &mut Words, count: usize) {
    let db = ttyld::db::open(path).unwrap();
    let start = 1_700_000_000_000_i64;
    for n in 0..count {
        let last = start + 1_000 * n as i64 + HISTORY as i64;
        let entry = Entry {
            workspace: 1 + (n % 2) as u32,
            agent: "codex".into(),
            native_id: format!("th_perf{n:04}"),
            carries: Vec::new(),
            folder: format!("/src/p{}", n % 2),
            gone: false,
            title: words.text(8),
            source: format!("/home/me/.codex/sessions/rollout-{n:04}.jsonl"),
            stamp: format!("{n}:1:2:3"),
            last_active: last,
        };
        let messages = (0..HISTORY)
            .map(|k| Said {
                owner: k % 2 == 0,
                text: words.text(40),
                at: last - (HISTORY - k) as i64,
            })
            .collect();
        let history = History {
            messages,
            state: HistoryState::Full,
        };
        assert_eq!(
            backlog::put(&db, &entry, &history).unwrap(),
            backlog::Put::New
        );
    }
}

/// 100 subjects in each project's memory, 15 in each mate's: a first line
/// of 12 words, then 80.
fn subjects(root: &std::path::Path, words: &mut Words) -> usize {
    let mut folders: Vec<String> = (1..=2).map(|n| format!("projects/{n}")).collect();
    folders.extend((0..MATES).map(|i| format!("mates/{}", mate(i))));
    let mut files = 0;
    for folder in folders {
        let dir = root.join(folder).join("memory");
        std::fs::create_dir_all(&dir).unwrap();
        let count = if dir.starts_with(root.join("projects")) {
            SUBJECTS_PER_PROJECT
        } else {
            SUBJECTS_PER_MATE
        };
        for s in 0..count {
            let text = format!("{}\n\n{}\n", words.text(12), words.text(80));
            std::fs::write(dir.join(format!("subject-{s:03}.md")), text).unwrap();
            files += 1;
        }
    }
    files
}

fn recall(core: &Arc<Core>, conn: u64, query: &str) -> (Duration, String) {
    let t = Instant::now();
    let answer = core.channel_frame(
        &mate(0),
        conn,
        ChannelFrame::Recall {
            req: 1,
            query: query.into(),
            scope: RecallScope::Team,
        },
    );
    let took = t.elapsed();
    match answer {
        Some(DaemonFrame::Answer { text, .. }) => (took, text),
        other => panic!("no answer: {other:?}"),
    }
}

fn ms(d: Duration) -> f64 {
    d.as_secs_f64() * 1e3
}

fn percentile(sorted: &[f64], p: f64) -> f64 {
    sorted[((sorted.len() as f64 * p).ceil() as usize).saturating_sub(1)]
}

#[tokio::test]
#[ignore = "a measurement: run it in release with --ignored"]
async fn recall_over_500_subjects_and_the_sessions() {
    let sessions = sessions();
    let imported = backlog();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ttyl.db");
    let memory = dir.path().join("memory");
    let mut words = Words::new();
    let t = Instant::now();
    build(&path, &mut words, sessions);
    let written = t.elapsed();
    let t = Instant::now();
    put_backlog(&path, &mut words, imported);
    let put = t.elapsed();
    let files = subjects(&memory, &mut words);
    let core: Arc<Core> = Core::new(
        Config {
            data_dir: dir.path().join("data"),
            profiles_dir: dir.path().join("profiles"),
            memory_dir: memory,
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        Arc::new(ManualEngine),
        ttyld::db::open(&path).unwrap(),
    )
    .unwrap();
    let (tx, _rx) = mpsc::unbounded_channel();
    let conn = core.channel_hello(&mate(0), "x", tx).expect("auth");
    let queries: Vec<String> = (0..WARMUP + ROUNDS)
        .map(|n| words.text(6 + n % 9))
        .collect();

    let (cold, first) = recall(&core, conn, &queries[0]);
    let other = Connection::open(&path).unwrap();
    let rows: i64 = other
        .query_row("SELECT COUNT(*) FROM recall_docs", [], |r| r.get(0))
        .unwrap();
    assert_eq!(
        rows as usize,
        files + sessions + imported,
        "every subject and session"
    );

    let mut samples = Vec::with_capacity(ROUNDS);
    let mut hits = 0;
    for (round, q) in queries.iter().enumerate().skip(1) {
        let (took, text) = recall(&core, conn, q);
        if round >= WARMUP {
            samples.push(ms(took));
            hits += text.lines().filter(|l| l.starts_with("- ")).count();
        }
    }
    samples.sort_by(f64::total_cmp);
    let mut syncs: Vec<f64> = (0..50).map(|_| ms(recall(&core, conn, "the").0)).collect();
    syncs.sort_by(f64::total_cmp);

    other
        .execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
        .unwrap();
    let bytes: i64 = other
        .query_row(
            "SELECT SUM(pgsize) FROM dbstat
             WHERE name LIKE 'recall%' OR name LIKE 'sqlite_autoindex_recall%'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let text: i64 = other
        .query_row(
            "SELECT SUM(length(title) + length(body)) FROM recall_docs",
            [],
            |r| r.get(0),
        )
        .unwrap();
    println!(
        "{files} subjects + {sessions} sessions + {imported} backlog sessions of {HISTORY} \
         messages, written in {:.0} ms and put in {:.0} ms: cold {:.1} ms \
         (first answer {} bytes); \
         recall over {ROUNDS} queries of 6 to 14 words: p50 {:.2} ms, p95 {:.2} ms, max {:.2} ms, \
         {:.1} hits each; bringing the index up to date alone: p50 {:.2} ms; \
         index {:.1} MB on disk, {:.1} MB of it the text",
        ms(written),
        ms(put),
        ms(cold),
        first.len(),
        percentile(&samples, 0.5),
        percentile(&samples, 0.95),
        samples[samples.len() - 1],
        hits as f64 / ROUNDS as f64,
        percentile(&syncs, 0.5),
        bytes as f64 / 1e6,
        text as f64 / 1e6,
    );
    assert!(sessions != 1_000 || cold < COLD_LIMIT, "cold {cold:?}");
    assert!(
        percentile(&samples, 0.95) < 50.0,
        "p95 {:.2} ms",
        percentile(&samples, 0.95)
    );
}
