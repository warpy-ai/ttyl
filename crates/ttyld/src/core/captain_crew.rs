//! The Captain starts and closes mates (core/captain.rs runs the actions).
//!
//! A mate the owner asks for (`asked`) it starts, and one they want closed it
//! closes, as long as that one has nothing in hand. What it comes up with by
//! itself, in an answer to the owner too, goes no further than getting the
//! tasks worked on takes:
//!
//! - it **starts** a mate only for a role of the map, while work waits there
//!   that no free mate can take, with room on this Mac, and at most
//!   [`MAX_OWN`] of its own at a time. In an answer to the owner that is at
//!   once; on its own look the work had some minutes to find a mate;
//! - it **closes** a mate only after it did nothing for long ([`RESTING`],
//!   or [`OWN_RESTING`] for one it started itself), never the lead, a pinned
//!   mate, one a routine writes to, or the last one of a stage;
//! - in map mode Manual it does neither: the owner keeps that crew.
//!
//! Each is a line in its chat with an undo (`steer` lines whose field is
//! [`FIELD`]). A mate closed again within a day of its start isn't replaced
//! by the Captain that day, and one brought back is pinned, so it stays.

use rusqlite::{params, Connection};
use serde::Deserialize;
use ttyl_api::api::{MapMode, MateView, RouterSteer, Steer};

use super::crew::CrewMap;
use super::router_chat::Wanted;
use super::steer::{Settings, OWNER};
use super::{
    bounds, captain, captain_sense, crew_map_apply as apply, crew_queue, crew_waits, factory,
    new_id, now_ms, roster, router, router_chat, second, sleep, Core, CoreError, Inner, Live,
    Result, Status,
};

/// The field of a `steer` line that tells of a mate started or closed.
pub(super) const FIELD: &str = "open";
const OPEN: &str = "open";
const CLOSED: &str = "closed";

const MINUTE: i64 = 60_000;
const DAY: i64 = 86_400_000;
/// Mates it started by itself that may be open at once in a workspace.
const MAX_OWN: usize = 3;
/// A mate that did nothing for this long may be closed.
pub(super) const RESTING: i64 = 3 * DAY;
/// The same for a mate the Captain started by itself: it came for a rush.
pub(super) const OWN_RESTING: i64 = 2 * 60 * MINUTE;
/// Nor did anyone just open or wake it.
const UNTOUCHED: i64 = 10 * MINUTE;

/// A mate the Captain starts.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub(super) struct Start {
    pub role: String,
    pub why: String,
    /// What it runs on, when the owner named it.
    pub model: Option<String>,
    /// The owner's message asks for this mate.
    pub asked: bool,
}

/// A mate the Captain closes.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub(super) struct Close {
    pub mate: String,
    pub why: String,
    /// The owner's message asks to close it.
    pub asked: bool,
}

/// What has the Captain act.
#[derive(Clone, Copy)]
pub(super) enum By<'a> {
    /// Its own look at the crew: nobody asked for anything.
    Look,
    /// A message of the owner, and the tasks its answer queues for it.
    Owner(&'a [Wanted]),
}

impl By<'_> {
    /// Whether the owner asked for the change its answer marks as `asked`.
    fn asked(self, marked: bool) -> bool {
        marked && matches!(self, By::Owner(_))
    }
}

fn yes(db: &Connection, sql: &str, p: impl rusqlite::Params, unsure: bool) -> bool {
    db.query_row(sql, p, |r| r.get(0)).unwrap_or(unsure)
}

/// Whether the Captain started `mate` without being asked.
pub(super) fn own(db: &Connection, mate: &str) -> bool {
    yes(
        db,
        "SELECT EXISTS (SELECT 1 FROM captain_crew
                        WHERE mate_id = ?1 AND started = 1 AND asked = 0)",
        [mate],
        false,
    )
}

/// Whether `l` is starting up with nothing to do yet: it can be given a
/// first task before it is there.
pub(super) fn coming(inner: &Inner, l: &Live) -> bool {
    !l.closing
        && l.asleep.is_none()
        && l.session_dead.is_none()
        && !l.ever_connected
        && (l.starting || l.derived.status == Status::Running)
        && !crew_waits::holds_any(&inner.db, &l.rec.id)
        && !sleep::pending(inner, &l.rec.id, now_ms())
}

