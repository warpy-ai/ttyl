//! The Captain's rules inside the crew's bounds (docs/CREW-STEERING.md):
//! when it changes a mate on its own, each a switch on the bounds.
//!
//! - `raise_on_bounce`: a mate that takes a bounced run again gets one
//!   effort step up, up to the range's top.
//! - `switch_on_cap`: a mate its own daily budget would hold moves to the
//!   closest allowed model of another agent instead, and back when the
//!   budget resets.
//! - `lower_on_easy`: a triage or answer stage starts at the range's
//!   bottom, and the effort goes back after it.
//! - `ask_before_auto`: a mate moved off Auto asks the owner, as itself, to
//!   allow it for its run. Allowed, it keeps Auto until the run ends.
//!
//! None applies to a pinned mate, and an agent that takes no effort ignores
//! the effort rules. The owner takes any change back from its line, which
//! pins the mate.

use ttyl_api::api::{Bounds, RouterAsked, RouterChatMessage, RouterSteer};

use super::bounds::{current, effort_rank, mode_label, nearest_model, Why};
use super::steer::{Settings, OWNER};
use super::*;

/// Stage names `lower_on_easy` counts as easy.
const EASY: [&str; 2] = ["triage", "answer"];

pub(super) fn easy(stage: &str) -> bool {
    let stage = stage.to_lowercase();
    EASY.iter().any(|e| stage.contains(e))
}

/// Marks `cause` as acted on; `false` when it already was.
fn first_time(db: &Connection, cause: &str, mate_id: &str) -> bool {
    db.execute(
        "INSERT OR IGNORE INTO captain_steers (cause, mate_id, at) VALUES (?1, ?2, ?3)",
        params![cause, mate_id, now_ms()],
    )
    .is_ok_and(|n| n > 0)
}

/// Whether the owner allowed mate `mate_id` Auto for `run`.
pub(super) fn auto_allowed(db: &Connection, mate_id: &str, run: &str) -> bool {
    let Ok(mut stmt) = db.prepare(
        "SELECT answer, options FROM router_chat
         WHERE ask_mate = ?1 AND kind = 'ask' AND run = ?2 AND state = 'answered'
           AND steer IS NOT NULL",
    ) else {
        return false;
    };
    stmt.query_map(params![mate_id, run], |r| {
        Ok((
            r.get::<_, Option<String>>(0)?,
            r.get::<_, Option<String>>(1)?,
        ))
    })
    .map(|rows| {
        rows.flatten().any(|(answer, options)| {
            let options: Vec<String> = options
                .and_then(|o| serde_json::from_str(&o).ok())
                .unwrap_or_default();
            answer.is_some() && options.first() == answer.as_ref()
        })
    })
    .unwrap_or(false)
}

/// A change back to (or on to) `raw` for `field`.
fn settings_of(field: &str, raw: &str) -> Settings {
    let value = (!raw.is_empty()).then(|| raw.to_owned());
    match field {
        "model" => Settings {
            model: Some(value),
            ..Default::default()
        },
        "effort" => Settings {
            effort: Some(value),
            ..Default::default()
        },
        _ => Settings {
            mode: Some(PermissionMode::parse(raw)),
            ..Default::default()
        },
    }
}

/// `rec`'s `field` as a `steer` line has it.
fn raw_of(rec: &Record, field: &str) -> String {
    match field {
        "model" => rec.model.clone().unwrap_or_default(),
        "effort" => rec.effort.clone().unwrap_or_default(),
        _ => rec.permission_mode.as_str().into(),
    }
}

/// One effort step above `effort`, at most `max`. The model's own default
/// counts as high.
fn step_up(effort: Option<&str>, max: &str) -> Option<String> {
    let at = effort_rank(effort.unwrap_or("high"))?;
    let to = (at + 1).min(effort_rank(max)?);
    (to > at).then(|| EFFORT_LEVELS[to].to_owned())
}

