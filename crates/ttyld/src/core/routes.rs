//! Routes (docs/PROJECTS-PHASE-4.md, "The data shape"): how each owner
//! chat message found its mate. Every mate a message reaches gets a row,
//! so a count of mentions, sticky sends and router calls is a query. A
//! fixed rule a client ran (`via`) stores its route with the message it
//! delivers. A routed send (core/router.rs) opens its route first,
//! `deciding` until the router answers, and [`Core::deliver`] links it to
//! the message it delivers then.
//!
//! The owner can undo a route or reassign it to another mate (4.5).
//! [`transition`] is the one place that says which moves a route allows:
//!
//! ```text
//! deciding ──undo──▶ undone        delivered ──undo──▶ undone
//!     └──reassign──▶ reassigned        └──reassign──▶ reassigned ─▶ a new route, rule `owner`
//! ```
//!
//! What a move does to the message depends on where the message stands
//! ([`Stage`]): an undo of one the mate answered is refused, and nothing
//! moves an undone or reassigned route again.

use super::*;
use ttyl_api::api::{RouteDecision, RouteRule, RouteState, RouteView, UndoneRoute};

/// A route waiting for the router: what the owner sent.
pub(super) struct Deciding {
    pub id: String,
    pub text: String,
    pub attachments: Vec<Attachment>,
}

/// Stores the route of `msg`, which fixed rule `rule` sent to its mate:
/// `Continue`, in project `routed` for a routed message, else in the
/// project of the mate's current session. One insert, as a send pays it.
pub(super) fn record(
    inner: &Inner,
    rule: RouteRule,
    routed: Option<u32>,
    msg: &MessageView,
) -> rusqlite::Result<RouteView> {
    let db = &inner.db;
    let workspace = routed.unwrap_or_else(|| sessions::runs_in(db, &inner.live[&msg.mate_id].rec));
    let id = new_id("rt");
    let decision = RouteDecision::Continue {
        mate_id: msg.mate_id.clone(),
    };
    let attachments = (!msg.attachments.is_empty())
        .then(|| serde_json::to_string(&msg.attachments).unwrap_or_default());
    db.execute(
        "INSERT INTO routes (id, workspace, rule, decision, state, text, attachments, msg_id,
                             created_at, resolved_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
        params![
            id,
            workspace,
            rule.as_str(),
            json(&Some(&decision)),
            RouteState::Delivered.as_str(),
            msg.text,
            attachments,
            msg.id,
            msg.created_at
        ],
    )?;
    db.execute(
        "UPDATE messages SET route_id = ?2 WHERE id = ?1",
        params![msg.id, id],
    )?;
    Ok(RouteView {
        rule,
        id,
        state: RouteState::Delivered,
        workspace,
        decision: Some(decision),
        why: None,
        session_title: None,
        reassigned_from: None,
        reassigned_to: None,
    })
}

/// Stores the route of `msg`, which the owner reassigned from route `old`
/// in project `n`: rule `owner`, and `old` reads `reassigned` to it.
pub(super) fn replace(
    inner: &Inner,
    old: &str,
    n: u32,
    msg: &MessageView,
) -> rusqlite::Result<RouteView> {
    let new = record(inner, RouteRule::Owner, Some(n), msg)?;
    inner.db.execute(
        "UPDATE routes SET state = ?2, replaced_by = ?3, resolved_at = COALESCE(resolved_at, ?4)
         WHERE id = ?1",
        params![old, RouteState::Reassigned.as_str(), new.id, msg.created_at],
    )?;
    view(&inner.db, &new.id)
}

/// Opens a deciding route in project `workspace` for what the owner sent.
pub(super) fn open(
    db: &Connection,
    workspace: u32,
    text: &str,
    attachments: &[Attachment],
    now: i64,
) -> rusqlite::Result<String> {
    let id = new_id("rt");
    let attachments =
        (!attachments.is_empty()).then(|| serde_json::to_string(attachments).unwrap_or_default());
    db.execute(
        "INSERT INTO routes (id, workspace, rule, decision, state, text, attachments, created_at)
         VALUES (?1, ?2, ?3, 'null', ?4, ?5, ?6, ?7)",
        params![
            id,
            workspace,
            RouteRule::Router.as_str(),
            RouteState::Deciding.as_str(),
            text,
            attachments,
            now
        ],
    )?;
    Ok(id)
}

