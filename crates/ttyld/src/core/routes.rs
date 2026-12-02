//! Routes (docs/PROJECTS-PHASE-4.md, "The data shape"): how each owner
//! chat message found its mate. Every mate a message reaches gets a row,
//! so a count of mentions, sticky sends and router calls is a query. The
//! fixed rules a client runs (`via`) deliver into the mate's current
//! session at once.

use super::*;
use serde::Serialize;
use ttyl_api::api::{RouteRule, RouteView};

/// What a route did with its message, stored as JSON.
#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum Decision<'a> {
    /// The mate's current session.
    Continue { mate_id: &'a str },
}

/// Records that `msg` reached its mate by `rule`, in the project of the
/// mate's current session, and links the message to the route.
pub(super) fn record(
    inner: &Inner,
    rule: RouteRule,
    msg: &MessageView,
) -> rusqlite::Result<RouteView> {
    let db = &inner.db;
    let workspace = sessions::runs_in(db, &inner.live[&msg.mate_id].rec);
    let id = new_id("rt");
    let decision = serde_json::to_string(&Decision::Continue {
        mate_id: &msg.mate_id,
    })
    .unwrap_or_default();
    let attachments = (!msg.attachments.is_empty())
        .then(|| serde_json::to_string(&msg.attachments).unwrap_or_default());
    db.execute(
        "INSERT INTO routes (id, workspace, rule, decision, state, text, attachments, msg_id,
                             created_at, resolved_at)
         VALUES (?1, ?2, ?3, ?4, 'delivered', ?5, ?6, ?7, ?8, ?8)",
        params![
            id,
            workspace,
            rule.as_str(),
            decision,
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
    Ok(RouteView { rule })
}
