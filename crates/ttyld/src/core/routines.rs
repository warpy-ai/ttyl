//! Routines: scheduled prompts for a named mate (docs/SPEC.md,
//! "Routines"). The watchdog calls [`Core::tick_routines`] every few
//! seconds; a due routine sends its prompt as a `kind="routine"` message to
//! the mate with its name, starting that mate in the routine's profile
//! when it isn't open.

use super::*;
use crate::cron::{local_day_start_ms, Schedule};
use ttyl_api::api::{CreateRoutine, PatchRoutine, RoutineView};

/// Routine runs allowed per profile per day, so a typo like `* * * * *`
/// can't burn through a subscription's limits.
pub const ROUTINES_PER_DAY: u32 = 30;
/// A run missed by more than this (the Mac was asleep, ttyld was off) is
/// skipped instead of firing late.
pub const CATCH_UP_MS: i64 = 2 * 3_600_000;
const MAX_PROMPT: usize = 4000;

fn parse_schedule(s: &str) -> Result<Schedule> {
    s.parse::<Schedule>()
        .map_err(|e| CoreError::BadRequest(e.to_string()))
}

/// A routine's schedule: a clock, or GitHub events (core/gh_routines.rs).
pub(super) enum When {
    Cron(Schedule),
    Github(super::gh_routines::Trigger),
}

impl std::fmt::Display for When {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            When::Cron(s) => s.fmt(f),
            When::Github(t) => t.fmt(f),
        }
    }
}

fn next_run(when: &When, after_ms: i64) -> Option<i64> {
    let When::Cron(schedule) = when else {
        return None;
    };
    let after = chrono::Local.timestamp_millis_opt(after_ms).single()?;
    schedule.next_after(&after).map(|t| t.timestamp_millis())
}

use chrono::TimeZone as _;

fn row_to_routine(r: &rusqlite::Row<'_>) -> rusqlite::Result<RoutineView> {
    Ok(RoutineView {
        id: r.get(0)?,
        mate: r.get(1)?,
        profile: r.get(2)?,
        schedule: r.get(3)?,
        prompt: r.get(4)?,
        enabled: r.get::<_, i64>(5)? != 0,
        created_at: r.get(6)?,
        next_run_at: r.get(7)?,
        last_run_at: r.get(8)?,
        last_result: r.get(9)?,
        workspace: r.get(10)?,
        title: r.get(11)?,
        target: r.get(12)?,
        stage: r.get(13)?,
    })
}

const COLUMNS: &str = "id, mate, profile, schedule, prompt, enabled, created_at, next_run_at,
                       last_run_at, last_result, workspace, title, target, stage";

/// A routine's name: trimmed, at most this many characters; empty is none.
const MAX_TITLE: usize = 80;

fn title_of(raw: Option<&str>) -> Result<Option<String>> {
    let Some(t) = raw.map(str::trim).filter(|t| !t.is_empty()) else {
        return Ok(None);
    };
    if t.chars().count() > MAX_TITLE {
        return Err(CoreError::BadRequest(format!(
            "keep the title under {MAX_TITLE} characters"
        )));
    }
    Ok(Some(t.to_owned()))
}

fn load(db: &Connection, id: &str) -> Result<RoutineView> {
    db.query_row(
        &format!("SELECT {COLUMNS} FROM routines WHERE id = ?1"),
        [id],
        row_to_routine,
    )
    .optional()?
    .ok_or_else(|| CoreError::NotFound(format!("no routine {id}")))
}

impl Core {
    /// A mate went from `old` to `new`: the routines in its workspace follow,
    /// so the next run lands in the same conversation instead of starting a
    /// new mate under the old name.
    pub(super) fn routines_follow_rename(
        &self,
        inner: &Inner,
        old: &str,
        new: &str,
        workspace: u32,
    ) {
        self.routines_follow(inner, (old, workspace), (new, workspace));
    }

    /// A mate named `name` moved from workspace `from` to `to`: its routines
    /// go with it, or their next run would start a new mate in the old one.
    pub(super) fn routines_follow_move(&self, inner: &Inner, name: &str, from: u32, to: u32) {
        self.routines_follow(inner, (name, from), (name, to));
    }