/// How long mate `l` had nothing to do: since it was last given something,
/// answered it or let go of a task. The crew feed's news is no work.
pub(super) fn quiet(inner: &Inner, l: &Live, now: i64) -> i64 {
    let last: i64 = inner
        .db
        .query_row(
            "SELECT MAX(
               COALESCE((SELECT MAX(MAX(created_at, COALESCE(answered_at, 0))) FROM messages
                         WHERE mate_id = ?1 AND role = 'user' AND kind <> 'wrap_up'
                           AND COALESCE(from_label, '') <> 'crew feed'), 0),
               COALESCE((SELECT MAX(COALESCE(ended_at, renewed_at)) FROM crew_claims
                         WHERE mate_id = ?1), 0))",
            [&l.rec.id],
            |r| r.get(0),
        )
        .unwrap_or(now);
    now - last.max(l.rec.created_at)
}

/// Why the Captain may not start another `role` in workspace `n` by itself.
fn cant_start(inner: &Inner, n: u32, map: &CrewMap, role: &str, now: i64) -> Option<String> {
    let db = &inner.db;
    if apply::load_mode(db, n) == MapMode::Manual {
        return Some("the owner decides who is in this crew".into());
    }
    if !map.stages.iter().any(|s| s.role == role) {
        return Some(format!("no stage of the map is worked by `{role}`"));
    }
    let own = router::seated(inner, n)
        .into_iter()
        .filter(|l| own(db, &l.rec.id))
        .count();
    if own >= MAX_OWN {
        return Some(format!("{own} mates you started are open already"));
    }
    // The owner closed one it started, so they don't want it.
    yes(
        db,
        "SELECT EXISTS (SELECT 1 FROM captain_crew c JOIN mates m ON m.id = c.mate_id
           WHERE c.workspace = ?1 AND c.role = ?2 AND c.started = 1 AND c.asked = 0
             AND m.closed_at > ?3
             AND NOT EXISTS (SELECT 1 FROM captain_crew x
                             WHERE x.mate_id = c.mate_id AND x.started = 0))",
        params![n, role, now - DAY],
        true,
    )
    .then(|| format!("the owner closed a `{role}` you started in the last day"))
}

/// How long work waits before the Captain starts a mate for it: a role
/// nobody fills won't free up, a busy one may.
fn patience(inner: &Inner, n: u32, role: &str) -> i64 {
    match crew_queue::role_mates(inner, n, role).is_empty() {
        true => captain_sense::WAIT,
        false => crew_queue::PROPOSE_AFTER_MS,
    }
}

/// Until when the "no free mate" card of a stage of `role`, whose oldest
/// task waits since `oldest`, is the Captain's to spare the owner; `None`
/// when it can't start one.
pub(super) fn spares_the_owner(
    inner: &Inner,
    n: u32,
    map: &CrewMap,
    role: &str,
    oldest: i64,
    now: i64,
) -> Option<i64> {
    cant_start(inner, n, map, role, now)
        .is_none()
        .then(|| oldest + patience(inner, n, role))
}

/// Queued work only one more mate would get going, as (role, key, words).
/// A mate on its way counts for the first task of its role.
pub(super) fn short(
    inner: &Inner,
    n: u32,
    map: &CrewMap,
    now: i64,
) -> Vec<(String, String, String)> {
    let someone = !captain_sense::free(inner, n).is_empty();
    let mut coming_for: std::collections::HashMap<String, usize> = Default::default();
    captain_sense::stuck(inner, n, map, captain_sense::WAIT, now)
        .into_iter()
        .filter(|t| !someone || captain::guarded(map, &t.stage))
        .filter(|t| now - t.at >= patience(inner, n, &t.role))
        .filter(|t| {
            let left = coming_for.entry(t.role.clone()).or_insert_with(|| {
                crew_queue::role_mates(inner, n, &t.role)
                    .into_iter()
                    .filter(|l| coming(inner, l))
                    .count()
            });
            let covered = *left > 0;
            *left = left.saturating_sub(1);
            !covered
        })
        .filter(|t| cant_start(inner, n, map, &t.role, now).is_none())
        .map(|t| {
            let words = format!(
                "{}, and no mate is free to take it: `start` another `{}` unless the wait is \
                 nearly over",
                t.words(now),
                t.role
            );
            (
                t.role.clone(),
                format!("wait:short:{}:{}", t.id, t.doubled(now)),
                words,
            )
        })
        .collect()
}