/// What the router decided for a deciding route: the rule, where it goes,
/// why when it went to the lead, and the call that decided it.
pub(super) struct Decided<'a> {
    pub rule: RouteRule,
    pub decision: &'a RouteDecision,
    pub why: Option<String>,
    pub call_ms: Option<i64>,
    pub agent: Option<&'a str>,
    pub model: Option<&'a str>,
}

/// Stores `d` on route `id`. It stays `deciding` until [`link`].
pub(super) fn decide(db: &Connection, id: &str, d: &Decided) -> rusqlite::Result<()> {
    db.execute(
        "UPDATE routes SET rule = ?2, decision = ?3, why = ?4, call_ms = ?5, agent = ?6,
                           model = ?7
         WHERE id = ?1",
        params![
            id,
            d.rule.as_str(),
            json(&Some(d.decision)),
            d.why,
            d.call_ms,
            d.agent,
            d.model
        ],
    )?;
    Ok(())
}

/// Deciding route `id` delivered `msg`: the two point at each other.
pub(super) fn link(db: &Connection, id: &str, msg: &MessageView) -> rusqlite::Result<RouteView> {
    db.execute(
        "UPDATE routes SET msg_id = ?2, state = ?3, resolved_at = ?4 WHERE id = ?1",
        params![id, msg.id, RouteState::Delivered.as_str(), msg.created_at],
    )?;
    db.execute(
        "UPDATE messages SET route_id = ?2 WHERE id = ?1",
        params![msg.id, id],
    )?;
    view(db, id)
}

pub(super) fn view(db: &Connection, id: &str) -> rusqlite::Result<RouteView> {
    let raw: String = db.query_row(
        concat!("SELECT ", route_json!(), " FROM routes r WHERE r.id = ?1"),
        [id],
        |r| r.get(0),
    )?;
    parse_view(&raw).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, e.into())
    })
}

pub(super) fn parse_view(raw: &str) -> serde_json::Result<RouteView> {
    serde_json::from_str(raw)
}

/// Whether route `id` still waits for the router: an undo or a reassign
/// while it decided drops the router's answer.
pub(super) fn still_deciding(db: &Connection, id: &str) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT state = 'deciding' FROM routes WHERE id = ?1",
        [id],
        |r| r.get(0),
    )
    .optional()
    .map(|s| s.unwrap_or(false))
}

/// Project `n`'s oldest deciding route.
pub(super) fn next_deciding(db: &Connection, n: u32) -> rusqlite::Result<Option<Deciding>> {
    db.query_row(
        "SELECT id, text, attachments FROM routes WHERE workspace = ?1 AND state = 'deciding'
         ORDER BY rowid LIMIT 1",
        [n],
        |r| {
            Ok(Deciding {
                id: r.get(0)?,
                text: r.get(1)?,
                attachments: attachments_of(r.get(2)?),
            })
        },
    )
    .optional()
}

/// The projects with a deciding route.
pub(super) fn deciding_projects(db: &Connection) -> rusqlite::Result<Vec<u32>> {
    db.prepare("SELECT DISTINCT workspace FROM routes WHERE state = 'deciding'")?
        .query_map([], |r| r.get(0))?
        .collect()
}

fn attachments_of(raw: Option<String>) -> Vec<Attachment> {
    raw.and_then(|a| serde_json::from_str(&a).ok())
        .unwrap_or_default()
}

fn json(d: &Option<&RouteDecision>) -> String {
    serde_json::to_string(d).unwrap_or_else(|_| "null".into())
}

/// The mate route `v` sent its message to; none while it decides.
fn mate_of(v: &RouteView) -> Option<&str> {
    v.decision.as_ref().and_then(RouteDecision::mate_id)
}

// ---- undo and reassign (docs/PROJECTS-PHASE-4.md, 4.5) -----------------

/// Where a route and its message stand, for an undo or a reassign.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Stage {
    /// The router decides, or the route waits behind one: no message yet.
    Deciding,
    /// Its message waits for the mate: in its queue, behind a running turn,
    /// held for a limit reset, or in a session the mate hasn't moved to.
    Queued,
    /// The mate's turn took it, and the mate hasn't answered.
    Taken,
    /// The mate answered it.
    Answered,
    Undone,
    Reassigned,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Move {
    Undo,
    Reassign,
}

/// What a move does to the message the route delivered.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Effect {
    /// Nothing reached a mate: the router's answer is dropped when it comes.
    Drop,
    /// The mate gives it back, and the empty session a clear made for it
    /// goes.
    Unqueue,
    /// The turn that took it stops, and the box shows it withdrawn.
    Withdraw,
    /// The mate keeps it, and its answer.
    Keep,
}