fn times(n: usize) -> String {
    match n {
        0 | 1 => "once".into(),
        2 => "twice".into(),
        n => format!("{n} times"),
    }
}

impl Core {
    /// `ask_before_auto`: mate `id` was just moved off Auto while it holds
    /// `run`. It asks the owner, once per run, to allow Auto for the run.
    pub(super) fn ask_for_auto(&self, inner: &mut Inner, id: &str, n: u32, run: &str) {
        if !first_time(&inner.db, &format!("auto:{id}:{run}"), id) {
            return;
        }
        let l = &inner.live[id];
        let tag = live_talks::run_tag(&inner.db, run);
        let options = [format!("Allow for {tag}"), "Not now".to_owned()];
        let text = format!(
            "I need Auto for {tag}. The crew's bounds stop at {}.",
            mode_label(l.rec.permission_mode)
        );
        let steer = RouterSteer {
            field: "permission_mode".into(),
            from: l.rec.permission_mode.as_str().into(),
            to: PermissionMode::Auto.as_str().into(),
            timer: false,
            until: None,
        };
        if let Err(e) =
            router_chat::post_steer_ask(&inner.db, n, id, &l.label(), run, &text, &options, &steer)
        {
            tracing::warn!("couldn't post {id}'s ask for Auto: {e}");
        }
    }

    /// The effort rules for the claim mate `id` holds on `stage` of `run`.
    pub(super) fn steer_by_rules(
        &self,
        inner: &mut Inner,
        id: &str,
        b: &Bounds,
        run: &str,
        stage: &str,
    ) {
        if !crate::agents::agent_of(inner.live[id].rec.model.as_deref()).effort {
            return;
        }
        if b.rules.raise_on_bounce {
            self.raise_on_bounce(inner, id, b, run, stage);
        }
        if b.rules.lower_on_easy && easy(stage) {
            self.lower_on_easy(inner, id, b, run, stage);
        }
    }

    /// `raise_on_bounce`: `run` came back to `stage` since a mate last took
    /// it there. One step up, once per bounce.
    fn raise_on_bounce(&self, inner: &mut Inner, id: &str, b: &Bounds, run: &str, stage: &str) {
        let bounces: Vec<String> = inner
            .db
            .prepare(
                "SELECT id FROM router_chat WHERE run = ?1 AND kind = 'bounce' AND to_label = ?2
                 ORDER BY created_at, rowid",
            )
            .and_then(|mut stmt| {
                stmt.query_map(params![run, stage], |r| r.get(0))?
                    .collect::<rusqlite::Result<_>>()
            })
            .unwrap_or_default();
        let fresh = bounces
            .iter()
            .filter(|line| first_time(&inner.db, &format!("bounce:{line}"), id))
            .count();
        if fresh == 0 {
            return;
        }
        let Some(to) = step_up(inner.live[id].rec.effort.as_deref(), &b.effort_max) else {
            return;
        };
        let tag = live_talks::run_tag(&inner.db, run);
        let bounced = times(bounces.len());
        let why = Why::new(
            format!("{tag} bounced back {bounced}: one effort step up, inside the bounds."),
            format!("bounced {bounced}"),
        );
        let s = Settings {
            effort: Some(Some(to)),
            ..Default::default()
        };
        if let Err(e) = self.captain_steer(inner, id, s, why) {
            tracing::warn!("the Captain couldn't raise {id}'s effort: {e}");
        }
    }

    /// `lower_on_easy`: an easy stage starts at the range's bottom, once per
    /// claim. Its effort goes back after the stage ([`Core::end_easy`]).
    fn lower_on_easy(&self, inner: &mut Inner, id: &str, b: &Bounds, run: &str, stage: &str) {
        if !first_time(&inner.db, &format!("easy:{id}:{run}:{stage}"), id) {
            return;
        }
        if inner.live[id].rec.effort.as_deref() == Some(b.effort_min.as_str()) {
            return;
        }
        let tag = live_talks::run_tag(&inner.db, run);
        let mut why = Why::new(
            format!("{tag} is at {stage}, an easy stage: it starts at the low end of the bounds."),
            format!("{stage} is easy"),
        );
        why.timer = true;
        let s = Settings {
            effort: Some(Some(b.effort_min.clone())),
            ..Default::default()
        };
        if let Err(e) = self.captain_steer(inner, id, s, why) {
            tracing::warn!("the Captain couldn't lower {id}'s effort: {e}");
        }
    }