/// Whether one more mate of `role` would have something to do at once: with
/// `tasks` about to be queued, more waits than there are mates to take it.
fn needed(inner: &Inner, n: u32, map: &CrewMap, role: &str, tasks: &[Wanted], now: i64) -> bool {
    let new = tasks.iter().filter_map(|t| {
        let named = t.stage.as_deref().and_then(|s| map.stage(s));
        let s = named.or(map.stages.first())?;
        Some((s.name.clone(), s.role.clone()))
    });
    let queued = captain_sense::stuck(inner, n, map, 0, now)
        .into_iter()
        .map(|t| (t.stage, t.role));
    let work: Vec<(String, String)> = new.chain(queued).collect();
    // One that was only just started counts: it has its task coming.
    let can = |l: &&Live| crew_queue::has_free_lane(inner, &l.rec.id) || coming(inner, l);
    // And a busy one may have room for another task beside its own.
    let takes = |l: &Live| usize::from(can(&l)) + second::spots(inner, l);
    let own: usize = crew_queue::role_mates(inner, n, role)
        .into_iter()
        .map(takes)
        .sum();
    let theirs = || work.iter().filter(|(_, r)| r == role);
    // Behind a guard only a mate of the role can take it, else anyone free.
    theirs().count() > own
        && (theirs().filter(|(s, _)| captain::guarded(map, s)).count() > own
            || work.len() > router::seated(inner, n).into_iter().filter(can).count())
}

/// What mate `l` still has in hand, so it can't be closed.
fn in_hand(inner: &Inner, l: &Live, now: i64) -> Option<String> {
    let (db, id) = (&inner.db, l.rec.id.as_str());
    let who = l.label();
    if l.starting || !crew_waits::at_rest(inner, l) || !l.waiting.is_empty() {
        return Some(format!("{who} isn't idle"));
    }
    if crew_waits::holds_any(db, id) {
        return Some(format!("{who} still has a task open"));
    }
    // Its second workers close with it.
    let mut beside = second::open(inner, id).into_iter();
    if let Some(why) = beside.find_map(|b| in_hand(inner, b, now)) {
        return Some(why);
    }
    if sleep::pending(inner, id, now) {
        return Some(format!("{who} has a message to answer"));
    }
    let owner = crew_waits::open_merges(db, id, None)
        || yes(
            db,
            "SELECT EXISTS (SELECT 1 FROM approvals WHERE mate_id = ?1 AND resolved_at IS NULL)
                 OR EXISTS (SELECT 1 FROM router_chat
                            WHERE ask_mate = ?1 AND kind = 'ask' AND state = 'open')",
            [id],
            true,
        );
    owner.then(|| format!("{who} waits for the owner's answer"))
}

/// Why the Captain may not close mate `l` by itself.
fn must_stay(inner: &Inner, n: u32, map: &CrewMap, l: &Live, now: i64) -> Option<String> {
    let (db, who) = (&inner.db, l.label());
    if apply::load_mode(db, n) == MapMode::Manual {
        return Some("the owner decides who is in this crew".into());
    }
    if l.rec.steer.pinned {
        return Some(format!("the owner pinned {who}"));
    }
    if l.rec.global || roster::lead(inner, n).is_some_and(|x| x.rec.id == l.rec.id) {
        return Some(format!("{who} leads this workspace or works in others too"));
    }
    let need = match own(db, &l.rec.id) {
        true => OWN_RESTING,
        false => RESTING,
    };
    if quiet(inner, l, now) < need || now - l.last_activity_at < UNTOUCHED {
        return Some(format!("{who} worked not long ago"));
    }
    if let Some(s) = map.stages.iter().find(|s| {
        crew_queue::serves(l.rec.name.as_deref(), &l.rec.profile, &s.role)
            && crew_queue::role_mates(inner, n, &s.role).len() < 2
    }) {
        return Some(format!("{who} is the only one who works `{}`", s.name));
    }
    yes(
        db,
        "SELECT EXISTS (SELECT 1 FROM routines
                        WHERE workspace = ?1 AND mate = ?2 AND enabled = 1)",
        params![n, l.rec.name],
        true,
    )
    .then(|| format!("a routine writes to {who}"))
}