/// Why a move is refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Refused {
    /// An undo of a message the mate answered.
    Answered,
    Undone,
    Reassigned,
}

/// The moves a route allows: what each does to its message, and the state
/// it leaves the route in. Every refusal is here.
pub(super) fn transition(from: Stage, by: Move) -> Result<(Effect, RouteState), Refused> {
    let effect = match (from, by) {
        (Stage::Undone, _) => return Err(Refused::Undone),
        (Stage::Reassigned, _) => return Err(Refused::Reassigned),
        (Stage::Answered, Move::Undo) => return Err(Refused::Answered),
        (Stage::Answered, Move::Reassign) => Effect::Keep,
        (Stage::Deciding, _) => Effect::Drop,
        (Stage::Queued, _) => Effect::Unqueue,
        (Stage::Taken, _) => Effect::Withdraw,
    };
    let to = match by {
        Move::Undo => RouteState::Undone,
        Move::Reassign => RouteState::Reassigned,
    };
    Ok((effect, to))
}

/// A route an undo or a reassign reads: where it stands, what the owner
/// sent and the message it delivered.
struct Moving {
    view: RouteView,
    text: String,
    attachments: Vec<Attachment>,
    msg: Option<String>,
}

fn moving(db: &Connection, id: &str) -> Result<Moving> {
    let found = db
        .query_row(
            "SELECT text, attachments, msg_id FROM routes WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, attachments_of(r.get(1)?), r.get(2)?)),
        )
        .optional()?;
    let Some((text, attachments, msg)) = found else {
        return Err(CoreError::NotFound(format!("no route `{id}`")));
    };
    Ok(Moving {
        view: view(db, id)?,
        text,
        attachments,
        msg,
    })
}