    /// Mate `id` is past an easy stage: an effort `lower_on_easy` set goes
    /// back, unless someone changed it since.
    pub(super) fn end_easy(&self, inner: &mut Inner, id: &str) {
        let lowered: Vec<(String, String)> = inner
            .db
            .prepare(
                "SELECT id, steer FROM router_chat
                 WHERE ask_mate = ?1 AND kind = 'steer' AND state = 'done'
                   AND json_extract(steer, '$.timer') = 1
                   AND json_extract(steer, '$.field') = 'effort'
                   AND json_extract(steer, '$.until') IS NULL",
            )
            .and_then(|mut stmt| {
                stmt.query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?
                    .collect::<rusqlite::Result<_>>()
            })
            .unwrap_or_default();
        for (line, steer) in lowered {
            router_chat::end_timer(&inner.db, &line);
            let Ok(steer) = serde_json::from_str::<RouterSteer>(&steer) else {
                continue;
            };
            if raw_of(&inner.live[id].rec, "effort") != steer.to {
                continue;
            }
            let why = Why::new(
                "The easy stage is over, so its effort goes back.",
                "easy stage over",
            );
            if let Err(e) = self.captain_steer(inner, id, settings_of("effort", &steer.from), why) {
                tracing::warn!("the Captain couldn't put {id}'s effort back: {e}");
            }
        }
    }

    /// `switch_on_cap`: mate `id` just went past its own daily budget
    /// (`spent`). Inside bounds that allow it, it moves to the closest
    /// allowed model of another agent until `until`, when the budget resets,
    /// instead of being held. `true` when it moved.
    pub(super) fn switch_on_cap(
        &self,
        inner: &mut Inner,
        id: &str,
        until: i64,
        spent: &str,
    ) -> bool {
        let Some(l) = inner.live.get(id).filter(|l| !l.rec.steer.pinned) else {
            return false;
        };
        let n = sessions::runs_in(&inner.db, &l.rec);
        let Some(b) = current(&inner.db, n).filter(|b| b.rules.switch_on_cap) else {
            return false;
        };
        let here = crate::agents::agent_of(l.rec.model.as_deref());
        let catalog = self.agents.list();
        let Some(to) = nearest_model(&b, l.rec.model.as_deref(), &catalog, Some(here.id)) else {
            return false;
        };
        let why = Why {
            text: format!(
                "{} spent {spent} today, past its daily budget. It runs on another agent \
                 until the budget resets.",
                l.label()
            ),
            short: "daily budget hit".into(),
            timer: true,
            until: Some(until),
        };
        let s = Settings {
            model: Some(to),
            ..Default::default()
        };
        match self.captain_steer(inner, id, s, why) {
            Ok(_) => true,
            Err(e) => {
                tracing::warn!("the Captain couldn't move {id} off its capped agent: {e}");
                false
            }
        }
    }

