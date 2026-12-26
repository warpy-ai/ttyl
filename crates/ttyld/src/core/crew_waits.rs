//! Waiting: a claimed task that can't go on until something outside its mate
//! happens. The owner answers, a pull request merges, required CI ends,
//! other tasks end, or a set time comes.
//!
//! A waiting claim stays `claimed`, with its epoch and its session, so the
//! fences, handoffs and `complete` go on working. It no longer holds its
//! mate, which is free to take other work meanwhile, and it doesn't lapse.
//! When the wait ends the news goes into the claim's own session, and the
//! mate moves there once its turn ends ([`Core::switch_due`]). With that mate
//! gone, the task goes back to its stage queue with the news in its context.
//!
//! Waits start by themselves: `set_status blocked` or a reply with options
//! waits on the owner, `request_merge` on the merge, and a review handoff
//! held for required CI on that CI. The `wait` tool covers tasks and time.

use rusqlite::{params, Connection, OptionalExtension};

use super::crew::Stage;
use super::crew_claims::{self, Lost, LAPSED, LEASE_MS};
use super::crew_queue::REWORK;
use super::factory::{self, Handing};
use super::{
    crew_events, crew_review_ci, crew_tasks, now_ms, router_chat, sessions, truncate, wrap_up,
    ChannelState, Core, Inner, Live, Status,
};

pub(super) const OWNER: &str = "owner";
pub(super) const MERGE: &str = "merge";
pub(super) const CI: &str = "ci";
pub(super) const TASKS: &str = "tasks";
pub(super) const TIME: &str = "time";

const MINUTE_MS: i64 = 60_000;
/// The longest a wait on tasks or time runs before the mate hears of it
/// anyway, so tasks that wait on each other can't sleep forever.
const MAX_WAIT_MIN: u32 = 24 * 60;

/// A claim, with what it waits on if it does.
struct Claim {
    id: String,
    ws: u32,
    run: String,
    stage: String,
    role: String,
    mate: String,
    epoch: i64,
    session: Option<String>,
    task: String,
    task_id: Option<String>,
    kind: Option<String>,
    note: String,
    since: i64,
    until: Option<i64>,
    needs: Vec<String>,
}

fn claims(db: &Connection, mate: Option<&str>, run: Option<&str>) -> Vec<Claim> {
    db.prepare(
        "SELECT id, workspace, run, stage, role, mate_id, epoch, session_id, task, task_id,
                wait_kind, COALESCE(wait_note, ''), COALESCE(wait_since, 0), wait_until,
                COALESCE(wait_needs, '[]')
         FROM crew_claims
         WHERE state = 'claimed' AND (?1 IS NULL OR mate_id = ?1) AND (?2 IS NULL OR run = ?2)
         ORDER BY claimed_at, rowid",
    )
    .and_then(|mut s| {
        s.query_map(params![mate, run], |r| {
            Ok(Claim {
                id: r.get(0)?,
                ws: r.get(1)?,
                run: r.get(2)?,
                stage: r.get(3)?,
                role: r.get(4)?,
                mate: r.get(5)?,
                epoch: r.get(6)?,
                session: r.get(7)?,
                task: r.get(8)?,
                task_id: r.get(9)?,
                kind: r.get(10)?,
                note: r.get(11)?,
                since: r.get(12)?,
                until: r.get(13)?,
                needs: serde_json::from_str(&r.get::<_, String>(14)?).unwrap_or_default(),
            })
        })
        .map(|rows| rows.flatten().collect())
    })
    .unwrap_or_default()
}

/// The claim `mate` works on in the session it is in, waiting or not.
fn current(db: &Connection, mate: &str) -> Option<Claim> {
    let (epoch, run, _) = crew_claims::held(db, mate)?;
    claims(db, Some(mate), Some(&run))
        .into_iter()
        .find(|c| c.epoch == epoch)
}

/// Whether `mate` has a claim that waits.
fn has_parked(db: &Connection, mate: &str) -> bool {
    claims(db, Some(mate), None)
        .iter()
        .any(|c| c.kind.is_some())
}

/// Whether `mate` has a claim that waits on `run`. It takes no second task
/// there: both would share the run's session.
pub(super) fn parked_on(db: &Connection, mate: &str, run: &str) -> bool {
    claims(db, Some(mate), Some(run))
        .iter()
        .any(|c| c.kind.is_some())
}

