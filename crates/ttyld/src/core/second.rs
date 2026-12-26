//! A mate's second worker (docs/crew.md, "Several tasks per mate"): with
//! `mate_tasks` above 1 a busy mate takes one more task of its stages, in a
//! worker beside it.
//!
//! - It is a mate row with a `parent`, as a helper is (core/helpers.rs), and
//!   marked `second`: its own session, folder, worktrees and approvals. The
//!   apps show it under its mate.
//! - Unlike a helper it works its mate's stages: it holds claims, hands work
//!   on and closes tasks itself, and reports to nobody.
//! - It is the same mate to everyone else: its role, memory, journal, budget
//!   and memory cap are the mate's, and work the one handed on or let lapse
//!   isn't offered to the other.
//! - It counts as a running session, so it starts only where another mate
//!   could. When there is no room the task stays queued.
//! - It starts when a task waits that no free mate can take, and closes once
//!   it holds nothing and was quiet for [`helpers::CLOSE_FINISHED_AFTER_MS`].

use super::*;

/// The most tasks one mate may work on at once.
pub(super) const MAX_MATE_TASKS: u32 = 3;
/// The longest name (`ttyl_api::name`), less the `-b` a second worker adds.
const STEM: usize = ttyl_api::name::MAX_NAME_LEN - 2;

impl Record {
    /// Whether another mate started it to take part of its own work. A
    /// second worker isn't one.
    pub(super) fn is_helper(&self) -> bool {
        self.parent.is_some() && !self.second
    }

    /// The mate this worker is: the one it works beside, else itself.
    pub(super) fn mate_id(&self) -> &str {
        match &self.parent {
            Some(p) if self.second => p,
            _ => &self.id,
        }
    }
}

/// How many tasks each mate of workspace `n` may work on at once.
pub(super) fn limit(db: &Connection, n: u32) -> u32 {
    db.query_row("SELECT mate_tasks FROM workspaces WHERE n = ?1", [n], |r| {
        r.get::<_, Option<u32>>(0)
    })
    .ok()
    .flatten()
    .map_or(1, |k| k.clamp(1, MAX_MATE_TASKS))
}

/// The mate worker `id` is, open or closed: [`Record::mate_id`] by id.
pub(super) fn mate_of(db: &Connection, id: &str) -> String {
    db.query_row(
        "SELECT parent_id FROM mates WHERE id = ?1 AND second = 1",
        [id],
        |r| r.get::<_, Option<String>>(0),
    )
    .ok()
    .flatten()
    .unwrap_or_else(|| id.to_owned())
}

/// The mate `rec` is, while that one is open.
pub(super) fn behind<'a>(inner: &'a Inner, rec: &'a Record) -> &'a Record {
    inner.live.get(rec.mate_id()).map_or(rec, |l| &l.rec)
}

/// The open second workers of `mate`, by number.
pub(super) fn open<'a>(inner: &'a Inner, mate: &str) -> Vec<&'a Live> {
    let mut v: Vec<&Live> = inner
        .live
        .values()
        .filter(|l| !l.closing && l.rec.second && l.rec.mate_id() == mate)
        .collect();
    v.sort_by_key(|l| l.rec.number);
    v
}

/// Whether second worker `l` may take more work: the setting is on, and it
/// still runs as its mate does. One the mate's model, effort or mode has
/// moved away from finishes what it holds.
fn current(inner: &Inner, l: &Live) -> bool {
    let mate = behind(inner, &l.rec);
    limit(&inner.db, l.rec.workspace) > 1
        && mate.id != l.rec.id
        && mate.workspace == l.rec.workspace
        && mate.model == l.rec.model
        && mate.effort == l.rec.effort
        && mate.permission_mode == l.rec.permission_mode
}

/// The second workers of `mate` that could take work now.
pub(super) fn free<'a>(inner: &'a Inner, mate: &str) -> Vec<&'a Live> {
    open(inner, mate)
        .into_iter()
        .filter(|l| current(inner, l) && crew_queue::has_free_lane(inner, &l.rec.id))
        .collect()
}

/// How many more tasks mate `l` could take in workers beside it.
pub(super) fn spots(inner: &Inner, l: &Live) -> usize {
    if l.closing || l.rec.parent.is_some() || inner.is_mate_budget_paused(l) {
        return 0;
    }
    let taken = open(inner, &l.rec.id).len() - free(inner, &l.rec.id).len();
    (limit(&inner.db, l.rec.workspace) as usize - 1).saturating_sub(taken)
}

/// Whether mate `l` is at work: up and busy, not free, starting, asleep, or
/// off for a reason its second worker would share.
fn at_work(inner: &Inner, l: &Live) -> bool {
    !l.starting
        && l.asleep.is_none()
        && l.session_dead.is_none()
        && l.ever_connected
        && matches!(
            l.derived.status,
            Status::Running | Status::Ask | Status::Waiting
        )
        && !crew_queue::has_free_lane(inner, &l.rec.id)
}

/// Why `l` can't have another worker beside it now.
pub(super) fn cant_start(inner: &Inner, l: &Live) -> Option<String> {
    let who = l.label();
    if l.closing || l.rec.parent.is_some() || inner.is_mate_budget_paused(l) {
        return Some(format!("{who} takes no new work"));
    }
    let most = limit(&inner.db, l.rec.workspace);
    if open(inner, &l.rec.id).len() as u32 + 1 >= most {
        return Some(format!("{who} works on {most} task(s) at most"));
    }
    (!at_work(inner, l)).then(|| format!("{who} isn't at work"))
}