fn note(
    db: &Connection,
    n: u32,
    mate: &MateIs,
    started: bool,
    asked: bool,
    why: &str,
) -> rusqlite::Result<()> {
    let (from, to) = match started {
        true => (CLOSED, OPEN),
        false => (OPEN, CLOSED),
    };
    let line = router_chat::post_steer(
        db,
        n,
        &mate.id,
        None,
        &mate.name,
        if started { "started" } else { "closed" },
        why,
        &RouterSteer {
            field: FIELD.into(),
            from: from.into(),
            to: to.into(),
            timer: false,
            until: None,
        },
    )?;
    db.execute(
        "INSERT INTO captain_crew (id, workspace, at, asked, started, mate_id, role, line)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            new_id("cw"),
            n,
            now_ms(),
            asked,
            started,
            mate.id,
            mate.role,
            line
        ],
    )?;
    Ok(())
}

/// The mate a chat line is about.
struct MateIs {
    id: String,
    name: String,
    role: String,
}

impl Core {
    /// The idle mates the Captain may close by itself, as (key, words).
    pub(super) fn resting(
        &self,
        inner: &Inner,
        n: u32,
        map: &CrewMap,
        now: i64,
    ) -> Vec<(String, String)> {
        router::seated(inner, n)
            .into_iter()
            .filter(|l| self.may_close(inner, n, map, l, now).is_none())
            .map(|l| {
                let quiet = quiet(inner, l, now);
                (
                    format!("rest:{}:{}", l.rec.id, (quiet / OWN_RESTING).max(1).ilog2()),
                    format!(
                        "{} did nothing for {} and has nothing in hand, and its role has \
                         another mate or no stage: `close` it",
                        l.label(),
                        captain_sense::ago(quiet)
                    ),
                )
            })
            .collect()
    }

    /// Why the Captain may not close mate `l` by itself now.
    fn may_close(
        &self,
        inner: &Inner,
        n: u32,
        map: &CrewMap,
        l: &Live,
        now: i64,
    ) -> Option<String> {
        in_hand(inner, l, now)
            .or_else(|| must_stay(inner, n, map, l, now))
            // It runs in a terminal the owner may have on screen.
            .or_else(|| {
                (l.asleep.is_none() && self.engine.attach_command(&l.rec.id).is_some())
                    .then(|| format!("{} may be on the owner's screen", l.label()))
            })
    }

    /// Starts a mate for `s.role` in workspace `n`: what came of it, and what
    /// the owner has to know when it can't run yet.
    pub(super) fn start_mate(
        &self,
        n: u32,
        s: &Start,
        by: By,
    ) -> std::result::Result<(String, Option<String>), String> {
        let asked = by.asked(s.asked);
        let role = captain::name_of(&s.role);
        let why = captain::flat(&s.why).ok_or("say `why` in one line, for the owner")?;
        if role.is_empty() {
            return Err("name the `role` it works".into());
        }
        let wanted = s.model.as_deref().map(str::trim).filter(|m| !m.is_empty());
        if let Some(m) = wanted.filter(|_| asked) {
            let agent = crate::agents::agent_of(Some(m)).id;
            if !self
                .agents
                .list()
                .iter()
                .any(|a| a.id == agent && a.installed)
            {
                return Err(format!("`{m}` can't run here: its agent isn't installed"));
            }
        }
        let (sibling, crewed, seen) = {
            let inner = self.lock();
            let map = factory::crew_map(&inner.db, &inner.data_dir, n).map;
            if !asked {
                let now = now_ms();
                if let Some(no) = cant_start(&inner, n, &map, &role, now) {
                    return Err(no);
                }
                let need = match by {
                    By::Look => short(&inner, n, &map, now)
                        .iter()
                        .any(|(r, _, _)| *r == role),
                    By::Owner(tasks) => needed(&inner, n, &map, &role, tasks, now),
                };
                if !need {
                    return Err(format!(
                        "nothing needs another `{role}`: `give` what waits to a free mate, or \
                         let the ones there are finish"
                    ));
                }
                if let Err(full) = self.room(&inner, None) {
                    return Err(CoreError::from(full).to_string());
                }
            }
            if let (Some(b), Some(m)) = (bounds::current(&inner.db, n), wanted.filter(|_| asked)) {
                if !bounds::allowed(&b, Some(m)) {
                    return Err(format!("`{m}` is outside the bounds the owner set"));
                }
            }
            // It runs on what the others of its role do.
            let sibling = crew_queue::role_mates(&inner, n, &role)
                .first()
                .map(|l| l.rec.model.clone().unwrap_or_default());
            (
                sibling,
                map.stages.iter().any(|s| s.role == role),
                apply::crew_print(&inner.db, n),
            )
        };
        let model = wanted.filter(|_| asked).map(str::to_owned).or(sibling);
        let mate = self
            .open_for_role(n, &role, None, model)
            .map_err(|e| e.to_string())?;
        let name = mate.name.clone().unwrap_or_else(|| mate.id.clone());
        let inner = self.lock();
        let is = MateIs {
            id: mate.id.clone(),
            name: name.clone(),
            role: role.clone(),
        };
        note(&inner.db, n, &is, true, asked, &why).map_err(|e| e.to_string())?;
        // One more mate for a stage there is changes nothing about the map.
        if crewed {
            apply::follow_crew(&inner.db, n, &seen);
        }
        Self::audit(&inner, "captain_start", Some(&mate.id), &why);
        // The owner asked, so it is there, but it has to wait its turn.
        let waits = inner
            .live
            .get(&mate.id)
            .is_some_and(|l| l.asleep.is_some())
            .then(|| {
                format!(
                    "{name} has no room to run on this machine yet: it starts working when \
                     another mate is done."
                )
            });
        let line = format!(
            "#{} {name} is starting as `{role}`. What is queued for `{role}` goes to it once it \
             is up; you can `give` it one task already",
            mate.number
        );
        Ok((line, waits))
    }