fn park(db: &Connection, c: &Claim, kind: &str, note: &str, until: Option<i64>, needs: &[String]) {
    let _ = db.execute(
        "UPDATE crew_claims SET wait_kind = ?2, wait_note = ?3, wait_until = ?4, wait_needs = ?5,
                wait_since = CASE WHEN wait_kind IS ?2 THEN wait_since ELSE ?6 END,
                lease_until = ?7
         WHERE id = ?1 AND state = 'claimed'",
        params![
            c.id,
            kind,
            truncate(note.trim(), 300),
            until,
            serde_json::to_string(needs).unwrap_or_else(|_| "[]".into()),
            now_ms(),
            now_ms() + LEASE_MS
        ],
    );
    if c.kind.as_deref() != Some(kind) {
        crew_events::record(
            db,
            c.ws,
            "wait",
            Some(&c.mate),
            Some(&c.run),
            &format!("{} waits on {}: {note}", c.stage, words(kind)),
        );
    }
}

/// `c` is being worked on again, with a fresh lease.
fn clear(db: &Connection, c: &Claim, why: &str) {
    let now = now_ms();
    let _ = db.execute(
        "UPDATE crew_claims SET wait_kind = NULL, wait_note = NULL, wait_since = NULL,
                wait_until = NULL, wait_needs = NULL, renewed_at = ?2, lease_until = ?3
         WHERE id = ?1",
        params![c.id, now, now + LEASE_MS],
    );
    if c.kind.is_some() {
        crew_events::record(
            db,
            c.ws,
            "wait_over",
            Some(&c.mate),
            Some(&c.run),
            &format!("{}: {why}", c.stage),
        );
    }
}

/// What a wait of `kind` is on, for the log.
fn words(kind: &str) -> &'static str {
    match kind {
        OWNER => "the owner",
        MERGE => "a merge",
        CI => "required CI",
        TASKS => "other tasks",
        _ => "a set time",
    }
}

/// Whether the owner's last word to the mate is older than its `blocked`.
fn blocked(l: &Live) -> bool {
    matches!(l.reported, Some((ChannelState::Blocked, at))
        if l.last_user_msg_at.is_none_or(|u| u <= at))
}

pub(super) fn open_merges(db: &Connection, mate: &str, run: Option<&str>) -> bool {
    db.query_row(
        "SELECT EXISTS (SELECT 1 FROM merges WHERE mate_id = ?1 AND state IN ('open', 'merging')
                          AND (?2 IS NULL OR run = ?2))",
        params![mate, run],
        |r| r.get(0),
    )
    .unwrap_or(false)
}

/// Whether `mate` holds any task, one that waits on something included.
pub(super) fn holds_any(db: &Connection, mate: &str) -> bool {
    db.query_row(
        "SELECT EXISTS (SELECT 1 FROM crew_claims WHERE mate_id = ?1 AND state = 'claimed')",
        [mate],
        |r| r.get(0),
    )
    .unwrap_or(true)
}

/// Whether the last merge card of `mate` on `run` ended in a merge.
fn merged(db: &Connection, mate: &str, run: &str) -> bool {
    db.query_row(
        "SELECT state = 'merged' FROM merges WHERE mate_id = ?1 AND run = ?2
         ORDER BY COALESCE(resolved_at, created_at) DESC, rowid DESC LIMIT 1",
        params![mate, run],
        |r| r.get(0),
    )
    .unwrap_or(false)
}

/// Whether mate `l` can take work, as far as its status goes: idle, or
/// showing `ask` only for a merge card or a task that waits on the owner. A
/// permission prompt or a terminal dialog stops its turn midway, so a mate
/// with one is busy.
pub(super) fn idle(inner: &Inner, l: &Live) -> bool {
    if l.closing || inner.is_mate_budget_paused(l) {
        return false;
    }
    match l.derived.status {
        Status::Waiting => true,
        Status::Ask => {
            let id = &l.rec.id;
            let prompts: bool = inner
                .db
                .query_row(
                    "SELECT EXISTS (SELECT 1 FROM approvals
                                    WHERE mate_id = ?1 AND resolved_at IS NULL)",
                    [id],
                    |r| r.get(0),
                )
                .unwrap_or(true);
            !prompts
                && l.ever_connected
                && !sessions::mid_turn(inner, l)
                && !super::sleep::pending(inner, id, now_ms())
                && if blocked(l) {
                    has_parked(&inner.db, id)
                } else {
                    open_merges(&inner.db, id, None)
                }
        }
        _ => false,
    }
}

