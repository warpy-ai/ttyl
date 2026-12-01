//! `GET /v1/mates` with 200 open mates across four workspaces, 50 of them
//! global and invited into a fifth (docs/PROJECTS-PHASE-3.md, 3.3). Each
//! mate has one owner message waiting for it. The mates are written to the
//! database before ttyld opens it, as a restart finds them. Run it in
//! release:
//!
//! ```text
//! cargo test --release -p ttyld --test roster_perf -- --ignored --nocapture
//! ```
//!
//! It prints the median read. Trunk has no invite route, so the same file
//! copied into a checkout of trunk measures its 200 mates with no invites
//! (it prints `invited=0`). With `TTYL_PERF_BASELINE_US` set to the median
//! trunk printed, it fails when the median is more than 10% slower.

use std::sync::Arc;
use std::time::Instant;

use axum::body::Body;
use axum::http::Request;
use rusqlite::params;
use tower::ServiceExt;
use ttyld::core::{Config, Core};
use ttyld::engine::ManualEngine;

const MATES: usize = 200;
const INVITED: usize = 50;
const WARMUP: usize = 20;
const ROUNDS: usize = 200;

async fn call(app: &axum::Router, method: &str, uri: &str, body: &str) -> (u16, Vec<u8>) {
    let req = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_owned()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status().as_u16();
    let body = axum::body::to_bytes(res.into_body(), usize::MAX)
        .await
        .unwrap();
    (status, body.to_vec())
}

/// The mates, in workspaces 1 to 4, each with an owner message.
fn build(path: &std::path::Path) -> Vec<String> {
    let db = ttyld::db::open(path).unwrap();
    let start = 1_700_000_000_000_i64;
    let ids: Vec<String> = (0..MATES).map(|i| format!("c_perf{i:03}")).collect();
    for (i, id) in ids.iter().enumerate() {
        db.execute(
            "INSERT INTO mates (id, number, name, profile, slot, secret, created_at, workspace)
             VALUES (?1, ?2, ?3, 'default', ?4, 'x', ?5, ?6)",
            params![
                id,
                i + 1,
                format!("m{i:03}"),
                i % 9,
                start + i as i64,
                1 + (i % 4) as u32
            ],
        )
        .unwrap();
        db.execute(
            "INSERT INTO messages (id, seq, mate_id, role, kind, text, created_at)
             VALUES (?1, ?2, ?3, 'user', 'chat', ?4, ?5)",
            params![
                format!("m_perf{i:03}"),
                i + 1,
                id,
                format!("task {i}"),
                start + 1_000 + i as i64
            ],
        )
        .unwrap();
    }
    ids
}

#[tokio::test]
#[ignore = "a measurement: run it in release with --ignored"]
async fn listing_mates_with_invites() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ttyl.db");
    let ids = build(&path);
    let core: Arc<Core> = Core::new(
        Config {
            data_dir: dir.path().join("data"),
            profiles_dir: dir.path().join("profiles"),
            memory_dir: dir.path().join("memory"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        Arc::new(ManualEngine),
        ttyld::db::open(&path).unwrap(),
    )
    .unwrap();
    let app = ttyld::api::router(core.clone());
    for id in ids.iter().take(INVITED) {
        let uri = format!("/v1/mates/{id}");
        let (status, _) = call(&app, "PATCH", &uri, r#"{"global": true}"#).await;
        assert_eq!(status, 200);
        let invite = format!(r#"{{"mate_id": "{id}"}}"#);
        call(&app, "POST", "/v1/workspaces/5/roster", &invite).await;
    }

    let mut samples = Vec::with_capacity(ROUNDS);
    let mut last = Vec::new();
    for round in 0..WARMUP + ROUNDS {
        let t = Instant::now();
        let (status, body) = call(&app, "GET", "/v1/mates", "").await;
        let us = t.elapsed().as_secs_f64() * 1e6;
        assert_eq!(status, 200);
        if round >= WARMUP {
            samples.push(us);
        }
        last = body;
    }
    // What was measured: every mate, and how many invites it carried.
    let list: Vec<serde_json::Value> = serde_json::from_slice(&last).unwrap();
    let invited: usize = list
        .iter()
        .map(|m| m["invited"].as_array().map_or(0, Vec::len))
        .sum();
    assert_eq!(list.len(), MATES);
    samples.sort_by(f64::total_cmp);
    let at = |q: f64| samples[((samples.len() - 1) as f64 * q) as usize];
    let p50 = at(0.5);
    println!(
        "roster_perf mates={} invited={invited} bytes={} list_us p10={:.0} p50={:.0} p90={:.0} samples={}",
        list.len(),
        last.len(),
        at(0.1),
        p50,
        at(0.9),
        samples.len()
    );
    if let Some(base) = std::env::var("TTYL_PERF_BASELINE_US")
        .ok()
        .and_then(|v| v.parse::<f64>().ok())
    {
        assert!(
            p50 <= base * 1.10,
            "GET /v1/mates takes {p50:.0} µs at the median, over 10% above trunk's {base:.0} µs"
        );
    }
}