    /// From the tick: a change on a timer whose time came goes back, if the
    /// mate still has it and isn't pinned.
    pub(super) fn tick_steer_timers(&self, now: i64) {
        let mut inner = self.lock();
        let due: Vec<(String, String, String)> = inner
            .db
            .prepare(
                "SELECT id, ask_mate, steer FROM router_chat
                 WHERE kind = 'steer' AND state = 'done' AND ask_mate IS NOT NULL
                   AND json_extract(steer, '$.timer') = 1
                   AND json_extract(steer, '$.until') <= ?1",
            )
            .and_then(|mut stmt| {
                stmt.query_map([now], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                    .collect::<rusqlite::Result<_>>()
            })
            .unwrap_or_default();
        for (line, mate, steer) in due {
            router_chat::end_timer(&inner.db, &line);
            let Ok(steer) = serde_json::from_str::<RouterSteer>(&steer) else {
                continue;
            };
            let still = inner.live.get(&mate).is_some_and(|l| {
                !l.closing && !l.rec.steer.pinned && raw_of(&l.rec, &steer.field) == steer.to
            });
            if !still {
                continue;
            }
            let why = Why::new("Its daily budget reset, so it goes back.", "budget reset");
            if let Err(e) = self.captain_steer(
                &mut inner,
                &mate,
                settings_of(&steer.field, &steer.from),
                why,
            ) {
                tracing::warn!("the Captain couldn't move {mate} back: {e}");
            }
        }
    }

    /// `POST /v1/workspaces/{n}/router/steer/{id}/undo`: the owner takes a
    /// Captain change back. The old value returns and the mate is pinned,
    /// so the Captain doesn't make it again; the line turns `undone`.
    pub fn undo_steer(&self, n: u32, line: &str) -> Result<RouterChatMessage> {
        workspaces::check_n(n)?;
        {
            let mut inner = self.lock();
            let (mate, steer) = router_chat::open_steer(&inner.db, n, line)?;
            if steer.field == super::captain_crew::FIELD {
                drop(inner);
                self.undo_crew_change(n, line, &mate, &steer.to)?;
                self.flush_router_chat();
                return Ok(router_chat::line(&self.lock().db, line)?);
            }
            open_live(&inner, &mate).map_err(|_| {
                CoreError::Conflict(format!("the mate it changed (`{mate}`) is no longer open"))
            })?;
            let pin = Steer {
                by: OWNER.into(),
                at: now_ms(),
                pinned: true,
            };
            let back = settings_of(&steer.field, &steer.from);
            let moved = self.write_settings(&mut inner, &mate, &back, pin)?;
            bounds::restart_later(&mut inner, &mate, moved);
            router_chat::set_state(&inner.db, line, "undone");
            router_chat::end_timer(&inner.db, line);
            Self::audit(&inner, "steer_undo", Some(&mate), line);
            let view = Self::view(&inner, &inner.live[&mate]);
            self.emit(StreamEvent::Mate { mate: view });
        }
        self.flush_router_chat();
        Ok(router_chat::line(&self.lock().db, line)?)
    }

    /// The owner's answer to an ask the Captain posted to allow a change
    /// (`ask_before_auto`): its first option makes the change for the ask's
    /// run; any other closes the ask. Nothing goes to the mate's session.
    pub(super) fn answer_steer_ask(
        &self,
        ask: &str,
        mate_id: &str,
        steer: RouterSteer,
        options: &[String],
        text: &str,
    ) -> Result<RouterAsked> {
        {
            let mut inner = self.lock();
            router_chat::answer_ask(&inner.db, ask, text);
            Self::audit(&inner, "router_ask_answer", Some(mate_id), ask);
            let allowed = options.first().is_some_and(|o| o == text);
            // A mate the owner pinned since, or that closed, stays as it is.
            let moves = inner.live.get(mate_id).is_some_and(|l| {
                !l.closing && !l.rec.steer.pinned && raw_of(&l.rec, &steer.field) != steer.to
            });
            if allowed && moves {
                let tag = router_chat::line(&inner.db, ask)?
                    .run_tag
                    .unwrap_or_else(|| "this run".into());
                let why = Why::new(
                    format!(
                        "You allowed {} for {tag}. It goes back inside the bounds when the run \
                         ends.",
                        mode_label(PermissionMode::parse(&steer.to))
                    ),
                    format!("allowed for {tag}"),
                );
                self.captain_steer(
                    &mut inner,
                    mate_id,
                    settings_of(&steer.field, &steer.to),
                    why,
                )?;
            }
        }
        self.flush_router_chat();
        Ok(RouterAsked {
            state: "answered".into(),
            mate_id: mate_id.into(),
        })
    }
}