/// Whether mate `l` is done with all it was given: no turn, subagent, helper
/// or background command of its runs, and nothing waits for it.
pub(super) fn at_rest(inner: &Inner, l: &Live) -> bool {
    l.derived.status == Status::Waiting
        && idle(inner, l)
        && !sessions::mid_turn(inner, l)
        && l.busy.is_none()
        && l.background.is_empty()
        && !l
            .subagents
            .iter()
            .any(|s| s.agent.status == ttyl_api::api::SubagentStatus::Running)
        && !inner.live.values().any(|h| {
            h.rec.is_helper()
                && h.rec.parent.as_deref() == Some(l.rec.id.as_str())
                && !h.closing
                && h.derived.status != Status::Waiting
        })
}

/// The mate reported `state`: `blocked` parks the task it is on until the
/// owner answers, `working` takes that back.
pub(super) fn on_status(inner: &Inner, mate: &str, state: ChannelState, note: &str) {
    let db = &inner.db;
    match state {
        ChannelState::Blocked => {
            if let Some(c) = current(db, mate).or_else(|| retake(inner, mate)) {
                park(db, &c, OWNER, note, None, &[]);
            }
        }
        ChannelState::Working => {
            if let Some(c) = current(db, mate).filter(|c| c.kind.as_deref() == Some(OWNER)) {
                clear(db, &c, "its mate went on");
            }
        }
        _ => {}
    }
}

/// The mate says it is blocked on a task it lost for sitting idle, which
/// still waits in the queue: it gets the task back, so the question and the
/// answer stay with the mate that asked.
fn retake(inner: &Inner, mate: &str) -> Option<Claim> {
    let db = &inner.db;
    let session = wrap_up::current_session(db, mate).ok().flatten()?;
    let (ws, run, stage, state, reason): (u32, String, String, String, Option<String>) = db
        .query_row(
            "SELECT workspace, run, stage, state, reason FROM crew_claims
             WHERE mate_id = ?1 AND session_id = ?2 ORDER BY claimed_at DESC, rowid DESC LIMIT 1",
            params![mate, session],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()
        .ok()
        .flatten()?;
    if state != "canceled" || reason.as_deref() != Some(LAPSED) {
        return None;
    }
    let (row, role, h, task_id): (String, String, Handing, Option<String>) = db
        .query_row(
            "SELECT id, role, from_id, from_label, task, context, handed_at, task_id
             FROM crew_queue WHERE workspace = ?1 AND run = ?2 AND stage = ?3 AND avoid_id = ?4
             ORDER BY enqueued_at DESC LIMIT 1",
            params![ws, run, stage, mate],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    Handing {
                        workspace: ws,
                        run: run.clone(),
                        from: r.get(2)?,
                        from_label: r.get(3)?,
                        task: r.get(4)?,
                        context: r.get(5)?,
                        at: r.get(6)?,
                    },
                    r.get(7)?,
                ))
            },
        )
        .optional()
        .ok()
        .flatten()?;
    let epoch = crew_claims::write(db, &h, &stage, &role, mate, task_id.as_deref())?;
    let _ = db.execute("DELETE FROM crew_queue WHERE id = ?1", [&row]);
    crew_claims::bind_session(db, mate, &run);
    if let Some(l) = inner.live.get(mate) {
        l.send(super::DaemonFrame::Claim { epoch });
    }
    claims(db, Some(mate), Some(&run))
        .into_iter()
        .find(|c| c.epoch == epoch)
}

/// The mate asked the owner something with options: its task waits for the
/// answer.
pub(super) fn asked(db: &Connection, mate: &str, text: &str) {
    if let Some(c) = current(db, mate) {
        park(db, &c, OWNER, &factory::first_line(text), None, &[]);
    }
}

/// Whether the task `mate` is on waits for the owner and no card asks yet:
/// then its reply is the question.
pub(super) fn wants_card(db: &Connection, mate: &str) -> bool {
    current(db, mate).is_some_and(|c| {
        c.kind.as_deref() == Some(OWNER) && !router_chat::has_open_ask(db, mate, &c.run)
    })
}