    fn routines_follow(&self, inner: &Inner, (old, from): (&str, u32), (new, to): (&str, u32)) {
        let ids: Vec<String> = inner
            .db
            .prepare("SELECT id FROM routines WHERE mate = ?1 AND workspace = ?2")
            .and_then(|mut st| {
                st.query_map(params![old, from], |r| r.get(0))?
                    .collect::<rusqlite::Result<_>>()
            })
            .unwrap_or_default();
        for rid in ids {
            let _ = inner.db.execute(
                "UPDATE routines SET mate = ?2, workspace = ?3 WHERE id = ?1",
                params![rid, new, to],
            );
            let what = if from == to {
                ("routine_rename", format!("{rid} → {new}"))
            } else {
                ("routine_workspace", format!("{rid} → {to}"))
            };
            Self::audit(inner, what.0, None, &what.1);
            if let Ok(routine) = load(&inner.db, &rid) {
                self.emit(StreamEvent::Routine { routine });
            }
        }
    }

    pub fn routines(&self) -> Result<Vec<RoutineView>> {
        self.routines_in(None)
    }

    pub fn routines_in(&self, workspace: Option<u32>) -> Result<Vec<RoutineView>> {
        let inner = self.lock();
        let mut stmt = inner.db.prepare(&format!(
            "SELECT {COLUMNS} FROM routines
             WHERE (?1 IS NULL OR workspace = ?1)
             ORDER BY mate, created_at"
        ))?;
        let rows = stmt.query_map([workspace], row_to_routine)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// What a routine's runs go to. A `stage` or `router` target has no mate;
    /// a `stage` must be in the workspace's crew map. Returns the mate name
    /// (empty with no mate) and the stage.
    fn check_target(
        &self,
        target: &str,
        mate: &str,
        stage: Option<&str>,
        workspace: u32,
    ) -> Result<(String, Option<String>)> {
        match target {
            "mate" => {
                let name = validate_name(mate).map_err(|e| CoreError::BadRequest(e.to_string()))?;
                Ok((name, None))
            }
            "router" => Ok((String::new(), None)),
            "stage" => {
                let stage = stage
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        CoreError::BadRequest("a stage target needs a `stage`".into())
                    })?;
                let inner = self.lock();
                let map = factory::crew_map(&inner.db, &inner.data_dir, workspace).map;
                if map.stage(stage).is_none() {
                    return Err(CoreError::BadRequest(format!(
                        "the crew map has no stage `{stage}`"
                    )));
                }
                Ok((String::new(), Some(stage.to_owned())))
            }
            other => Err(CoreError::BadRequest(format!(
                "`target` is mate, stage or router, not `{other}`"
            ))),
        }
    }

    fn check_routine(
        &self,
        name: String,
        profile: &str,
        schedule: &str,
        prompt: &str,
    ) -> Result<(String, When)> {
        self.profile_dir(profile)?;
        let sched = match super::gh_routines::parse_trigger(schedule) {
            Some(t) => When::Github(t.map_err(CoreError::BadRequest)?),
            None => When::Cron(parse_schedule(schedule)?),
        };
        if prompt.trim().is_empty() {
            return Err(CoreError::BadRequest("the routine needs a prompt".into()));
        }
        if prompt.len() > MAX_PROMPT {
            return Err(CoreError::BadRequest(format!(
                "keep the prompt under {MAX_PROMPT} characters; put details in the profile's memory"
            )));
        }
        Ok((name, sched))
    }

    pub fn create_routine(&self, req: CreateRoutine) -> Result<RoutineView> {
        let profile = req.profile.unwrap_or_else(|| "default".into());
        workspaces::check_n(req.workspace)?;
        let target = req.target.as_deref().unwrap_or("mate");
        let (mate, stage) =
            self.check_target(target, &req.mate, req.stage.as_deref(), req.workspace)?;
        let (mate, sched) = self.check_routine(mate, &profile, &req.schedule, &req.prompt)?;
        let enabled = req.enabled.unwrap_or(true);
        let title = title_of(req.title.as_deref())?;
        let now = now_ms();
        let id = new_id("r");
        let next = enabled.then(|| next_run(&sched, now)).flatten();
        let inner = self.lock();
        inner.db.execute(
            "INSERT INTO routines (id, mate, profile, schedule, prompt, enabled, created_at,
                                   next_run_at, workspace, title, target, stage)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                id,
                mate,
                profile,
                sched.to_string(),
                req.prompt.trim(),
                enabled,
                now,
                next,
                req.workspace,
                title,
                target,
                stage
            ],
        )?;
        Self::audit(
            &inner,
            "routine_create",
            None,
            &format!("{id} → {mate} ({sched})"),
        );
        let view = load(&inner.db, &id)?;
        self.emit(StreamEvent::Routine {
            routine: view.clone(),
        });
        Ok(view)
    }

    pub fn patch_routine(&self, id: &str, req: PatchRoutine) -> Result<RoutineView> {
        let cur = load(&self.lock().db, id)?;
        let mate = req.mate.unwrap_or(cur.mate);
        let profile = req.profile.unwrap_or(cur.profile);
        let workspace = req.workspace.unwrap_or(cur.workspace);
        let schedule = req.schedule.unwrap_or(cur.schedule);
        let prompt = req.prompt.unwrap_or(cur.prompt);
        let enabled = req.enabled.unwrap_or(cur.enabled);
        let title = match &req.title {
            Some(t) => title_of(Some(t))?,
            None => cur.title,
        };
        workspaces::check_n(workspace)?;
        let target = req.target.unwrap_or(cur.target);
        let stage = req.stage.or(cur.stage);
        let (mate, stage) = self.check_target(&target, &mate, stage.as_deref(), workspace)?;
        let (mate, sched) = self.check_routine(mate, &profile, &schedule, &prompt)?;
        let next = enabled.then(|| next_run(&sched, now_ms())).flatten();
        let inner = self.lock();
        inner.db.execute(
            "UPDATE routines SET mate = ?2, profile = ?3, workspace = ?4, schedule = ?5,
                                 prompt = ?6, enabled = ?7, next_run_at = ?8, title = ?9,
                                 target = ?10, stage = ?11
             WHERE id = ?1",
            params![
                id,
                mate,
                profile,
                workspace,
                sched.to_string(),
                prompt.trim(),
                enabled,
                next,
                title,
                target,
                stage
            ],
        )?;
        let view = load(&inner.db, id)?;
        self.emit(StreamEvent::Routine {
            routine: view.clone(),
        });
        Ok(view)
    }

    pub fn delete_routine(&self, id: &str) -> Result<()> {
        let inner = self.lock();
        load(&inner.db, id)?;
        inner
            .db
            .execute("DELETE FROM routines WHERE id = ?1", [id])?;
        Self::audit(&inner, "routine_delete", None, id);
        self.emit(StreamEvent::RoutineDeleted { id: id.to_owned() });
        Ok(())
    }

    /// Runs a routine now, whatever its schedule says. Returns it with the
    /// outcome in `last_result`.
    pub fn run_routine(&self, id: &str) -> Result<RoutineView> {
        let r = load(&self.lock().db, id)?;
        self.fire(&r, now_ms(), None);
        let view = load(&self.lock().db, id)?;
        Ok(view)
    }

    /// Fires every routine that is due and schedules its next run.
    pub fn tick_routines(&self, now: i64) {
        let due: Vec<RoutineView> = {
            let inner = self.lock();
            let mut stmt = match inner.db.prepare(&format!(
                "SELECT {COLUMNS} FROM routines
                 WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?1"
            )) {
                Ok(s) => s,
                Err(e) => {
                    tracing::error!("routines: {e}");
                    return;
                }
            };
            let rows = stmt.query_map([now], row_to_routine);
            match rows {
                Ok(rows) => rows.filter_map(|r| r.ok()).collect(),
                Err(_) => return,
            }
        };
        for r in due {
            let scheduled = r.next_run_at.unwrap_or(now);
            if now - scheduled > CATCH_UP_MS {
                self.record(
                    &r,
                    now,
                    None,
                    None,
                    "skipped: missed while the Mac was asleep or ttyld was off",
                );
            } else {
                self.fire(&r, now, None);
            }
            let next = parse_schedule(&r.schedule)
                .ok()
                .and_then(|s| next_run(&When::Cron(s), now));
            let inner = self.lock();
            let _ = inner.db.execute(
                "UPDATE routines SET next_run_at = ?2 WHERE id = ?1",
                params![r.id, next],
            );
            if let Ok(view) = load(&inner.db, &r.id) {
                self.emit(StreamEvent::Routine { routine: view });
            }
        }
    }

    /// Sends the routine's prompt to its mate, starting it if needed;
    /// `news` (what happened on GitHub) goes after the prompt.
    pub(super) fn fire(&self, r: &RoutineView, now: i64, news: Option<&str>) {
        let runs_today: u32 = {
            let inner = self.lock();
            inner
                .db
                .query_row(
                    "SELECT COUNT(*) FROM routine_runs
                     WHERE profile = ?1 AND at >= ?2 AND outcome = 'sent'",
                    params![r.profile, local_day_start_ms(now)],
                    |row| row.get(0),
                )
                .unwrap_or(0)
        };
        if runs_today >= ROUTINES_PER_DAY {
            self.record(
                r,
                now,
                None,
                None,
                &format!(
                    "skipped: {ROUTINES_PER_DAY} routine runs today in `{}`",
                    r.profile
                ),
            );
            return;
        }
        match r.target.as_str() {
            "stage" => return self.fire_in_stage(r, now, news),
            "router" => return self.fire_in_router(r, now, news),
            _ => {}
        }
        let existing = {
            let inner = self.lock();
            by_name(&inner, &r.mate, Some(r.workspace)).map(|l| l.rec.id.clone())
        };
        let id = match existing {
            Some(id) => id,
            None => match self.create(CreateMate {
                profile: Some(r.profile.clone()),
                name: Some(r.mate.clone()),
                workspace: Some(r.workspace),
                ..Default::default()
            }) {
                Ok(v) => v.id,
                Err(e) => {
                    self.record(r, now, None, None, &format!("skipped: {e}"));
                    return;
                }
            },
        };
        let sent = {
            let mut inner = self.lock();
            self.deliver(
                &mut inner,
                &id,
                EventKind::Routine,
                &match news {
                    Some(n) => format!("{}\n\n{n}", r.prompt),
                    None => r.prompt.clone(),
                },
                &[],
                None,
                None,
                Some(About::Routine(r.id.clone())),
                IntoSession::Current,
                None,
                now,
            )
        };
        match sent {
            Ok(msg) => self.record(r, now, Some(&id), Some(&msg.id), "sent"),
            Err(e) => self.record(r, now, Some(&id), None, &format!("failed: {e}")),
        }
    }

    /// The routine's prompt as a new run in its stage's queue, sent by the
    /// router; a free mate of the stage's role takes it.
    fn fire_in_stage(&self, r: &RoutineView, now: i64, news: Option<&str>) {
        let task = match news {
            Some(n) => format!("{}\n\n{n}", r.prompt),
            None => r.prompt.clone(),
        };
        let stage = r.stage.clone().unwrap_or_default();
        let outcome = {
            let mut inner = self.lock();
            if !factory::crew_on(&inner.db, r.workspace) {
                "skipped: Crew is off in this workspace".to_owned()
            } else {
                match self.queue_in_stage(&mut inner, r.workspace, &stage, &task) {
                    Some(_) => "sent".to_owned(),
                    None => format!("skipped: the crew map has no stage `{stage}`"),
                }
            }
        };
        if outcome == "sent" {
            self.drain_queues();
        }
        self.record(r, now, None, None, &outcome);
    }

    /// The routine's prompt as a line in the workspace's router chat.
    fn fire_in_router(&self, r: &RoutineView, now: i64, news: Option<&str>) {
        let text = match news {
            Some(n) => format!("{}\n\n{n}", r.prompt),
            None => r.prompt.clone(),
        };
        let on = {
            let inner = self.lock();
            let on = factory::crew_on(&inner.db, r.workspace);
            if on {
                router_chat::post_text(&inner.db, r.workspace, &text, now);
            }
            on
        };
        if !on {
            self.record(r, now, None, None, "skipped: Crew is off in this workspace");
            return;
        }
        self.flush_router_chat();
        self.record(r, now, None, None, "sent");
    }

    fn record(
        &self,
        r: &RoutineView,
        now: i64,
        mate_id: Option<&str>,
        msg_id: Option<&str>,
        outcome: &str,
    ) {
        let inner = self.lock();
        let _ = inner.db.execute(
            "INSERT INTO routine_runs (id, routine_id, profile, at, mate_id, msg_id, outcome)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![new_id("rr"), r.id, r.profile, now, mate_id, msg_id, outcome],
        );
        let _ = inner.db.execute(
            "UPDATE routines SET last_run_at = ?2, last_result = ?3 WHERE id = ?1",
            params![r.id, now, outcome],
        );
        Self::audit(
            &inner,
            "routine_run",
            mate_id,
            &format!("{} → {}: {outcome}", r.id, r.mate),
        );
        if let Ok(view) = load(&inner.db, &r.id) {
            self.emit(StreamEvent::Routine { routine: view });
        }
    }
}