    /// Closes mate `c.mate` of workspace `n`. Its sessions stay, and it can
    /// be brought back.
    pub(super) fn close_mate(
        &self,
        n: u32,
        c: &Close,
        by: By,
    ) -> std::result::Result<String, String> {
        let asked = by.asked(c.asked);
        let why = captain::flat(&c.why).ok_or("say `why` in one line, for the owner")?;
        let (id, label) = {
            let mut inner = self.lock();
            let now = now_ms();
            let l = captain::find_mate(&inner, n, &c.mate)?;
            if l.rec.workspace != n {
                return Err(format!("{} belongs to another workspace", l.label()));
            }
            let map = factory::crew_map(&inner.db, &inner.data_dir, n).map;
            let no = match asked {
                true => in_hand(&inner, l, now),
                false => self.may_close(&inner, n, &map, l, now),
            };
            if let Some(no) = no {
                return Err(no);
            }
            let label = l.label();
            let is = MateIs {
                id: l.rec.id.clone(),
                name: l.rec.name.clone().unwrap_or_else(|| l.label()),
                role: factory::mate_role(&map, &l.rec),
            };
            let seen = apply::crew_print(&inner.db, n);
            self.begin_archive(&mut inner, &is.id)
                .map_err(|e| e.to_string())?;
            note(&inner.db, n, &is, false, asked, &why).map_err(|e| e.to_string())?;
            // Its role is still worked: the map stands.
            if !crew_queue::role_mates(&inner, n, &is.role).is_empty() {
                apply::follow_crew(&inner.db, n, &seen);
            }
            Self::audit(&inner, "captain_close", Some(&is.id), &why);
            (is.id, label)
        };
        self.finish_archive(&id).map_err(|e| e.to_string())?;
        Ok(format!("{label} is closed"))
    }

    /// The owner takes back a mate the Captain started or closed: the one
    /// closes, the other is open again, pinned so the Captain leaves it be.
    pub(super) fn undo_crew_change(&self, n: u32, line: &str, mate: &str, to: &str) -> Result<()> {
        if to == OPEN {
            self.archive(mate)?;
        } else {
            self.reopen(mate)?;
            let mut inner = self.lock();
            let pin = Steer {
                by: OWNER.into(),
                at: now_ms(),
                pinned: true,
            };
            self.write_settings(&mut inner, mate, &Settings::default(), pin)?;
            let view: MateView = Self::view(&inner, &inner.live[mate]);
            self.emit(ttyl_api::api::StreamEvent::Mate { mate: view });
        }
        let inner = self.lock();
        router_chat::set_state(&inner.db, line, "undone");
        Self::audit(
            &inner,
            "captain_crew_undo",
            Some(mate),
            &format!("{n} {line}"),
        );
        Ok(())
    }
}