/// The session `mate` works on `run` in.
pub(super) fn session_of(db: &Connection, mate: &str, run: &str) -> Option<String> {
    db.query_row(
        "SELECT id FROM sessions WHERE mate_id = ?1 AND run_id = ?2",
        params![mate, run],
        |r| r.get(0),
    )
    .optional()
    .ok()
    .flatten()
}

/// The owner wrote to `mate` in `session`: that answers the task there that
/// waits on them, and its card.
pub(super) fn answered(db: &Connection, mate: &str, session: Option<&str>, text: &str) {
    for c in claims(db, Some(mate), None) {
        if c.kind.as_deref() == Some(OWNER) && c.session.as_deref() == session {
            clear(db, &c, "the owner answered");
            router_chat::answer_asks_of(db, mate, &c.run, text);
        }
    }
}

/// Something happened on `run` that its mate is told about in its session:
/// a wait of `kind` there is over.
pub(super) fn told(db: &Connection, mate: &str, run: &str, kinds: &[&str], why: &str) {
    for c in claims(db, Some(mate), Some(run)) {
        if c.kind.as_deref().is_some_and(|k| kinds.contains(&k)) {
            clear(db, &c, why);
        }
    }
}

/// The review handoff of claim `id` waits on required CI.
pub(super) fn on_ci(db: &Connection, id: &str) {
    for c in claims(db, None, None).into_iter().filter(|c| c.id == id) {
        park(db, &c, CI, "required checks of its pull request", None, &[]);
    }
}

/// Moves the queued work of a stage the map changed since: to the stage's
/// role now, or, when the stage is gone, to the map's first stage, whose mate
/// decides where it goes. A map that doesn't parse changes nothing.
pub(super) fn follow_map(inner: &Inner) {
    let db = &inner.db;
    type Row = (String, u32, String, String, String, Option<String>);
    let rows: Vec<Row> = db
        .prepare("SELECT id, workspace, stage, role, run, task_id FROM crew_queue")
        .and_then(|mut s| {
            s.query_map([], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            })
            .map(|rows| rows.flatten().collect())
        })
        .unwrap_or_default();
    let mut maps: std::collections::HashMap<u32, super::crew::Loaded> = Default::default();
    for (id, n, stage, role, run, task) in rows {
        let loaded = maps
            .entry(n)
            .or_insert_with(|| factory::crew_map(db, &inner.data_dir, n));
        if loaded.error.is_some() || !factory::crew_on(db, n) {
            continue;
        }
        let Some(now) = loaded.map.stage(&stage).or(loaded.map.stages.first()) else {
            continue;
        };
        if now.name == stage && now.role == role {
            continue;
        }
        let why = format!("the crew map changed: {stage} ({role})");
        restage(db, n, &id, task.as_deref(), &run, now, &why);
    }
}

/// Queue row `row` waits in `stage` from now on.
pub(super) fn restage(
    db: &Connection,
    n: u32,
    row: &str,
    task: Option<&str>,
    run: &str,
    stage: &Stage,
    why: &str,
) {
    let _ = db.execute(
        "UPDATE crew_queue SET stage = ?2, role = ?3, prefer_until = 0 WHERE id = ?1",
        params![row, stage.name, stage.role],
    );
    if let Some(task) = task {
        let _ = db.execute(
            "UPDATE crew_tasks SET stage = ?2, role = ?3 WHERE id = ?1",
            params![task, stage.name, stage.role],
        );
    }
    crew_events::record(
        db,
        n,
        "restage",
        None,
        Some(run),
        &format!("{why} is now {} ({})", stage.name, stage.role),
    );
}