/// The busy mate of `role` to start a worker beside for a queued task, when
/// no mate is free for it. Not the mate that handed the task on (`from`) or
/// just let it lapse (`avoid`). The one it `prefer`s goes first, then the one
/// with the fewest workers. `planned` are the starts already decided on.
pub(super) fn host(
    inner: &Inner,
    n: u32,
    role: &str,
    from: &str,
    avoid: Option<&str>,
    prefer: Option<&str>,
    planned: &HashMap<String, usize>,
) -> Option<String> {
    let db = &inner.db;
    let most = limit(db, n) as usize;
    if most < 2 {
        return None;
    }
    let from = mate_of(db, from);
    let avoid = avoid.map(|a| mate_of(db, a));
    let prefer = prefer.map(|p| mate_of(db, p));
    crew_queue::role_mates(inner, n, role)
        .into_iter()
        .filter(|l| l.rec.id != from && Some(&l.rec.id) != avoid.as_ref())
        .filter(|l| cant_start(inner, l).is_none())
        .map(|l| {
            let started = planned.get(&l.rec.id).copied().unwrap_or(0);
            (open(inner, &l.rec.id).len() + started, l)
        })
        .filter(|(workers, _)| workers + 1 < most)
        .min_by_key(|(workers, l)| (Some(&l.rec.id) != prefer.as_ref(), *workers, l.rec.number))
        .map(|(_, l)| l.rec.id.clone())
}

/// What a second worker of the mate called `name` is called: `eng-b`, then
/// `eng-c`. Not `eng-2`, which is another mate of the role.
fn name_beside(inner: &Inner, name: &str, n: u32) -> Option<String> {
    let stem: String = name.chars().take(STEM).collect();
    ('b'..='z')
        .map(|c| format!("{}-{c}", stem.trim_end_matches('-')))
        .find(|name| !name_taken(inner, name, n, None))
}

/// How mate `l`'s tasks stand, for the Captain, when it may have several.
pub(super) fn words(inner: &Inner, l: &Live) -> Option<String> {
    let most = limit(&inner.db, l.rec.workspace);
    let beside = open(inner, &l.rec.id);
    if most < 2 && beside.is_empty() {
        return None;
    }
    let busy = |l: &Live| usize::from(!crew_queue::has_free_lane(inner, &l.rec.id));
    let on = busy(l) + beside.iter().map(|b| busy(b)).sum::<usize>();
    let on_what: Vec<String> = beside
        .iter()
        .filter_map(|b| {
            let (stage, task) = crew_claims::open_task(&inner.db, &b.rec.id)?;
            let task = truncate(&factory::first_line(&task), 80);
            Some(format!(
                "; {} beside it is on `{task}` ({stage})",
                b.label()
            ))
        })
        .collect();
    Some(format!("{on} of {most} tasks{}", on_what.concat()))
}

impl Core {
    /// Starts a worker beside mate `mate_id`, for a task the caller then
    /// gives it. Refused while the mate has its most already, or when no
    /// other session could start now.
    pub(super) fn start_second(&self, mate_id: &str) -> Result<String> {
        let (spec, create) = {
            let inner = self.lock();
            let l = open_live(&inner, mate_id)?;
            if let Some(why) = cant_start(&inner, l) {
                return Err(CoreError::Conflict(why));
            }
            Self::mem_room(&inner, l)?;
            let rec = &l.rec;
            (
                helpers::HelperSpec {
                    parent: rec.id.clone(),
                    slot: rec.slot,
                    effort: rec.effort.clone(),
                    permission_mode: rec.permission_mode,
                    agent_type: None,
                    second: true,
                },
                CreateMate {
                    profile: Some(rec.profile.clone()),
                    name: rec
                        .name
                        .as_deref()
                        .and_then(|name| name_beside(&inner, name, rec.workspace)),
                    workspace: Some(rec.workspace),
                    model: rec.model.clone(),
                    host: None,
                },
            )
        };
        let view = self.create_with(create, Some(spec), None)?;
        Self::audit(&self.lock(), "second_start", Some(&view.id), mate_id);
        Ok(view.id)
    }

    /// Starts a worker beside `mate` and hands it queue row `row`, unless
    /// the row went elsewhere meanwhile. Its first message waits for it to
    /// connect.
    pub(super) fn start_second_for(&self, mate: &str, row: &str, role: &str) -> Result<()> {
        let id = self.start_second(mate)?;
        let mut inner = self.lock();
        let still: Option<(u32, String, String)> = inner
            .db
            .query_row(
                "SELECT workspace, stage, run FROM crew_queue WHERE id = ?1",
                [row],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        match still {
            Some((n, stage, run)) if !crew_queue::held(&inner.db, n, &stage, &run) => {
                self.give_queued(&mut inner, row, role, &id, None)
            }
            _ => Ok(()),
        }
    }

    /// Whether second worker `l` is done and closes: nothing in hand, nothing
    /// waiting on it or on the owner, and quiet for a while, so work that
    /// comes back finds it. At once when it may take no more work. One that
    /// failed closes with its message unanswered: its task went back to the
    /// queue. One the owner wrote to stays, as a helper does.
    pub(super) fn second_done(inner: &Inner, l: &Live, now: i64) -> bool {
        if l.starting
            || !matches!(l.derived.status, Status::Waiting | Status::Error)
            || !l.background.is_empty()
            || crew_waits::holds_any(&inner.db, &l.rec.id)
        {
            return false;
        }
        let failed = l.derived.status == Status::Error;
        helpers::Work::of(inner, l).is_ok_and(|w| {
            (w.nothing_open() || failed && w.stopped())
                && !w.owner_wrote
                && (!current(inner, l) || now - w.quiet_since >= helpers::CLOSE_FINISHED_AFTER_MS)
        })
    }
}
