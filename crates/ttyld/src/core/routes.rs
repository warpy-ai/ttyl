//! Routes (docs/PROJECTS-PHASE-4.md, "The data shape"): how each owner
//! chat message found its mate. Every mate a message reaches gets a row,
//! so a count of mentions, sticky sends and router calls is a query. A
//! fixed rule a client ran (`via`) stores its route with the message it
//! delivers. A routed send (core/router.rs) opens its route first,
//! `deciding` until the router answers, and [`Core::deliver`] links it to
//! the message it delivers then.
//!
//! The owner can undo a route or reassign it to another mate (4.5). The
//! router, or a mate's handoff to a name nobody has, can propose a new
//! mate instead (4.6): the route waits, `proposed`, with no message, until
//! the owner accepts it, gives the message to a mate there is, or puts it
//! back. [`transition`] is the one place that says which moves a route
//! allows:
//!
//! ```text
//! deciding ──undo──▶ undone        delivered ──undo──▶ undone
//!     └──reassign──▶ reassigned        └──reassign──▶ reassigned ─▶ a new route, rule `owner`
//!
//! proposed ──accept──▶ delivered, to the new mate
//!     ├──undo──▶ undone
//!     └──reassign──▶ reassigned ─▶ a new route, rule `owner`
//!
//! offered ──accept──▶ started: the new mate starts with nothing to do
//!     └──undo──▶ undone
//! ```
//!
//! An import into a project with no mate offers mates (docs/PROJECTS-PHASE-5.md,
//! 5.7): `proposed` routes with rule `import` and no message, so there is
//! nothing to give a mate there is. A started one is `delivered`, still
//! with no message.
//!
//! The router can give a message to a mate with a session from the
//! project's backlog (5.6): a pickup. Until the mate moves into that
//! session, an undo puts the session back in the backlog with its history,
//! and a reassign gives the session and the message to the other mate,
//! unless a second message waits there too: then only the message moves.
//!
//! What a move does to the message depends on where the message stands
//! ([`Stage`]): an undo of one the mate answered is refused, only a
//! proposal can be accepted, and nothing moves an undone or reassigned
//! route, or a started offer, again.

use super::*;
use ttyl_api::api::{RouteDecision, RouteRule, RouteState, RouteView, UndoneRoute};

/// A route waiting for the router: what the owner sent.
pub(super) struct Deciding {
    pub id: String,
    pub text: String,
    pub attachments: Vec<Attachment>,
    /// The model the owner picked for the mate this ask might start; `None`
    /// once it lands on a mate there is, which keeps its own.
    pub model: Option<String>,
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
    let decision = RouteDecision::Continue {
        mate_id: msg.mate_id.clone(),
    };
    insert(inner, rule, routed, msg, decision)
}

/// [`record`] with `decision`.
fn insert(
    inner: &Inner,
    rule: RouteRule,
    routed: Option<u32>,
    msg: &MessageView,
    decision: RouteDecision,
) -> rusqlite::Result<RouteView> {
    let db = &inner.db;
    let workspace = routed.unwrap_or_else(|| sessions::runs_in(db, &inner.live[&msg.mate_id].rec));
    let id = new_id("rt");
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
        picked_up_from: None,
        reassigned_from: None,
        reassigned_to: None,
        from: None,
        text: None,
    })
}

/// Stores the route of `msg`, which the owner reassigned from route `old`
/// in project `n` as `decision` says: rule `owner`, and `old` reads
/// `reassigned` to it.
pub(super) fn replace(
    inner: &Inner,
    old: &str,
    n: u32,
    msg: &MessageView,
    decision: RouteDecision,
) -> rusqlite::Result<RouteView> {
    let new = insert(inner, RouteRule::Owner, Some(n), msg, decision)?;
    inner.db.execute(
        "UPDATE routes SET state = ?2, replaced_by = ?3, resolved_at = COALESCE(resolved_at, ?4)
         WHERE id = ?1",
        params![old, RouteState::Reassigned.as_str(), new.id, msg.created_at],
    )?;
    view(&inner.db, &new.id)
}