/// The wait on `needs`, once they all ended: what became of each.
fn outcome(db: &Connection, needs: &[String]) -> (bool, String) {
    let mut open = false;
    let lines: Vec<String> = needs
        .iter()
        .map(|id| {
            let row: Option<(String, String, String, Option<String>)> = db
                .query_row(
                    "SELECT t.state, t.stage, t.task,
                            (SELECT c.reason FROM crew_claims c WHERE c.task_id = t.id
                               AND c.state IN ('completed', 'failed')
                             ORDER BY c.ended_at DESC, c.rowid DESC LIMIT 1)
                     FROM crew_tasks t WHERE t.id = ?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .optional()
                .ok()
                .flatten();
            let Some((state, stage, task, note)) = row else {
                return format!("- {id}: gone");
            };
            open |= matches!(state.as_str(), "waiting" | "ready" | "claimed");
            let note = note
                .filter(|n| !matches!(n.trim(), "" | "completed"))
                .map(|n| format!(": {}", truncate(&n, 200)))
                .unwrap_or_default();
            format!(
                "- {id} ({stage}) {state}, {}{note}",
                truncate(&factory::first_line(&task), 80)
            )
        })
        .collect();
    (open, lines.join("\n"))
}

impl Core {
    /// The `wait` tool: the task the mate is on waits for `needs` to end, or
    /// for `minutes`, whichever comes first.
    pub(super) fn on_wait(
        inner: &Inner,
        mate: &str,
        needs: &[String],
        minutes: Option<u32>,
        note: Option<&str>,
        epoch: Option<i64>,
    ) -> Result<String, String> {
        let db = &inner.db;
        let run = factory::current_run(inner, mate);
        crew_claims::fence(db, mate, run.as_deref(), epoch, "wait")?;
        if needs.is_empty() && minutes.is_none() {
            return Err("say what to wait for: `needs` (task ids), `minutes`, or both".into());
        }
        let Some(c) = current(db, mate) else {
            return Err(
                "you hold no task to wait on. A handoff ends yours: pass `keep: true` \
                        with it when you go on once that work is done"
                    .into(),
            );
        };
        crew_tasks::check_needs(db, c.ws, needs)?;
        if c.task_id.as_ref().is_some_and(|t| needs.contains(t)) {
            return Err("that's your own task: it can't wait on itself".into());
        }
        if !needs.is_empty() {
            let (open, lines) = outcome(db, needs);
            if !open {
                return Ok(format!("Nothing to wait for, go on. They ended:\n{lines}"));
            }
            crew_tasks::raise_needed(db, needs);
        }
        let minutes = minutes.unwrap_or(MAX_WAIT_MIN).clamp(1, MAX_WAIT_MIN);
        let kind = if needs.is_empty() { TIME } else { TASKS };
        let note = note.map(str::trim).filter(|n| !n.is_empty());
        let note = note.map_or_else(|| needs.join(", "), str::to_owned);
        let until = now_ms() + i64::from(minutes) * MINUTE_MS;
        park(db, &c, kind, &note, Some(until), needs);
        Ok(format!(
            "Your task waits{}, {minutes} min at most. End your turn: ttyl messages you here \
             when it's over, and may give you other work until then.",
            if needs.is_empty() {
                ""
            } else {
                " for those tasks"
            }
        ))
    }

    /// Run from the tick: starts the waits nothing reported, ends the ones
    /// that are over, and puts a card in the Captain's chat for each task
    /// that waits on the owner without one.
    pub(super) fn tick_waits(&self, now: i64) {
        let mut inner = self.lock();
        for c in claims(&inner.db, None, None) {
            let live = inner.live.get(&c.mate).filter(|l| !l.closing);
            let settled = live.is_none_or(|l| {
                !sessions::mid_turn(&inner, l) && !super::sleep::pending(&inner, &c.mate, now)
            });
            match c.kind.as_deref() {
                None => {
                    if live.is_none() || !settled {
                        continue;
                    }
                    let here = crew_claims::in_session(&inner.db, &c.mate, c.session.as_deref());
                    if crew_review_ci::pending(&inner.db, &c.id) {
                        on_ci(&inner.db, &c.id);
                    } else if open_merges(&inner.db, &c.mate, Some(&c.run)) {
                        park(&inner.db, &c, MERGE, "its merge card", None, &[]);
                    } else if here && live.is_some_and(blocked) {
                        let note = live.and_then(|l| l.reported_note.clone());
                        park(&inner.db, &c, OWNER, &note.unwrap_or_default(), None, &[]);
                    }
                }
                Some(OWNER) if settled => self.post_question(&inner, &c, now),
                Some(MERGE) if !open_merges(&inner.db, &c.mate, Some(&c.run)) => {
                    // With its mate gone, merged work has nobody to tell.
                    if live.is_none() && merged(&inner.db, &c.mate, &c.run) {
                        crew_claims::complete_claim(&inner.db, &c.id, "merged");
                    } else {
                        self.resume(&mut inner, &c, "Its merge card is settled.");
                    }
                }
                Some(TASKS) => {
                    let (open, lines) = outcome(&inner.db, &c.needs);
                    if !open {
                        let text = format!("The tasks you waited for ended:\n{lines}");
                        self.resume(&mut inner, &c, &text);
                    } else if c.until.is_some_and(|t| now >= t) {
                        let text = format!(
                            "The time you gave these tasks is up:\n{lines}\nGo on without them, \
                             or `wait` again."
                        );
                        self.resume(&mut inner, &c, &text);
                    }
                }
                Some(TIME) if c.until.is_some_and(|t| now >= t) => {
                    let text = match c.note.as_str() {
                        "" => "The time you set is up.".to_owned(),
                        note => format!("The time you set is up: {note}"),
                    };
                    self.resume(&mut inner, &c, &text);
                }
                _ => {}
            }
        }
        follow_map(&inner);
    }

    /// The card for a task that waits on the owner: what its mate last said
    /// there, else the note it blocked with.
    fn post_question(&self, inner: &Inner, c: &Claim, now: i64) {
        let db = &inner.db;
        if router_chat::has_open_ask(db, &c.mate, &c.run) {
            return;
        }
        let label = inner
            .live
            .get(&c.mate)
            .map_or_else(|| c.mate.clone(), Live::label);
        let said: Option<(String, String, i64)> = db
            .query_row(
                "SELECT id, text, created_at FROM messages
                 WHERE session_id = ?1 AND role = 'mate' AND kind = 'chat'
                   AND created_at >= (SELECT COALESCE(MAX(delivered_at), 0) FROM messages
                                      WHERE session_id = ?1 AND role = 'user')
                 ORDER BY seq DESC LIMIT 1",
                [&c.session],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .ok()
            .flatten();
        let (id, text, at) = said.unwrap_or_else(|| {
            let text = match c.note.as_str() {
                "" => format!(
                    "Blocked on: {}",
                    truncate(&factory::first_line(&c.task), 200)
                ),
                note => note.to_owned(),
            };
            (format!("{}_{}", c.id, c.since), text, now)
        });
        router_chat::post_question(db, c.ws, &c.mate, &c.run, &label, &id, &text, at);
    }

    /// The wait of `c` is over: its mate gets `text` in the task's session.
    fn resume(&self, inner: &mut Inner, c: &Claim, text: &str) {
        clear(&inner.db, c, &factory::first_line(text));
        if inner.live.get(&c.mate).is_some_and(|l| !l.closing) {
            let text = format!(
                "{text}\n\nGo on with: {}",
                truncate(&factory::first_line(&c.task), 200)
            );
            self.tell(inner, &c.mate, &text, Some(&c.run));
            return;
        }
        let _ = inner.db.execute(
            "UPDATE crew_claims SET context = TRIM(COALESCE(context, '') || char(10) || char(10) || ?2)
             WHERE id = ?1",
            params![c.id, text],
        );
        let lost = Lost {
            id: &c.id,
            ws: c.ws,
            run: &c.run,
            stage: &c.stage,
            role: &c.role,
            mate: &c.mate,
            epoch: c.epoch,
            is_live: false,
        };
        self.lose_claim(
            inner,
            &lost,
            "its mate is gone and its wait is over",
            REWORK,
            now_ms(),
        );
    }

    /// Required CI failed on the review handoff of claim `id`.
    pub(super) fn ci_failed(&self, inner: &mut Inner, id: &str, summary: &str) {
        let parked = claims(&inner.db, None, None)
            .into_iter()
            .find(|c| c.id == id && c.kind.as_deref() == Some(CI));
        if let Some(c) = parked {
            let text = format!(
                "Required CI failed, so your review handoff is on hold: {summary}\nFix it and \
                 push; ttyl checks again and hands it on once it's green."
            );
            self.resume(inner, &c, &text);
        }
    }

    /// The owner answered a question about `run` whose mate is gone: the task
    /// goes back to its queue with the answer. Returns whether it did.
    pub(super) fn answer_for_gone(
        &self,
        inner: &mut Inner,
        mate: &str,
        run: &str,
        text: &str,
    ) -> bool {
        let parked = claims(&inner.db, Some(mate), Some(run))
            .into_iter()
            .find(|c| c.kind.as_deref() == Some(OWNER));
        let Some(c) = parked else { return false };
        let text = format!("It asked: {}\nThe owner answered: {text}", c.note);
        self.resume(inner, &c, &text);
        true
    }
}
