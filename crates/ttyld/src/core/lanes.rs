//! Lanes: a mate's extra workers, one per running session (Crew 6, #583).
//!
//! A mate's own worker serves its current session (`mates.session_id`) and
//! is keyed by the mate's id. Any other *active* session of the mate that
//! is running gets a lane: its own worker, with its own SDK folder so it
//! resumes its own conversation, keyed `mate#session` in the engine and
//! connected to the hub with that session in its hello. A session that
//! parks (anything but active) has its worker stopped; a parked session
//! costs a row and a branch.
//!
//! This is the worker identity only. Routing messages, status and claims
//! per lane is the next step, so a lane's frames are not dispatched yet.
//!
//! A lane also leases a warm worktree slot (#584): its own
//! `workspace/lanes/<slot>` checkout, separate from the mate's own and
//! from any other lane, so two running lanes never share a working tree.
//! Parking a lane frees its slot back to the mate's pool instead of
//! removing it, so the next lane to start reuses it warm, the same way a
//! resumed session reuses the mate's own worktree (`ensure_worktrees`):
//! the agent fetches and branches itself.
//!
//! Limits and clash warnings (#585, gap 5): a mate's lanes are capped
//! ([`MAX_LANES_PER_MATE`]), and a lane counts toward `TTYL_MAX_RUNNING`
//! (core/cap.rs) the same as a mate's own session — starting one past the
//! cap settles the idle mate quiet longest, the same as waking one does
//! (`Core::make_room`). A file two sessions both touch gets a `lane_clash`
//! event for each of their mates (core/crew_touches.rs), scored urgent by
//! the feed (core/crew_feed.rs).
//!
//! Parallel wrap-up (#586, gap 7): a lane has no message routing yet, so
//! it can't be asked anything the way a mate's own session is. When one
//! parks on its own (`reap_lanes`), or loses its worker to the mate
//! sleeping or closing (`wrap_up_lanes` before `park_lanes`), it gets the
//! same no-turn fallback (core/wrap_up.rs): its outcome is recorded and
//! the mate's memory refreshed from its transcript. Several lanes
//! finishing together each file their own outcome, since memory stays the
//! mate's but the transcript is each session's own.

use super::*;
use crate::engine::worker_key;

/// Lanes a single mate may run at once, beside its own session: past this
/// its claims just queue behind the lanes it already has.
pub(super) const MAX_LANES_PER_MATE: usize = 4;

/// A lane's hub connection, once its worker has said hello.
pub(super) struct LaneConn {
    pub channel: Option<(u64, mpsc::UnboundedSender<DaemonFrame>)>,
    /// The worktree slot leased to this lane (`lane_dir`).
    pub slot: u32,
}

/// Every mate's lanes: `(mate, session)` to its connection.
pub(super) type Lanes = HashMap<(String, String), LaneConn>;

/// A mate's warm worktree slots: the next slot never leased, and slots a
/// parked lane freed, still on disk, ready to lease again.
#[derive(Default)]
pub(super) struct SlotPool {
    next: u32,
    free: Vec<u32>,
}

/// Every mate's slot pool.
pub(super) type Slots = HashMap<String, SlotPool>;

impl SlotPool {
    fn lease(&mut self) -> u32 {
        self.free.pop().unwrap_or_else(|| {
            let slot = self.next;
            self.next += 1;
            slot
        })
    }
}

/// Where lane `slot` of a mate whose own folder is `workspace` checks out
/// its repositories.
fn lane_dir(workspace: &Path, slot: u32) -> PathBuf {
    workspace.join("lanes").join(slot.to_string())
}

/// `p`, under `to` instead of `from`, when it was under `from` at all: a
/// path outside the mate's own folder (a shared folder, a repo's `.git`)
/// needs no lane of its own.
fn remap_from_workspace(p: PathBuf, from: &Path, to: &Path) -> PathBuf {
    match p.strip_prefix(from) {
        Ok(rest) => to.join(rest),
        Err(_) => p,
    }
}

impl Core {
    /// The sessions of `mate_id` that hold a worker as a lane, sorted.
    pub fn lanes_of(&self, mate_id: &str) -> Vec<String> {
        let mut out: Vec<String> = self
            .lanes
            .lock()
            .unwrap()
            .keys()
            .filter(|(m, _)| m == mate_id)
            .map(|(_, s)| s.clone())
            .collect();
        out.sort();
        out
    }