/// Where route `r`'s message stands now. A message the mate answered has a
/// reply after it; a stop alone doesn't answer it.
fn stage(inner: &Inner, r: &Moving) -> rusqlite::Result<Stage> {
    match r.view.state {
        RouteState::Deciding => return Ok(Stage::Deciding),
        RouteState::Undone => return Ok(Stage::Undone),
        RouteState::Reassigned => return Ok(Stage::Reassigned),
        RouteState::Delivered => {}
    }
    let Some(msg) = &r.msg else {
        return Ok(Stage::Queued);
    };
    let found: Option<(String, bool, bool)> = inner
        .db
        .query_row(
            "SELECT m.mate_id, m.delivered_at IS NOT NULL,
                    m.answered_at IS NOT NULL AND EXISTS (
                        SELECT 1 FROM messages a
                        WHERE a.mate_id = m.mate_id AND a.role = 'mate' AND a.seq > m.seq)
             FROM messages m WHERE m.id = ?1",
            [msg],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    // Gone: taken back from the queue already.
    let Some((mate, delivered, answered)) = found else {
        return Ok(Stage::Queued);
    };
    let waiting = inner
        .live
        .get(&mate)
        .is_some_and(|l| l.waiting.contains(msg));
    Ok(if !delivered || waiting {
        Stage::Queued
    } else if answered {
        Stage::Answered
    } else {
        Stage::Taken
    })
}

impl Core {
    /// `POST /v1/routes/{id}/undo`: takes the message back from its mate,
    /// as [`transition`] allows, and returns what the owner sent.
    pub fn undo_route(&self, id: &str) -> Result<UndoneRoute> {
        let mut inner = self.lock();
        let r = moving(&inner.db, id)?;
        let (effect, to) = self.allowed(&inner, &r, Move::Undo)?;
        let kept = self.apply(&mut inner, &r, effect)?;
        inner.db.execute(
            "UPDATE routes SET state = ?2, resolved_at = COALESCE(resolved_at, ?3) WHERE id = ?1",
            params![id, to.as_str(), now_ms()],
        )?;
        let route = self.publish_moved(&inner, id, kept.as_deref())?;
        Self::audit(&inner, "route_undo", mate_of(&r.view), id);
        Ok(UndoneRoute {
            route,
            text: r.text,
            attachments: r.attachments,
        })
    }

    /// `POST /v1/routes/{id}/reassign`: mate `to` gets the message on a new
    /// route with rule `owner`, after the first mate gives it back as
    /// [`transition`] allows. Returns the new route.
    pub fn reassign_route(&self, id: &str, to: &str) -> Result<RouteView> {
        let mut inner = self.lock();
        let r = moving(&inner.db, id)?;
        let target = open_live(&inner, to)?;
        if r.view.state != RouteState::Deciding && mate_of(&r.view) == Some(to) {
            return Err(CoreError::Conflict(format!(
                "it's already with {}",
                target.label()
            )));
        }
        let (effect, _) = self.allowed(&inner, &r, Move::Reassign)?;
        // A sleeping mate wakes for it: with nine running and none idle,
        // say so before anything moves.
        if target.asleep.is_some() {
            self.room(&inner, Some(to))?;
        }
        let kept = self.apply(&mut inner, &r, effect)?;
        Self::engage(&mut inner, to);
        let msg = self.deliver(
            &mut inner,
            to,
            EventKind::Chat,
            &r.text,
            &r.attachments,
            None,
            None,
            Some(About::Reassign(id.to_owned(), r.view.workspace)),
            IntoSession::Current,
            None,
            now_ms(),
        )?;
        self.publish_moved(&inner, id, kept.as_deref())?;
        Self::audit(&inner, "route_reassign", Some(to), id);
        Ok(*msg.route.expect("a reassign's message has its route"))
    }

    /// What move `by` does to route `r`, or why it can't.
    fn allowed(&self, inner: &Inner, r: &Moving, by: Move) -> Result<(Effect, RouteState)> {
        transition(stage(inner, r)?, by).map_err(|why| {
            CoreError::Conflict(match why {
                Refused::Answered => {
                    let mate = mate_of(&r.view).and_then(|m| inner.live.get(m));
                    let name = mate.map_or_else(|| "its mate".to_owned(), |l| l.label());
                    format!(
                        "{name} already answered it, so it can't be undone; \
                         reassign it to send it to another mate too"
                    )
                }
                Refused::Undone => "it was already undone".into(),
                Refused::Reassigned => "it was already reassigned".into(),
            })
        })
    }

    /// Does `effect` to route `r`'s message: the message still in its
    /// mate's box afterwards, if any.
    fn apply(&self, inner: &mut Inner, r: &Moving, effect: Effect) -> Result<Option<String>> {
        let Some(msg) = &r.msg else {
            return Ok(None);
        };
        let mate: Option<(String, Option<String>)> = inner
            .db
            .query_row(
                "SELECT mate_id, session_id FROM messages WHERE id = ?1",
                [msg],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((mate, session)) = mate else {
            return Ok(None);
        };
        let open = inner.live.get(&mate).is_some_and(|l| !l.closing);
        match effect {
            Effect::Drop => Ok(None),
            Effect::Keep => Ok(Some(msg.clone())),
            Effect::Unqueue => {
                if open {
                    self.take_back(inner, &mate, msg)?;
                } else {
                    inner
                        .db
                        .execute("DELETE FROM messages WHERE id = ?1", [msg])?;
                }
                if let (Some(RouteDecision::Clear { .. }), Some(s)) = (&r.view.decision, session) {
                    drop_if_empty(&inner.db, &mate, &s)?;
                }
                Ok(None)
            }
            Effect::Withdraw => {
                if open {
                    self.stop_turn(inner, &mate, "Stopped: you took your message back")?;
                }
                inner.db.execute(
                    "UPDATE messages SET withdrawn_at = ?2 WHERE id = ?1",
                    params![msg, now_ms()],
                )?;
                Ok(Some(msg.clone()))
            }
        }
    }

    /// Tells the app that route `id` moved, with the message its first mate
    /// keeps, which reads it now.
    fn publish_moved(&self, inner: &Inner, id: &str, kept: Option<&str>) -> Result<RouteView> {
        let route = view(&inner.db, id)?;
        if let Some(m) = kept {
            let message = inner.db.query_row(
                &format!("{SELECT_MESSAGES} WHERE m.id = ?1"),
                [m],
                row_to_message,
            )?;
            self.emit(StreamEvent::Message { message });
        }
        self.emit(StreamEvent::Route {
            route: route.clone(),
        });
        Ok(route)
    }
}

/// Drops session `s`, which a clear made for a message the owner took back,
/// when nothing else is in it and the mate hasn't moved there.
fn drop_if_empty(db: &Connection, mate: &str, s: &str) -> rusqlite::Result<()> {
    db.execute(
        "DELETE FROM sessions WHERE id = ?1 AND state = 'waiting'
           AND id IS NOT (SELECT session_id FROM mates WHERE id = ?2)
           AND NOT EXISTS (SELECT 1 FROM messages WHERE session_id = ?1)",
        params![s, mate],
    )?;
    Ok(())
}
