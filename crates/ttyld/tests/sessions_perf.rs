//! The sessions migration's cost (docs/PROJECTS.md, phase 2.1), on a
//! database made with the schema from before it: 50,000 messages across
//! 40 mates, 9 open and 31 closed, and 20 handoff runs. It times opening
//! that database, which runs the migration, then reading a box's messages
//! the way `GET /v1/mates/:id/messages` does. Run it in release:
//!
//! ```text
//! cargo test --release -p ttyld --test sessions_perf -- --ignored --nocapture
//! ```
//!
//! It fails when the migration takes over 2 seconds. With
//! `TTYL_PERF_BASELINE_US` set to the median trunk printed, it also fails
//! when the median read is more than 10% slower than that. Copy this file
//! and `fixtures/` into a checkout of trunk to get that number.

use std::sync::Arc;
use std::time::{Duration, Instant};

use rusqlite::{params, Connection};
use ttyld::core::{Config, Core};
use ttyld::engine::ManualEngine;

const MATES: usize = 40;
const OPEN: usize = 9;
const MESSAGES: usize = 50_000;
const RUNS: usize = 20;
const ROUNDS: usize = 20;
const PAGE: u32 = 100;

fn build(path: &std::path::Path) {
    let mut db = Connection::open(path).unwrap();
    db.execute_batch(include_str!("fixtures/pre_sessions.sql"))
        .unwrap();
    let tx = db.transaction().unwrap();
    let start = 1_700_000_000_000_i64;
    for i in 0..MATES {
        let closed = (i >= OPEN).then_some(start + 10_000_000);
        let model = if i % 4 == 0 { Some("codex") } else { None };
        tx.execute(
            "INSERT INTO mates (id, number, profile, slot, secret, created_at, closed_at, model)
             VALUES (?1, ?2, 'default', ?3, 'x', ?4, ?5, ?6)",
            params![
                format!("c_perf{i:02}"),
                i + 1,
                i % 9,
                start + i as i64,
                closed,
                model
            ],
        )
        .unwrap();
    }
    let filler =
        "a reply of ordinary length, the kind a mate writes about the work it did ".repeat(4);
    let mut insert = tx
        .prepare(
            "INSERT INTO messages (id, seq, mate_id, role, kind, text, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        )
        .unwrap();
    for n in 0..MESSAGES {
        // Round robin, so a mate's messages are spread through the table
        // the way a day with several mates spreads them.
        let mate = n % MATES;
        let turn = n / MATES;
        let (role, kind) = match turn % 10 {
            9 => ("user", "system"),
            t if t % 2 == 0 => ("user", "chat"),
            _ => ("mate", "chat"),
        };
        insert
            .execute(params![
                format!("m_perf{n:06}"),
                n as i64 + 1,
                format!("c_perf{mate:02}"),
                role,
                kind,
                format!("message {turn}: {filler}"),
                start + 1_000 + n as i64,
            ])
            .unwrap();
    }
    drop(insert);
    for r in 0..RUNS {
        for hop in 0..2 {
            tx.execute(
                "INSERT INTO handoffs (id, run, from_id, from_label, to_id, to_label, task,
                                       msg_id, created_at)
                 VALUES (?1, ?2, ?3, 'from', ?4, 'to', ?5, 'm_x', ?6)",
                params![
                    format!("h_perf{r:02}{hop}"),
                    format!("r_perf{r:02}"),
                    format!("c_perf{:02}", (r + hop) % MATES),
                    format!("c_perf{:02}", (r + hop + 1) % MATES),
                    format!("Step {hop} of run {r}"),
                    start + 100_000 + (r * 10 + hop) as i64,
                ],
            )
            .unwrap();
        }
    }
    tx.commit().unwrap();
}

fn count(db: &Connection, sql: &str) -> i64 {
    db.query_row(sql, [], |r| r.get(0)).unwrap()
}

fn has_sessions(db: &Connection) -> bool {
    count(
        db,
        "SELECT COUNT(*) FROM pragma_table_info('messages') WHERE name = 'session_id'",
    ) == 1
}

fn micros(d: Duration) -> f64 {
    d.as_secs_f64() * 1e6
}

#[tokio::test]
#[ignore = "a measurement: run it in release with --ignored"]
async fn migration_and_message_reads() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("mate.db");
    build(&path);

    let t = Instant::now();
    let db = ttyld::db::open(&path).unwrap();
    let migration = t.elapsed();

    // The work happened: every message has its mate's session, and every
    // run a row (on trunk there is nothing to check).
    if has_sessions(&db) {
        assert_eq!(
            count(
                &db,
                "SELECT COUNT(*) FROM messages WHERE session_id IS NULL"
            ),
            0
        );
        assert_eq!(count(&db, "SELECT COUNT(*) FROM sessions"), MATES as i64);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM runs"), RUNS as i64);
    }

    let core: Arc<Core> = Core::new(
        Config {
            data_dir: dir.path().join("data"),
            profiles_dir: dir.path().join("profiles"),
            memory_dir: dir.path().join("memory"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        Arc::new(ManualEngine),
        db,
    )
    .unwrap();
    let ids: Vec<String> = (0..MATES).map(|i| format!("c_perf{i:02}")).collect();
    for id in &ids {
        core.messages(id, None, PAGE).unwrap();
    }
    // More rounds (`TTYL_PERF_ROUNDS`) give a profiler time to sample.
    let rounds = std::env::var("TTYL_PERF_ROUNDS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(ROUNDS);
    let mut samples = Vec::with_capacity(rounds * MATES);
    for _ in 0..rounds {
        for id in &ids {
            let t = Instant::now();
            let page = core.messages(id, None, PAGE).unwrap();
            samples.push(micros(t.elapsed()));
            assert_eq!(page.len(), PAGE as usize);
        }
    }
    samples.sort_by(f64::total_cmp);
    let at = |q: f64| samples[((samples.len() - 1) as f64 * q) as usize];
    let p50 = at(0.5);
    println!(
        "sessions_perf migration_ms={:.1} messages_us p10={:.0} p50={:.0} p90={:.0} samples={}",
        migration.as_secs_f64() * 1e3,
        at(0.1),
        p50,
        at(0.9),
        samples.len()
    );
    assert!(
        migration < Duration::from_secs(2),
        "the migration took {migration:?}"
    );
    if let Some(base) = std::env::var("TTYL_PERF_BASELINE_US")
        .ok()
        .and_then(|v| v.parse::<f64>().ok())
    {
        assert!(
            p50 <= base * 1.10,
            "reading messages takes {p50:.0} µs at the median, over 10% above trunk's {base:.0} µs"
        );
    }
}
