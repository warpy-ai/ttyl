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

use super::*;
use crate::engine::worker_key;

/// A lane's hub connection, once its worker has said hello.
#[derive(Default)]
pub(super) struct LaneConn {
    pub channel: Option<(u64, mpsc::UnboundedSender<DaemonFrame>)>,
}

/// Every mate's lanes: `(mate, session)` to its connection.
pub(super) type Lanes = HashMap<(String, String), LaneConn>;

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
        let spec = {
            let inner = self.lock();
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
            let rec = l.rec.clone();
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
        let key = (mate_id.to_owned(), session.to_owned());
        {
            let mut lanes = self.lanes.lock().unwrap();
            if lanes.contains_key(&key) && self.engine.alive(&spec.key()) == Some(true) {
                return Ok(());
            }
            lanes.insert(key, LaneConn::default());
        }
        std::fs::create_dir_all(&spec.sdk_home).map_err(anyhow::Error::from)?;
        factory::ensure_worktrees(&spec);
        if let Err(e) = self.engine.start(&spec) {
            self.lanes
                .lock()
                .unwrap()
                .remove(&(mate_id.to_owned(), session.to_owned()));
            return Err(CoreError::Internal(e));
        }
        Ok(())
    }

    /// Stops the worker of `session`'s lane and forgets it. Nothing runs
    /// for a session that has no lane.
    pub fn park_lane(&self, mate_id: &str, session: &str) {
        let had = self
            .lanes
            .lock()
            .unwrap()
            .remove(&(mate_id.to_owned(), session.to_owned()))
            .is_some();
        if had {
            self.engine.stop(&worker_key(mate_id, Some(session)));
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
                        .map_or(true, |l| l.asleep.is_some() || l.closing);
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