/// Opens a deciding route in project `workspace` for what the owner sent,
/// with `model` for the mate it might start.
pub(super) fn open(
    db: &Connection,
    workspace: u32,
    text: &str,
    attachments: &[Attachment],
    model: Option<&str>,
    now: i64,
) -> rusqlite::Result<String> {
    let id = new_id("rt");
    let attachments =
        (!attachments.is_empty()).then(|| serde_json::to_string(attachments).unwrap_or_default());
    db.execute(
        "INSERT INTO routes (id, workspace, rule, decision, state, text, attachments,
                             requested_model, created_at)
         VALUES (?1, ?2, ?3, 'null', ?4, ?5, ?6, ?7, ?8)",
        params![
            id,
            workspace,
            RouteRule::Router.as_str(),
            RouteState::Deciding.as_str(),
            text,
            attachments,
            model,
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

/// The import's offer of a new mate for project `n` (5.7): a route that
/// waits for the owner from the start, with the call that decided it and no
/// message.
pub(super) fn offer(db: &Connection, n: u32, d: &Decided, now: i64) -> rusqlite::Result<RouteView> {
    let id = new_id("rt");
    db.execute(
        "INSERT INTO routes (id, workspace, rule, decision, state, text, call_ms, agent, model,
                             created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, '', ?6, ?7, ?8, ?9)",
        params![
            id,
            n,
            d.rule.as_str(),
            json(&Some(d.decision)),
            RouteState::Proposed.as_str(),
            d.call_ms,
            d.agent,
            d.model,
            now
        ],
    )?;
    view(db, &id)
}

/// Route `id` proposed a new mate: it waits for the owner, with no message.
pub(super) fn propose(db: &Connection, id: &str) -> rusqlite::Result<RouteView> {
    db.execute(
        "UPDATE routes SET state = ?2 WHERE id = ?1",
        params![id, RouteState::Proposed.as_str()],
    )?;
    view(db, id)
}

/// The router couldn't decide route `id` and the owner picks (`asking`):
/// why, and the call that failed, with no decision and no message.
pub(super) fn ask(
    db: &Connection,
    id: &str,
    why: &str,
    call_ms: Option<i64>,
    agent: Option<&str>,
    model: Option<&str>,
) -> rusqlite::Result<RouteView> {
    db.execute(
        "UPDATE routes SET rule = ?2, state = ?3, why = ?4, call_ms = ?5, agent = ?6, model = ?7
         WHERE id = ?1",
        params![
            id,
            RouteRule::Router.as_str(),
            RouteState::Asking.as_str(),
            why,
            call_ms,
            agent,
            model
        ],
    )?;
    view(db, id)
}

/// The owner accepted route `id`'s proposal, which started `mate`: its
/// decision names that mate.
fn accepted(db: &Connection, id: &str, mate: &str) -> rusqlite::Result<()> {
    db.execute(
        "UPDATE routes SET decision = json_set(decision, '$.propose.mate_id', ?2) WHERE id = ?1",
        params![id, mate],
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
        "SELECT id, text, attachments, requested_model FROM routes
         WHERE workspace = ?1 AND state = 'deciding' ORDER BY rowid LIMIT 1",
        [n],
        |r| {
            Ok(Deciding {
                id: r.get(0)?,
                text: r.get(1)?,
                attachments: attachments_of(r.get(2)?),
                model: r.get(3)?,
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

/// Where a route and its message stand, for an undo, a reassign or an
/// accept.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Stage {
    /// The router decides, or the route waits behind one: no message yet.
    Deciding,
    /// It proposed a new mate, which waits for the owner: no message yet.
    Proposed,
    /// The import offered a new mate (5.7): a proposal with no message, so
    /// there is nothing to give anyone.
    Offered,
    /// The owner accepted the import's offer, and its mate started: there
    /// is nothing to take back or give.
    Started,
    /// A pickup's message is the only one waiting in the backlog session
    /// the mate picked up, which it hasn't moved into: the session can
    /// still go back, or on. With another waiting there too (a switch
    /// back), the pickup's message is [`Stage::Queued`], and the session
    /// stays with the mate.
    PickedUp,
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
    /// The owner's yes to a proposed mate.
    Accept,
}

/// What a move does to the message the route delivered.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Effect {
    /// Nothing reached a mate: the router's answer, if it is still to
    /// come, goes nowhere.
    Drop,
    /// The mate gives it back, and the empty session a clear made for it
    /// goes.
    Unqueue,
    /// The mate gives it back, and the session it picked up goes back to
    /// the backlog with its history.
    Shelve,
    /// The session the mate picked up goes back, and the other mate picks
    /// it up with the message.
    PassOn,
    /// The turn that took it stops, and the box shows it withdrawn.
    Withdraw,
    /// The mate keeps it, and its answer.
    Keep,
    /// The proposed mate starts, and the message goes to it.
    Create,
    /// The offered mate starts, with nothing to do.
    Start,
}

/// Why a move is refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Refused {
    /// An undo of a message the mate answered.
    Answered,
    Undone,
    Reassigned,
    /// An accept of a route that proposed no mate, or no longer does.
    NotProposed,
    /// A reassign of an offer: it has no message to give.
    NothingToGive,
    /// Any move of an offer the owner accepted.
    Started,
}

/// The moves a route allows: what each does to its message, and the state
/// it leaves the route in. Every refusal is here.
pub(super) fn transition(from: Stage, by: Move) -> Result<(Effect, RouteState), Refused> {
    let effect = match (from, by) {
        (Stage::Undone, _) => return Err(Refused::Undone),
        (Stage::Reassigned, _) => return Err(Refused::Reassigned),
        (Stage::Started, _) => return Err(Refused::Started),
        (Stage::Proposed, Move::Accept) => Effect::Create,
        (Stage::Offered, Move::Accept) => Effect::Start,
        (_, Move::Accept) => return Err(Refused::NotProposed),
        (Stage::Offered, Move::Reassign) => return Err(Refused::NothingToGive),
        (Stage::Answered, Move::Undo) => return Err(Refused::Answered),
        (Stage::Answered, Move::Reassign) => Effect::Keep,
        (Stage::Deciding | Stage::Proposed | Stage::Offered, _) => Effect::Drop,
        (Stage::PickedUp, Move::Undo) => Effect::Shelve,
        (Stage::PickedUp, Move::Reassign) => Effect::PassOn,
        (Stage::Queued, _) => Effect::Unqueue,
        (Stage::Taken, _) => Effect::Withdraw,
    };
    let to = match by {
        Move::Undo => RouteState::Undone,
        Move::Reassign => RouteState::Reassigned,
        Move::Accept => RouteState::Delivered,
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
    /// The model the owner picked for the mate this route might start
    /// (routes.requested_model); `None` once it lands on a mate there is.
    model: Option<String>,
}

fn moving(db: &Connection, id: &str) -> Result<Moving> {
    let found = db
        .query_row(
            "SELECT text, attachments, msg_id, requested_model FROM routes WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, attachments_of(r.get(1)?), r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((text, attachments, msg, model)) = found else {
        return Err(CoreError::NotFound(format!("no route `{id}`")));
    };
    Ok(Moving {
        view: view(db, id)?,
        text,
        attachments,
        msg,
        model,
    })
}

/// Where route `r`'s message stands now. A message the mate answered has a
/// reply after it; a stop alone doesn't answer it.
fn stage(inner: &Inner, r: &Moving) -> rusqlite::Result<Stage> {
    match r.view.state {
        // No message yet either way: an undo or a reassign drops the route.
        RouteState::Deciding | RouteState::Asking => return Ok(Stage::Deciding),
        RouteState::Proposed if r.view.rule == RouteRule::Import => return Ok(Stage::Offered),
        RouteState::Proposed => return Ok(Stage::Proposed),
        RouteState::Undone => return Ok(Stage::Undone),
        RouteState::Reassigned => return Ok(Stage::Reassigned),
        RouteState::Delivered if r.view.rule == RouteRule::Import => return Ok(Stage::Started),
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
    if let Some(RouteDecision::PickUp { session_id, .. }) = &r.view.decision {
        // The pickup's note to the mate (kind `system`) waits there too.
        let alone: bool = inner.db.query_row(
            "SELECT EXISTS (SELECT 1 FROM sessions s JOIN mates m ON m.id = s.mate_id
                            WHERE s.id = ?1 AND m.id = ?2 AND m.session_id IS NOT s.id)
                AND NOT EXISTS (SELECT 1 FROM messages
                                WHERE session_id = ?1 AND id != ?3 AND role = 'user'
                                  AND kind != 'system' AND delivered_at IS NULL)",
            params![session_id, mate, msg],
            |r| r.get(0),
        )?;
        if alone && !delivered {
            return Ok(Stage::PickedUp);
        }
    }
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
    /// `GET /v1/routes/proposed`: every open proposal, oldest first.
    pub fn proposals(&self) -> Result<Vec<RouteView>> {
        self.routes_in(RouteState::Proposed)
    }

    /// `GET /v1/routes/asking`: every route waiting for the owner to pick
    /// its mate, oldest first.
    pub fn asking(&self) -> Result<Vec<RouteView>> {
        self.routes_in(RouteState::Asking)
    }

    fn routes_in(&self, state: RouteState) -> Result<Vec<RouteView>> {
        let inner = self.lock();
        let raw: Vec<String> = inner
            .db
            .prepare(concat!(
                "SELECT ",
                route_json!(),
                " FROM routes r WHERE r.state = ?1 ORDER BY r.rowid"
            ))?
            .query_map([state.as_str()], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(raw
            .iter()
            .map(|r| parse_view(r))
            .collect::<serde_json::Result<_>>()
            .map_err(anyhow::Error::from)?)
    }

    /// `GET /v1/workspaces/{n}/routes`: project `n`'s routing history,
    /// newest first: up to `limit` routes made before `before` (Unix ms).
    /// A reassign shows as both routes, the one it replaced and the new one.
    pub fn route_log(
        &self,
        n: u32,
        before: Option<i64>,
        limit: u32,
    ) -> Result<Vec<ttyl_api::api::RouteLogEntry>> {
        let inner = self.lock();
        let mut stmt = inner.db.prepare(concat!(
            "SELECT ",
            route_json!(),
            ", r.text, r.created_at, r.resolved_at, r.call_ms, r.agent, r.model, r.msg_id
             FROM routes r WHERE r.workspace = ?1 AND r.created_at < ?2
             ORDER BY r.created_at DESC, r.rowid DESC LIMIT ?3"
        ))?;
        type Row = (
            String,
            String,
            i64,
            Option<i64>,
            Option<i64>,
            Option<String>,
            Option<String>,
            Option<String>,
        );
        let rows: Vec<Row> = stmt
            .query_map(
                params![n, before.unwrap_or(i64::MAX), limit.clamp(1, 500)],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                    ))
                },
            )?
            .collect::<rusqlite::Result<_>>()?;
        let mut out = Vec::new();
        for (raw, sent, created_at, resolved_at, call_ms, agent, model, msg_id) in rows {
            out.push(ttyl_api::api::RouteLogEntry {
                route: parse_view(&raw).map_err(anyhow::Error::from)?,
                sent,
                created_at,
                resolved_at,
                call_ms,
                agent,
                model,
                msg_id,
            });
        }
        Ok(out)
    }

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
        // A mate's handoff the owner didn't take: its sender hears so.
        if let (RouteState::Proposed, Some(RouteDecision::Propose { name, .. })) =
            (r.view.state, &r.view.decision)
        {
            if let Some(h) = factory::held_handoff(&inner, id)? {
                let line = format!(
                    "The owner didn't start `{name}`, so nobody got your handoff \"{}\". \
                     Hand it to a mate in the project, or tell the owner where it stands.",
                    truncate(&h.task, 120)
                );
                self.tell(&mut inner, &h.from, &line, Some(&h.run));
            }
        }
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
        // The session a pickup's mate hasn't moved into goes on with the
        // message, when `to` can take it.
        let passed = match (effect, &r.view.decision) {
            (Effect::PassOn, Some(RouteDecision::PickUp { session_id, .. })) => {
                let s = sessions::reassigned(&inner.db, session_id)?
                    .ok_or_else(|| CoreError::NotFound(format!("no session `{session_id}`")))?;
                sessions::check_target(&inner, &s, to)?;
                Some(s.id)
            }
            _ => None,
        };
        let kept = self.apply(&mut inner, &r, effect)?;
        let (route, moves) = match passed {
            Some(s) => (self.pass_on(&mut inner, id, &r, &s, to)?, true),
            None => {
                let decision = RouteDecision::Continue {
                    mate_id: to.to_owned(),
                };
                let about = About::Reassign(id.to_owned(), r.view.workspace, decision);
                self.hand_on(&mut inner, id, &r, to, about)?
            }
        };
        self.publish_moved(&inner, id, kept.as_deref())?;
        Self::audit(&inner, "route_reassign", Some(to), id);
        if moves {
            drop(inner);
            self.switch_due(Some(to));
        }
        Ok(route)
    }

    /// Mate `to` picks up backlog session `s`, which the route's first mate
    /// gave back, and gets route `r`'s message there: the route that
    /// delivered it, a pickup too.
    fn pass_on(
        &self,
        inner: &mut Inner,
        id: &str,
        r: &Moving,
        s: &str,
        to: &str,
    ) -> Result<RouteView> {
        self.take_up(inner, s, to)?;
        Self::engage(inner, to);
        let decision = RouteDecision::PickUp {
            mate_id: to.to_owned(),
            session_id: s.to_owned(),
        };
        let msg = self.deliver(
            inner,
            to,
            EventKind::Chat,
            &r.text,
            &r.attachments,
            None,
            None,
            Some(About::Reassign(id.to_owned(), r.view.workspace, decision)),
            IntoSession::Session(s.to_owned()),
            None,
            now_ms(),
        )?;
        Ok(*msg.route.expect("a moved message has its route"))
    }

    /// `POST /v1/routes/{id}/accept`: the owner's yes to a proposed mate.
    /// It starts in the route's project, on the model new mates get, with
    /// the proposed name and role, and gets the message; an offered mate
    /// gets nothing. With `mate` a mate there is gets it instead, as a
    /// reassign. A name a mate in the project has by then is refused with
    /// the clash. Returns the route that delivered it.
    pub fn accept_route(&self, id: &str, mate: Option<&str>) -> Result<RouteView> {
        let (name, role, n, model) = {
            let inner = self.lock();
            let r = moving(&inner.db, id)?;
            self.allowed(&inner, &r, Move::Accept)?;
            if let Some(to) = mate {
                drop(inner);
                return self.reassign_route(id, to);
            }
            let Some(RouteDecision::Propose { name, role, .. }) = r.view.decision else {
                return Err(CoreError::Conflict("it proposes no new mate".into()));
            };
            let n = r.view.workspace;
            if let Some(l) = by_name(&inner, &name, Some(n)) {
                let instead = match r.view.rule {
                    RouteRule::Import => "decline this one",
                    _ => "give it the message instead",
                };
                return Err(CoreError::Conflict(format!(
                    "{} is in {} now, so a new `{name}` can't start there; {instead}",
                    l.label(),
                    workspaces::title(&inner.db, n)
                )));
            }
            (name, role, n, r.model)
        };
        let started = self.create(CreateMate {
            name: Some(name),
            workspace: Some(n),
            model,
            ..Default::default()
        })?;
        let mut inner = self.lock();
        Self::set_role(&mut inner, &started.id, &role)?;
        // Answered meanwhile, by another accept or an undo: the mate stays,
        // and the message doesn't move.
        let r = moving(&inner.db, id)?;
        let (effect, to) = self.allowed(&inner, &r, Move::Accept)?;
        accepted(&inner.db, id, &started.id)?;
        let (route, handed) = match effect {
            Effect::Start => {
                inner.db.execute(
                    "UPDATE routes SET state = ?2, resolved_at = ?3 WHERE id = ?1",
                    params![id, to.as_str(), now_ms()],
                )?;
                (view(&inner.db, id)?, false)
            }
            _ => {
                let about = About::Route(id.to_owned());
                self.hand_on(&mut inner, id, &r, &started.id, about)?
            }
        };
        self.emit(StreamEvent::Route {
            route: route.clone(),
        });
        Self::audit(&inner, "route_accept", Some(&started.id), id);
        if handed {
            drop(inner);
            self.switch_due(Some(&started.id));
        }
        Ok(route)
    }

    /// Gives route `r`'s message to mate `to`, recorded on the route as
    /// `about` says: a mate's handoff goes on as that handoff, in its run,
    /// and the owner's message as a chat. Returns the route that delivered
    /// it, and whether it was a handoff, after which `to` may move into the
    /// run's session.
    fn hand_on(
        &self,
        inner: &mut Inner,
        id: &str,
        r: &Moving,
        to: &str,
        about: About,
    ) -> Result<(RouteView, bool)> {
        let (msg, handed) = match factory::held_handoff(inner, id)? {
            Some(h) => (
                self.receive_handoff(inner, &h, to, Some(about), None)?,
                true,
            ),
            None => {
                Self::engage(inner, to);
                let msg = self.deliver(
                    inner,
                    to,
                    EventKind::Chat,
                    &r.text,
                    &r.attachments,
                    None,
                    None,
                    Some(about),
                    IntoSession::Current,
                    None,
                    now_ms(),
                )?;
                (msg, false)
            }
        };
        let route = msg.route.expect("a moved message has its route");
        Ok((*route, handed))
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
                Refused::NotProposed => match &r.view.decision {
                    Some(RouteDecision::Propose { .. }) => "it was already accepted".into(),
                    _ => "it proposes no new mate".into(),
                },
                Refused::NothingToGive => "the import proposed this mate with no message, so \
                                           there is nothing to give; accept or decline it"
                    .into(),
                Refused::Started => "it was already accepted".into(),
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
            // An accept starts its mate itself.
            Effect::Drop | Effect::Create | Effect::Start => Ok(None),
            Effect::Keep => Ok(Some(msg.clone())),
            Effect::Unqueue => {
                self.give_back(inner, &mate, msg, open)?;
                if let (Some(RouteDecision::Clear { .. }), Some(s)) = (&r.view.decision, session) {
                    drop_if_empty(&inner.db, &mate, &s)?;
                }
                Ok(None)
            }
            Effect::Shelve | Effect::PassOn => {
                self.give_back(inner, &mate, msg, open)?;
                if let Some(RouteDecision::PickUp { session_id, .. }) = &r.view.decision {
                    self.shelve(inner, session_id, &mate)?;
                }
                Ok(None)
            }
            Effect::Withdraw => {
                if open {
                    self.stop_turn(inner, &mate, "Stopped: you took your message back", true)?;
                }
                inner.db.execute(
                    "UPDATE messages SET withdrawn_at = ?2 WHERE id = ?1",
                    params![msg, now_ms()],
                )?;
                Ok(Some(msg.clone()))
            }
        }
    }

    /// Takes message `msg` back from mate `mate`'s queue, or deletes it when
    /// the mate isn't `open`.
    fn give_back(&self, inner: &mut Inner, mate: &str, msg: &str, open: bool) -> Result<()> {
        if open {
            self.take_back(inner, mate, msg)?;
        } else {
            inner
                .db
                .execute("DELETE FROM messages WHERE id = ?1", [msg])?;
        }
        Ok(())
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