    /// Starts a worker for `session`, an active session of mate `mate_id`
    /// other than its current one. A lane that already runs is left alone.
    pub fn start_lane(&self, mate_id: &str, session: &str) -> Result<()> {
        let key = (mate_id.to_owned(), session.to_owned());
        if self.engine.alive(&worker_key(mate_id, Some(session))) == Some(true)
            && self.lanes.lock().unwrap().contains_key(&key)
        {
            return Ok(());
        }
        let existing = self.lanes_of(mate_id);
        if !existing.iter().any(|s| s == session) && existing.len() >= MAX_LANES_PER_MATE {
            return Err(CoreError::Conflict(format!(
                "{mate_id} already runs {MAX_LANES_PER_MATE} lanes, its cap"
            )));
        }
        // A stale lane (its worker died without parking): free its old
        // slot, and its place in the running count, before the cap below
        // counts it as still running and before replacing it leaks a slot.
        self.park_lane(mate_id, session);
        let mut spec = {
            let mut inner = self.lock();
            let Some(l) = inner.live.get(mate_id) else {
                return Err(CoreError::NotFound(format!("no mate {mate_id}")));
            };
            let row: Option<(String, String)> = inner
                .db
                .query_row(
                    "SELECT mate_id, state FROM sessions WHERE id = ?1",
                    [session],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            match row {
                Some((m, state)) if m == mate_id => {
                    if ttyl_api::api::SessionState::parse(&state)
                        != ttyl_api::api::SessionState::Active
                    {
                        return Err(CoreError::Conflict(format!(
                            "session {session} is parked: it holds no worker"
                        )));
                    }
                }
                _ => {
                    return Err(CoreError::NotFound(format!(
                        "{mate_id} has no session {session}"
                    )))
                }
            }
            if wrap_up::current_session(&inner.db, mate_id)?.as_deref() == Some(session) {
                return Err(CoreError::Conflict(format!(
                    "session {session} is the mate's own: its worker serves it"
                )));
            }
            if l.asleep.is_some() || l.closing {
                return Err(CoreError::Conflict(format!("{mate_id} is not awake")));
            }
            Self::mem_room(&inner, l)?;
            let rec = l.rec.clone();
            // A lane counts toward TTYL_MAX_RUNNING the same as a mate's
            // own session: full, some other idle mate, quiet longest,
            // settles to make room, the same as waking one does
            // (core/sleep.rs). The mate starting the lane is excluded, so
            // the cap never settles a mate's own session just to make
            // room for its own lane.
            match self.make_room(&mut inner, Some(mate_id)) {
                Ok(Some(settled)) => {
                    let engine = Arc::clone(&self.engine);
                    std::thread::spawn(move || engine.stop(&settled));
                }
                Ok(None) => {}
                Err(full) => return Err(full.into()),
            }
            let n: u32 = inner
                .db
                .query_row(
                    "SELECT COALESCE(workspace, ?2) FROM sessions WHERE id = ?1",
                    params![session, rec.workspace],
                    |r| r.get(0),
                )
                .unwrap_or(rec.workspace);
            let mut spec = self.launch_in(&inner, &rec, n, Some(session))?;
            // Its own conversation: not the mate's resume file.
            spec.sdk_home = spec
                .sdk_home
                .parent()
                .unwrap_or(&spec.sdk_home)
                .join("lanes")
                .join(session)
                .join("sdk");
            spec.lane = Some(session.to_owned());
            spec
        };
        // A warm slot of the mate's own, leased for this lane alone: its
        // own worktree, separate from any other lane's or the mate's own.
        let slot = self
            .lane_slots
            .lock()
            .unwrap()
            .entry(mate_id.to_owned())
            .or_default()
            .lease();
        let old_workspace = spec.workspace.clone();
        spec.workspace = lane_dir(&old_workspace, slot);
        spec.cwd = remap_from_workspace(spec.cwd, &old_workspace, &spec.workspace);
        spec.add_dirs = spec
            .add_dirs
            .into_iter()
            .map(|p| remap_from_workspace(p, &old_workspace, &spec.workspace))
            .collect();
        self.lanes.lock().unwrap().insert(
            key,
            LaneConn {
                channel: None,
                slot,
            },
        );
        std::fs::create_dir_all(&spec.sdk_home).map_err(anyhow::Error::from)?;
        factory::ensure_worktrees(&spec);
        if let Err(e) = self.engine.start(&spec) {
            self.park_lane(mate_id, session);
            return Err(CoreError::Internal(e));
        }
        // The claim is logged before delivery so the worker gets its epoch.
        // Publish the slot separately once the lane actually starts.
        crew_claims::record_lane_slot(&self.lock().db, mate_id, session, slot);
        Ok(())
    }

    /// Stops the worker of `session`'s lane and forgets it, freeing its
    /// worktree slot back to the mate's pool (warm: still on disk, not
    /// removed). Nothing runs for a session that has no lane.
    pub fn park_lane(&self, mate_id: &str, session: &str) {
        let lane = self
            .lanes
            .lock()
            .unwrap()
            .remove(&(mate_id.to_owned(), session.to_owned()));
        if let Some(lane) = lane {
            self.engine.stop(&worker_key(mate_id, Some(session)));
            self.lane_slots
                .lock()
                .unwrap()
                .entry(mate_id.to_owned())
                .or_default()
                .free
                .push(lane.slot);
        }
    }

    /// Wraps up every lane of `mate_id` whose session isn't the mate's
    /// current one, before `park_lanes` stops their workers (gap 7, #586).
    /// Called on sleep and close, where `park_lanes` removes the lanes
    /// before `reap_lanes` can see them.
    pub(super) fn wrap_up_lanes(&self, inner: &Inner, mate_id: &str) {
        let lanes = self.lanes_of(mate_id);
        if lanes.is_empty() {
            return;
        }
        let own = wrap_up::current_session(&inner.db, mate_id).ok().flatten();
        for s in lanes {
            if own.as_deref() != Some(s.as_str()) {
                self.wrap_up_lane(inner, mate_id, &s);
            }
        }
    }

    /// Stops every lane of a mate that is stopping or restarting.
    pub(super) fn park_lanes(&self, mate_id: &str) {
        for s in self.lanes_of(mate_id) {
            self.park_lane(mate_id, &s);
        }
    }

    /// Parks each lane whose session is no longer active, or became its
    /// mate's current one, or whose mate is gone. Run on every tick.
    ///
    /// One that finished on its own, or lost its worker to the mate
    /// sleeping or closing, gets its outcome recorded first, the same
    /// fallback its mate's own session gets with no turn possible (gap 7,
    /// #586): memory stays the mate's, the outcome its session's. One that
    /// is only becoming the mate's own current session is still going, so
    /// it is left for that session's own wrap-up later.
    pub(super) fn reap_lanes(&self) {
        let held: Vec<(String, String)> = self.lanes.lock().unwrap().keys().cloned().collect();
        if held.is_empty() {
            return;
        }
        let stale: Vec<(String, String)> = {
            let inner = self.lock();
            held.into_iter()
                .filter(|(m, s)| {
                    let state: Option<String> = inner
                        .db
                        .query_row(
                            "SELECT s.state FROM sessions s JOIN mates m ON m.id = s.mate_id
                             WHERE s.id = ?1 AND s.mate_id = ?2 AND m.closed_at IS NULL",
                            [s, m],
                            |r| r.get(0),
                        )
                        .optional()
                        .ok()
                        .flatten();
                    let active = state.is_some_and(|st| {
                        ttyl_api::api::SessionState::parse(&st)
                            == ttyl_api::api::SessionState::Active
                    });
                    let own = wrap_up::current_session(&inner.db, m)
                        .ok()
                        .flatten()
                        .as_deref()
                        == Some(s.as_str());
                    let down = inner
                        .live
                        .get(m)
                        .is_none_or(|l| l.asleep.is_some() || l.closing);
                    if (!active || down) && !own {
                        self.wrap_up_lane(&inner, m, s);
                    }
                    !active || own || down
                })
                .collect()
        };
        for (m, s) in stale {
            self.park_lane(&m, &s);
        }
    }

    /// A lane's worker says hello: `Some(conn)` when the mate's secret
    /// matches and the session holds a lane.
    pub fn channel_lane_hello(
        &self,
        mate_id: &str,
        session: &str,
        secret: &str,
        tx: mpsc::UnboundedSender<DaemonFrame>,
    ) -> Option<u64> {
        let mut inner = self.lock();
        let conn = inner.next_conn;
        let l = inner.live.get(mate_id)?;
        if !secrets_match(&l.rec.secret, secret) {
            return None;
        }
        let mut lanes = self.lanes.lock().unwrap();
        let lane = lanes.get_mut(&(mate_id.to_owned(), session.to_owned()))?;
        let _ = tx.send(DaemonFrame::Welcome {
            mate_id: mate_id.into(),
            model_generation: None,
        });
        let _ = tx.send(settings_frame(&l.rec));
        lane.channel = Some((conn, tx));
        inner.next_conn += 1;
        Some(conn)
    }

    /// A lane's connection closed. A newer connection of the same lane is
    /// left alone.
    pub fn channel_lane_closed(&self, mate_id: &str, session: &str, conn: u64) {
        let mut lanes = self.lanes.lock().unwrap();
        if let Some(lane) = lanes.get_mut(&(mate_id.to_owned(), session.to_owned())) {
            if lane.channel.as_ref().map(|c| c.0) == Some(conn) {
                lane.channel = None;
            }
        }
    }

    /// Whether `session`'s lane has a worker connected to the hub.
    pub fn lane_connected(&self, mate_id: &str, session: &str) -> bool {
        self.lanes
            .lock()
            .unwrap()
            .get(&(mate_id.to_owned(), session.to_owned()))
            .is_some_and(|l| l.channel.is_some())
    }
}
