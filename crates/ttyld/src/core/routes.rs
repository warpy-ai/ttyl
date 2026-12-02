//! Routes (docs/PROJECTS-PHASE-4.md, "The data shape"): how each owner
//! chat message found its mate. Every mate a message reaches gets a row,
//! so a count of mentions, sticky sends and router calls is a query. A
//! route is opened before its message exists: by a fixed rule a client ran
//! (`via`), already decided, or by a routed send (core/router.rs),
//! `deciding` until the router answers. [`Core::deliver`] links it to the
//! message it delivers.

use super::*;
use ttyl_api::api::{RouteDecision, RouteRule, RouteState, RouteView};

/// A route waiting for the router: what the owner sent.
pub(super) struct Deciding {
    pub id: String,
    pub text: String,
    pub attachments: Vec<Attachment>,
}

/// Opens a route in project `workspace` for `text`: decided by `rule`
/// when `decision` is given, otherwise `deciding`.
pub(super) fn open(
    db: &Connection,
    workspace: u32,
    rule: RouteRule,
    decision: Option<&RouteDecision>,
    text: &str,
    attachments: &[Attachment],
    now: i64,
) -> rusqlite::Result<String> {
    let id = new_id("rt");
    let state = match decision {
        Some(_) => RouteState::Delivered,
        None => RouteState::Deciding,
    };
    let attachments =
        (!attachments.is_empty()).then(|| serde_json::to_string(attachments).unwrap_or_default());
    db.execute(
        "INSERT INTO routes (id, workspace, rule, decision, state, text, attachments, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            id,
            workspace,
            rule.as_str(),
            json(&decision),
            state_str(state),
            text,
            attachments,
            now
        ],
    )?;
    Ok(id)
}

/// A fixed rule's route to mate `mate_id`, `Continue`: in project `routed`
/// for a routed message, else in the project of the mate's current session.
pub(super) fn open_fixed(
    inner: &Inner,
    rule: RouteRule,
    mate_id: &str,
    routed: Option<u32>,
    text: &str,
    attachments: &[Attachment],
    now: i64,
) -> rusqlite::Result<String> {
    let workspace =
        routed.unwrap_or_else(|| sessions::runs_in(&inner.db, &inner.live[mate_id].rec));
    let decision = RouteDecision::Continue {
        mate_id: mate_id.into(),
    };
    open(
        &inner.db,
        workspace,
        rule,
        Some(&decision),
        text,
        attachments,
        now,
    )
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

/// Route `id` delivered `msg`: the two point at each other.
pub(super) fn link(db: &Connection, id: &str, msg: &MessageView) -> rusqlite::Result<RouteView> {
    db.execute(
        "UPDATE routes SET msg_id = ?2, state = ?3, resolved_at = ?4 WHERE id = ?1",
        params![id, msg.id, state_str(RouteState::Delivered), msg.created_at],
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
                attachments: r
                    .get::<_, Option<String>>(2)?
                    .and_then(|a| serde_json::from_str(&a).ok())
                    .unwrap_or_default(),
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

fn state_str(s: RouteState) -> &'static str {
    match s {
        RouteState::Deciding => "deciding",
        RouteState::Delivered => "delivered",
    }
}

fn json(d: &Option<&RouteDecision>) -> String {
    serde_json::to_string(d).unwrap_or_else(|_| "null".into())
}
