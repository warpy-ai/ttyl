//! Memory caps per mate and per workspace (#825). Each mate's process tree
//! (worker, agent, what they started) is sampled every [`SAMPLE_MS`] and
//! shown on the mate. Three scopes of caps, in MB, each with a soft and a
//! hard value:
//!
//! - `profile`: the default for each mate of that profile;
//! - `mate`: an override for one mate (wins over its profile's);
//! - `workspace`: the total of the workspace's mates.
//!
//! Past a soft cap the idlest mates in scope are put to sleep, one a tick,
//! so the next sample reads what they gave back. Past a hard cap no new
//! helper starts, and the refusal says why. Caps are off until set. The
//! machine's own pressure is `core/cap.rs` and `host::react`, which already
//! stop new sessions and sleep idle mates; this is the per-mate side.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};
use ttyl_api::api::{MemCap, MemCaps, MemState, MemUse};

use super::{second, Core, CoreError, Inner, Live, Result};
use crate::procstats;

/// How often footprints are read: one `ps` for every mate.
pub(super) const SAMPLE_MS: i64 = 30_000;
const SCOPES: [&str; 3] = ["profile", "workspace", "mate"];

fn row(db: &Connection, scope: &str, key: &str) -> (Option<u64>, Option<u64>) {
    db.query_row(
        "SELECT soft_mb, hard_mb FROM mem_caps WHERE scope = ?1 AND key = ?2",
        params![scope, key],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
    .ok()
    .flatten()
    .unwrap_or((None, None))
}

/// The caps for a mate: its own row, else its profile's, a value at a time. A
/// second worker is under its mate's.
fn mate_caps(db: &Connection, l: &Live) -> (Option<u64>, Option<u64>) {
    let own = row(db, "mate", l.rec.mate_id());
    let profile = row(db, "profile", &l.rec.profile);
    let (soft, hard) = (own.0.or(profile.0), own.1.or(profile.1));
    // Values mixed from two rows can cross: the soft one never passes the hard.
    (soft.zip(hard).map_or(soft, |(s, h)| Some(s.min(h))), hard)
}

fn state_of(bytes: u64, (soft, hard): (Option<u64>, Option<u64>)) -> MemState {
    let mb = bytes >> 20;
    if hard.is_some_and(|h| mb >= h) {
        MemState::Hard
    } else if soft.is_some_and(|s| mb >= s) {
        MemState::Soft
    } else {
        MemState::Ok
    }
}

/// The mate's footprint, with its second workers'. One of those alone weighs
/// its own.
fn footprint(inner: &Inner, l: &Live) -> Option<u64> {
    let own = *inner.footprints.get(&l.rec.id)?;
    let beside = second::open(inner, &l.rec.id);
    let more = beside
        .iter()
        .filter_map(|b| inner.footprints.get(&b.rec.id));
    Some(own + more.sum::<u64>())
}

/// What the live mates of workspace `n` weigh together.
fn workspace_total(inner: &Inner, n: u32) -> u64 {
    inner
        .live
        .values()
        .filter(|l| !l.closing && l.rec.workspace == n)
        .filter_map(|l| inner.footprints.get(&l.rec.id))
        .sum()
}

fn workspace_state(inner: &Inner, n: u32) -> MemState {
    state_of(
        workspace_total(inner, n),
        row(&inner.db, "workspace", &n.to_string()),
    )
}

impl Core {
    /// The mate's footprint against its caps and its workspace's.
    pub(super) fn mem_use_of(inner: &Inner, l: &Live) -> Option<MemUse> {
        let bytes = footprint(inner, l)?;
        let caps = mate_caps(&inner.db, l);
        Some(MemUse {
            footprint_bytes: bytes,
            soft_mb: caps.0,
            hard_mb: caps.1,
            state: state_of(bytes, caps),
            workspace_state: workspace_state(inner, l.rec.workspace),
        })
    }

    /// Refuses a new helper of `l` while it, or its workspace, is
    /// past a hard cap.
    pub(super) fn mem_room(inner: &Inner, l: &Live) -> Result<()> {
        let Some(u) = Self::mem_use_of(inner, l) else {
            return Ok(());
        };
        let mb = |b: u64| b >> 20;
        if u.state == MemState::Hard {
            return Err(CoreError::Conflict(format!(
                "{} is at its memory cap ({} MB of {} MB): no new helpers until it uses \
                 less",
                l.label(),
                mb(u.footprint_bytes),
                u.hard_mb.unwrap_or(0)
            )));
        }
        if u.workspace_state == MemState::Hard {
            let n = l.rec.workspace;
            return Err(CoreError::Conflict(format!(
                "workspace {n} is at its memory cap ({} MB of {} MB): no new helpers until \
                 its mates use less",
                mb(workspace_total(inner, n)),
                row(&inner.db, "workspace", &n.to_string()).1.unwrap_or(0)
            )));
        }
        Ok(())
    }

    /// Every cap set.
    pub fn mem_caps(&self) -> Result<MemCaps> {
        let inner = self.lock();
        let caps = inner
            .db
            .prepare("SELECT scope, key, soft_mb, hard_mb FROM mem_caps ORDER BY scope, key")?
            .query_map([], |r| {
                Ok(MemCap {
                    scope: r.get(0)?,
                    key: r.get(1)?,
                    soft_mb: r.get(2)?,
                    hard_mb: r.get(3)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(MemCaps { caps })
    }

    /// Sets (or, with neither value, removes) one cap row.
    pub fn put_mem_cap(&self, cap: MemCap) -> Result<MemCaps> {
        if !SCOPES.contains(&cap.scope.as_str()) {
            return Err(CoreError::BadRequest(
                "scope is `profile`, `workspace` or `mate`".into(),
            ));
        }
        if cap.key.trim().is_empty() {
            return Err(CoreError::BadRequest("key is empty".into()));
        }
        if cap.soft_mb == Some(0) || cap.hard_mb == Some(0) {
            return Err(CoreError::BadRequest("a cap is at least 1 MB".into()));
        }
        if let (Some(s), Some(h)) = (cap.soft_mb, cap.hard_mb) {
            if s > h {
                return Err(CoreError::BadRequest(
                    "the soft cap can't be above the hard cap".into(),
                ));
            }
        }
        {
            let inner = self.lock();
            if cap.soft_mb.is_none() && cap.hard_mb.is_none() {
                inner.db.execute(
                    "DELETE FROM mem_caps WHERE scope = ?1 AND key = ?2",
                    params![cap.scope, cap.key.trim()],
                )?;
            } else {
                inner.db.execute(
                    "INSERT INTO mem_caps (scope, key, soft_mb, hard_mb) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(scope, key) DO UPDATE SET
                       soft_mb = excluded.soft_mb, hard_mb = excluded.hard_mb",
                    params![cap.scope, cap.key.trim(), cap.soft_mb, cap.hard_mb],
                )?;
            }
        }
        self.mem_caps()
    }

    /// From the tick: reads the footprints when [`SAMPLE_MS`] has passed,
    /// then acts on them.
    pub(super) fn tick_mem_caps(&self, now: i64) {
        {
            let mut inner = self.lock();
            if now - inner.sampled_at < SAMPLE_MS {
                return;
            }
            inner.sampled_at = now;
        }
        self.sample_footprints();
        self.enforce_soft_caps(now);
    }

    /// Reads every awake mate's process tree. The process table is read outside
    /// the lock.
    pub(super) fn sample_footprints(&self) {
        let mates: Vec<String> = {
            let inner = self.lock();
            inner
                .live
                .values()
                .filter(|l| !l.closing && l.asleep.is_none())
                .map(|l| l.rec.id.clone())
                .collect()
        };
        let pids: Vec<(String, u32)> = mates
            .into_iter()
            .filter_map(|id| self.engine.pid(&id).map(|root| (id, root)))
            .collect();
        if pids.is_empty() {
            self.lock().footprints.clear();
            return;
        }
        let table = procstats::table();
        // The warm pool's broker hangs off whichever worker started it.
        let sock = crate::engine::pool_socket(&self.cfg.data_dir);
        let sock = sock.to_string_lossy();
        let broker: Vec<u32> = table
            .iter()
            .filter(|p| p.command.contains(sock.as_ref()))
            .map(|p| p.pid)
            .collect();
        let read: HashMap<String, u64> = pids
            .into_iter()
            .filter_map(|(id, root)| {
                Some((id, procstats::tree_usage(root, &table, &broker)?.footprint))
            })
            .collect();
        self.lock().footprints = read;
    }

    /// Puts the idlest mate to sleep for each soft cap that is past: one
    /// per mate over its own, one per workspace over its total. A hard cap
    /// is past the soft one too, so it sleeps mates the same way.
    pub(super) fn enforce_soft_caps(&self, now: i64) {
        let mut scopes: Vec<HashSet<String>> = Vec::new();
        {
            let inner = self.lock();
            for l in inner.live.values().filter(|l| !l.closing) {
                let Some(b) = footprint(&inner, l) else {
                    continue;
                };
                if state_of(b, mate_caps(&inner.db, l)) != MemState::Ok {
                    let beside = second::open(&inner, &l.rec.id);
                    let all = std::iter::once(l).chain(beside);
                    scopes.push(all.map(|l| l.rec.id.clone()).collect());
                }
            }
            let mut seen = HashSet::new();
            for l in inner.live.values().filter(|l| !l.closing) {
                let n = l.rec.workspace;
                if seen.insert(n) && workspace_state(&inner, n) != MemState::Ok {
                    scopes.push(
                        inner
                            .live
                            .values()
                            .filter(|m| !m.closing && m.rec.workspace == n)
                            .map(|m| m.rec.id.clone())
                            .collect(),
                    );
                }
            }
        }
        for within in scopes {
            // Whoever is idle goes, however recently it was used: the cap,
            // not the idle timer, says it is time.
            self.hibernate_within(now, 0, 0, 0, 1, Some(&within));
        }
    }
}
