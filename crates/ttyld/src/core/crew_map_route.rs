//! One route change the owner asks Captain for (R11 C2): "send successful
//! app work to review" moves one existing edge of one stage of the
//! workspace's crew map to another existing stage, or rewords its `when`.
//!
//! The router's model only names the change ([`RouteEdit`]). ttyld derives
//! the new map from the workspace's map in use, checks it (the target
//! exists, the stage gets no second edge to it, first-match order still
//! lets the edge be taken, its guard and bounces stay, the parser and role
//! checks pass) and posts it as the map proposal card, in every map mode:
//! the owner accepts it, Auto included.
//!
//! The card is tied to the workspace and to the map and pin revisions it
//! was drafted against. Accepting rechecks both, re-derives the change and
//! defers while a mate works a run in the stage, all under the core lock,
//! so no editor, scan or second accept writes in between. The map before
//! (or that the default was in use) and the pins before are kept, one per
//! workspace, for an undo that rechecks the same things. A restart in the
//! middle of an apply or an undo finishes or rolls back from the file.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use ttyl_api::api::{CrewMapFile, MapProposalAnswered};

use super::crew::{self, CrewMap, Edge, END};
use super::crew_map_apply::{self as apply, load_pins, store_pins};
use super::crew_map_pins as pins;
use super::{factory, router_chat, workspaces, Core, CoreError, Inner, Result};

/// The longest `when` a route change writes.
const WHEN_CHARS: usize = 200;

/// The change the router asks for: in `stage`, the edge that goes to
/// `edge` now goes to `to`, with `when` as its new condition if given.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct RouteEdit {
    pub stage: String,
    /// The edge's target now. Left out, the stage's only edge, or its edge
    /// to `to` when only `when` changes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge: Option<String>,
    pub to: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub when: Option<String>,
}

impl RouteEdit {
    /// The router's `route` object, trimmed; `None` when it names no stage
    /// or no target.
    pub(super) fn from_value(v: &serde_json::Value) -> Option<RouteEdit> {
        let mut e: RouteEdit = serde_json::from_value(v.clone()).ok()?;
        let clean = |s: &str| s.trim().trim_matches('`').trim().to_string();
        e.stage = clean(&e.stage);
        e.to = clean(&e.to);
        e.edge = e.edge.map(|s| clean(&s)).filter(|s| !s.is_empty());
        e.when = e
            .when
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        (!e.stage.is_empty() && !e.to.is_empty()).then_some(e)
    }
}

/// What asking for a route change came to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Proposed {
    /// A card the owner accepts or declines.
    Card(String),
    /// The map already routes that way.
    Already(String),
    /// The change can't be made, and why.
    Refused(String),
}

/// A change derived from the map in use.
struct Derived {
    /// The map in use as text, for the card's diff.
    base: String,
    text: String,
    before: CrewMap,
    after: CrewMap,
    old: Edge,
    new: Edge,
}

enum Derive {
    Change(Box<Derived>),
    Already(String),
}

fn edge_line(stage: &str, e: &Edge) -> String {
    let mut s = format!("`{stage}` → `{}`", e.stage);
    if let Some(w) = &e.when {
        s.push_str(&format!(" when {w}"));
    }
    s
}

fn same_when(a: &Option<String>, b: &Option<String>) -> bool {
    let norm = |w: &Option<String>| w.as_deref().map(|s| s.trim().to_lowercase());
    norm(a) == norm(b)
}

/// The map revision: the file's text hashed, or `default` with no file.
fn rev_of(text: Option<&str>) -> String {
    match text {
        Some(t) => format!("f:{:016x}", apply::fnv(t)),
        None => "default".into(),
    }
}

fn map_rev(inner: &Inner, n: u32) -> String {
    rev_of(apply::stored_text(inner, n).as_deref())
}

fn pins_json(keys: &[String]) -> String {
    let mut k = keys.to_vec();
    k.sort();
    k.dedup();
    serde_json::to_string(&k).unwrap_or_else(|_| "[]".into())
}

fn pins_rev(db: &Connection, n: u32) -> String {
    format!("{:016x}", apply::fnv(&pins_json(&load_pins(db, n))))
}

/// Runs a mate works in `stage` of workspace `n` right now.
pub(super) fn live_in(db: &Connection, n: u32, stage: &str) -> u32 {
    db.query_row(
        "SELECT COUNT(*) FROM crew_claims WHERE workspace = ?1 AND stage = ?2 AND state = 'claimed'",
        params![n, stage],
        |r| r.get(0),
    )
    .unwrap_or(0)
}

fn waiting_in(db: &Connection, n: u32, stage: &str) -> u32 {
    db.query_row(
        "SELECT COUNT(*) FROM crew_queue WHERE workspace = ?1 AND stage = ?2",
        params![n, stage],
        |r| r.get(0),
    )
    .unwrap_or(0)
}

fn runs(k: u32) -> String {
    if k == 1 {
        "1 run".into()
    } else {
        format!("{k} runs")
    }
}

fn busy(stage: &str, k: u32) -> String {
    format!(
        "{} {} worked in `{stage}` right now. The change waits so no mate's handoff \
         changes under it: accept it again once {} handed off.",
        runs(k),
        if k == 1 { "is being" } else { "are being" },
        if k == 1 { "it has" } else { "they have" },
    )
}

/// Derives `edit` from workspace `n`'s map in use, under the lock.
fn derive(inner: &Inner, n: u32, edit: &RouteEdit) -> std::result::Result<Derive, String> {
    let stored = apply::stored_text(inner, n);
    let before = match &stored {
        Some(t) => crew::parse(t, None).map(|(m, _)| m).map_err(|e| {
            format!("the saved crew map doesn't parse ({e}); fix it in the editor first")
        })?,
        None => CrewMap::default_map(),
    };
    let base = pins::to_text(&before);
    let names = || {
        before
            .stages
            .iter()
            .map(|s| format!("`{}`", s.name))
            .collect::<Vec<_>>()
            .join(", ")
    };
    let stage = before.stage(&edit.stage).ok_or_else(|| {
        format!(
            "the crew map has no stage `{}` (it has {})",
            edit.stage,
            names()
        )
    })?;
    if edit.to != END && before.stage(&edit.to).is_none() {
        return Err(format!(
            "the crew map has no stage `{}` to send work to (it has {}, and `{END}`); \
             adding a stage is an edit for the map editor",
            edit.to,
            names()
        ));
    }
    if let Some(w) = &edit.when {
        if w.chars().any(char::is_control) || w.chars().count() > WHEN_CHARS {
            return Err(format!(
                "a `when` is one line of at most {WHEN_CHARS} characters"
            ));
        }
    }
    if edit.to == edit.stage {
        return Err(format!("`{}` can't hand its work to itself", edit.stage));
    }
    let edges = || {
        stage
            .to
            .iter()
            .map(|e| edge_line(&stage.name, e))
            .collect::<Vec<_>>()
            .join("; ")
    };
    let to_target = stage.to.iter().position(|e| e.stage == edit.to);
    let i = match &edit.edge {
        Some(from) => match stage.to.iter().position(|e| &e.stage == from) {
            Some(i) => i,
            None => {
                if let Some(j) = to_target {
                    let e = &stage.to[j];
                    if edit.when.is_none() || same_when(&edit.when, &e.when) {
                        return Ok(Derive::Already(format!(
                            "the map already sends that work on: {}",
                            edge_line(&stage.name, e)
                        )));
                    }
                }
                return Err(format!(
                    "`{}` has no edge to `{from}` (its edges: {})",
                    stage.name,
                    edges()
                ));
            }
        },
        None if stage.to.len() == 1 => 0,
        None => match to_target {
            Some(j) => j,
            None => {
                return Err(format!(
                    "`{}` has {} edges ({}); say which one changes",
                    stage.name,
                    stage.to.len(),
                    edges()
                ))
            }
        },
    };
    let old = stage.to[i].clone();
    let new = Edge {
        stage: edit.to.clone(),
        when: edit.when.clone().or_else(|| old.when.clone()),
        guard: old.guard.clone(),
        bounces: old.bounces,
    };
    if new.stage == old.stage && same_when(&new.when, &old.when) {
        return Ok(Derive::Already(format!(
            "the map already sends that work on: {}",
            edge_line(&stage.name, &old)
        )));
    }
    if let Some(j) = to_target.filter(|j| *j != i) {
        return Err(format!(
            "`{}` already has an edge to `{}` ({}); one stage has one edge to each stage",
            stage.name,
            edit.to,
            edge_line(&stage.name, &stage.to[j])
        ));
    }
    // First match wins: an earlier edge with no condition, or the same one,
    // takes every run this edge would.
    for e in &stage.to[..i] {
        if e.when.is_none() || same_when(&e.when, &new.when) {
            return Err(format!(
                "{} comes first and takes the same work, so the changed edge would never be used",
                edge_line(&stage.name, e)
            ));
        }
    }
    // A changed condition that a later edge already has takes that edge's
    // work first, so the later edge would never be used.
    if !same_when(&new.when, &old.when) {
        if let Some(e) = stage.to[i + 1..]
            .iter()
            .find(|e| same_when(&e.when, &new.when))
        {
            return Err(format!(
                "{} comes later with the same condition, so it would never be used",
                edge_line(&stage.name, e)
            ));
        }
    }
    if new.when.is_none() && i + 1 < stage.to.len() {
        return Err(format!(
            "with no `when`, {} would take every run and the edges after it would never be used",
            edge_line(&stage.name, &new)
        ));
    }
    let mut after = before.clone();
    if let Some(s) = after.stages.iter_mut().find(|s| s.name == edit.stage) {
        s.to[i] = new.clone();
    }
    let text = pins::to_text(&after);
    let roles = factory::known_roles(&inner.db, n);
    let (parsed, _) = crew::parse(&text, Some(&roles))?;
    // The file says exactly the change and nothing more: a `when` that
    // wrote another line (a guard, a stage) would read back differently.
    if parsed != after {
        return Err("the change doesn't read back as written".into());
    }
    Ok(Derive::Change(Box::new(Derived {
        base,
        text,
        before,
        after,
        old,
        new,
    })))
}

/// The pins after the change: the old edge's pins follow it to its new
/// target, and its changed lines are pinned, as a hand edit's are, so a
/// scan keeps what the owner asked for.
fn pins_after(keys: &[String], d: &Derived, stage: &str) -> Vec<String> {
    let old = format!("{stage}.to.{}.", d.old.stage);
    let new = format!("{stage}.to.{}.", d.new.stage);
    let mut out: Vec<String> = keys
        .iter()
        .map(|k| match k.strip_prefix(&old) {
            Some(field) => format!("{new}{field}"),
            None => k.clone(),
        })
        .collect();
    out.extend(pins::changed_keys(&d.before, &d.after));
    let have = pins::lines(&d.after);
    out.retain(|k| have.contains_key(k));
    out.sort();
    out.dedup();
    out
}

/// The card's words: the change, what it keeps and the work it touches.
fn card_line(db: &Connection, n: u32, edit: &RouteEdit, d: &Derived, keys: &[String]) -> String {
    let mut line = format!(
        "You asked Captain for a route change. Before: {}. After: {}.",
        edge_line(&edit.stage, &d.old),
        edge_line(&edit.stage, &d.new)
    );
    let mut kept = vec![];
    if let Some(g) = &d.new.guard {
        kept.push(format!("its guard `{g}`"));
    }
    if let Some(b) = d.new.bounces {
        kept.push(format!("its bounce limit {b}"));
    }
    if !kept.is_empty() {
        line.push_str(&format!(" It keeps {}.", kept.join(" and ")));
    }
    let prefix = format!("{}.to.{}.", edit.stage, d.old.stage);
    let pinned = keys.iter().filter(|k| k.starts_with(&prefix)).count();
    if pinned > 0 {
        line.push_str(" It changes an edge you edited by hand; your pinned lines move with it.");
    }
    let waiting = waiting_in(db, n, &edit.stage);
    let live = live_in(db, n, &edit.stage);
    if waiting + live > 0 {
        line.push_str(&format!(
            " {} in `{}` will take the new route when {} hand off.",
            runs(waiting + live),
            edit.stage,
            if waiting + live == 1 { "it" } else { "they" }
        ));
    }
    line.push_str(&apply::empty_note(db, n, &d.after));
    line.push_str(" Nothing changes until you accept it.");
    line
}

/// A route undo or apply left half done by a restart: finish it or roll it
/// back from what the file holds now.
pub(super) fn recover(inner: &Inner, n: u32) {
    type Row = (String, String, Option<String>, String, String, String);
    let row: Option<Row> = inner
        .db
        .query_row(
            "SELECT card, state, before_text, before_pins, after_rev, after_pins
             FROM crew_map_route_undo WHERE workspace = ?1 AND state <> 'applied'",
            [n],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )
        .optional()
        .ok()
        .flatten();
    let Some((card, state, before, before_pins, after_rev, after_pins)) = row else {
        return;
    };
    let now = map_rev(inner, n);
    let keys = |j: &str| serde_json::from_str::<Vec<String>>(j).unwrap_or_default();
    let db = &inner.db;
    let drop_row = || {
        let _ = db.execute("DELETE FROM crew_map_route_undo WHERE workspace = ?1", [n]);
    };
    match state.as_str() {
        "applying" if now == after_rev => {
            let _ = store_pins(db, n, &keys(&after_pins));
            let _ = db.execute(
                "UPDATE crew_map_route_undo SET state = 'applied', prev = NULL WHERE workspace = ?1",
                [n],
            );
            router_chat::set_map_card(db, &card, "map_accepted");
            let _ = db.execute("DELETE FROM crew_map_proposals WHERE card = ?1", [&card]);
        }
        "undoing" if now == rev_of(before.as_deref()) => {
            let _ = store_pins(db, n, &keys(&before_pins));
            drop_row();
            router_chat::set_map_card(db, &card, "map_undone");
        }
        "undoing" if now == after_rev => {
            let _ = db.execute(
                "UPDATE crew_map_route_undo SET state = 'applied' WHERE workspace = ?1",
                [n],
            );
        }
        // The write never landed: nothing of this change is on disk, and
        // the change it would have replaced stays undoable.
        "applying" => put_back_prev(inner, n),
        // Something else wrote since: nothing of this change is on disk to
        // finish or undo.
        _ => drop_row(),
    }
}

/// The applied route change of workspace `n`, as the JSON object a new
/// change keeps in `prev` until its own write lands.
fn applied_row(db: &Connection, n: u32) -> Option<String> {
    db.query_row(
        "SELECT json_object('card', card, 'stage', stage, 'route', route,
           'before_text', before_text, 'before_pins', before_pins,
           'after_rev', after_rev, 'after_pins', after_pins, 'at', at)
         FROM crew_map_route_undo WHERE workspace = ?1 AND state = 'applied'",
        [n],
        |r| r.get(0),
    )
    .optional()
    .ok()
    .flatten()
}

/// A route change of workspace `n` didn't write the map: puts back the
/// applied change it would have replaced, when the map is still the one
/// that change wrote, and otherwise drops the row.
fn put_back_prev(inner: &Inner, n: u32) {
    let db = &inner.db;
    let prev_rev: Option<String> = db
        .query_row(
            "SELECT json_extract(prev, '$.after_rev') FROM crew_map_route_undo
             WHERE workspace = ?1 AND prev IS NOT NULL",
            [n],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten();
    if prev_rev.is_some_and(|rev| rev == map_rev(inner, n)) {
        let _ = db.execute(
            "UPDATE crew_map_route_undo SET
               state = 'applied',
               card = json_extract(prev, '$.card'),
               stage = json_extract(prev, '$.stage'),
               route = json_extract(prev, '$.route'),
               before_text = json_extract(prev, '$.before_text'),
               before_pins = json_extract(prev, '$.before_pins'),
               after_rev = json_extract(prev, '$.after_rev'),
               after_pins = json_extract(prev, '$.after_pins'),
               at = json_extract(prev, '$.at'),
               prev = NULL
             WHERE workspace = ?1",
            [n],
        );
    } else {
        let _ = db.execute("DELETE FROM crew_map_route_undo WHERE workspace = ?1", [n]);
    }
}

/// The route change workspace `n` can undo, as a line for the app.
pub(super) fn undo_line(db: &Connection, n: u32) -> Option<String> {
    let (stage, route): (String, String) = db
        .query_row(
            "SELECT stage, route FROM crew_map_route_undo WHERE workspace = ?1 AND state = 'applied'",
            [n],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .ok()
        .flatten()?;
    let e: RouteEdit = serde_json::from_str(&route).ok()?;
    Some(format!(
        "Put `{stage}` → `{}` back to `{}`",
        e.to,
        e.edge.unwrap_or_else(|| e.to.clone())
    ))
}

impl Core {
    /// Drafts `edit` against workspace `n`'s map and posts it as the map
    /// proposal card, whatever the map mode.
    pub(super) fn propose_route(&self, n: u32, edit: &RouteEdit) -> Proposed {
        if let Err(e) = workspaces::check_n(n) {
            return Proposed::Refused(e.to_string());
        }
        let inner = self.lock();
        recover(&inner, n);
        let d = match derive(&inner, n, edit) {
            Err(e) => return Proposed::Refused(e),
            Ok(Derive::Already(why)) => return Proposed::Already(why),
            Ok(Derive::Change(d)) => d,
        };
        // Name the edge the card changes, so the undo line and a recheck
        // read the same edge whatever the router left out.
        let fixed = RouteEdit {
            edge: Some(d.old.stage.clone()),
            when: (!same_when(&d.new.when, &d.old.when))
                .then(|| d.new.when.clone())
                .flatten(),
            ..edit.clone()
        };
        let keys = load_pins(&inner.db, n);
        let line = card_line(&inner.db, n, &fixed, &d, &keys);
        let meta = apply::RouteMeta {
            route: serde_json::to_string(&fixed).unwrap_or_default(),
            map_rev: map_rev(&inner, n),
            pins_rev: pins_rev(&inner.db, n),
            base: d.base.clone(),
        };
        match apply::post_proposal_with(&inner.db, n, &line, &d.text, Some(&meta)) {
            Ok(Some(card)) => {
                Self::audit(
                    &inner,
                    "crew_map_route_proposed",
                    None,
                    &format!("{n} {}", meta.route),
                );
                Proposed::Card(card)
            }
            Ok(None) => Proposed::Refused("the card couldn't be posted".into()),
            Err(e) => Proposed::Refused(e.to_string()),
        }
    }

    /// Accepts the route card `card` of workspace `n`: rechecks it and
    /// writes it, with the before-image for undo, all under one lock.
    pub(super) fn accept_map_route(&self, n: u32, card: &str) -> Result<MapProposalAnswered> {
        {
            let mut inner = self.lock();
            recover(&inner, n);
            router_chat::open_map_card(&inner.db, n, card, "map_proposal")?;
            let row: Option<(String, String, String)> = inner
                .db
                .query_row(
                    "SELECT route, map_rev, pins_rev FROM crew_map_proposals
                     WHERE card = ?1 AND workspace = ?2 AND route IS NOT NULL",
                    params![card, n],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            let Some((route, was_map, was_pins)) = row else {
                return Err(CoreError::NotFound(format!(
                    "card `{card}` is not a route change of workspace {n}"
                )));
            };
            let edit: RouteEdit = serde_json::from_str(&route)
                .map_err(|e| CoreError::Internal(anyhow::anyhow!("route card `{card}`: {e}")))?;
            let stale = |why: &str| {
                router_chat::set_map_card(&inner.db, card, "map_superseded");
                let _ = inner
                    .db
                    .execute("DELETE FROM crew_map_proposals WHERE card = ?1", [card]);
                CoreError::Conflict(format!(
                    "{why} since this card was drafted, so it no longer applies: ask Captain again"
                ))
            };
            if map_rev(&inner, n) != was_map {
                return Err(stale("the crew map changed"));
            }
            if pins_rev(&inner.db, n) != was_pins {
                return Err(stale("your pinned lines changed"));
            }
            let d = match derive(&inner, n, &edit) {
                Ok(Derive::Change(d)) => d,
                Ok(Derive::Already(why)) => return Err(stale(&why)),
                Err(e) => return Err(CoreError::Conflict(e)),
            };
            let live = live_in(&inner.db, n, &edit.stage);
            if live > 0 {
                return Err(CoreError::Conflict(busy(&edit.stage, live)));
            }
            let before_text = apply::stored_text(&inner, n);
            let before_pins = load_pins(&inner.db, n);
            let after_pins = pins_after(&before_pins, &d, &edit.stage);
            // The applied change this one replaces stays in `prev` until
            // the write lands, so a failed write leaves it undoable.
            let prev = applied_row(&inner.db, n);
            inner.db.execute(
                "INSERT OR REPLACE INTO crew_map_route_undo
                   (workspace, card, state, stage, route, before_text, before_pins,
                    after_rev, after_pins, at, prev)
                 VALUES (?1, ?2, 'applying', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    n,
                    card,
                    edit.stage,
                    route,
                    before_text,
                    pins_json(&before_pins),
                    rev_of(Some(&d.text)),
                    pins_json(&after_pins),
                    super::now_ms(),
                    prev
                ],
            )?;
            if let Err(e) = Self::save_map_locked(&mut inner, n, &d.text) {
                put_back_prev(&inner, n);
                return Err(e);
            }
            store_pins(&inner.db, n, &after_pins)?;
            inner.db.execute(
                "UPDATE crew_map_route_undo SET state = 'applied', prev = NULL WHERE workspace = ?1",
                [n],
            )?;
            router_chat::set_map_card(&inner.db, card, "map_accepted");
            let _ = inner
                .db
                .execute("DELETE FROM crew_map_proposals WHERE card = ?1", [card]);
            Self::audit(&inner, "crew_map_route", None, &format!("{n} {route}"));
        }
        self.emit_workspace(n)?;
        self.flush_router_chat();
        Ok(MapProposalAnswered {
            state: "accepted".into(),
            map: self.crew_map_file(n)?,
        })
    }

    /// Undoes workspace `n`'s last accepted route change, when nothing has
    /// written the map or its pins since and no mate works its stage.
    /// `None` when there is no route change to undo.
    pub(super) fn undo_map_route(&self, n: u32) -> Option<Result<CrewMapFile>> {
        let res = {
            let mut inner = self.lock();
            recover(&inner, n);
            type Row = (String, String, Option<String>, String, String, String);
            let row: Option<Row> = inner
                .db
                .query_row(
                    "SELECT card, stage, before_text, before_pins, after_rev, after_pins
                     FROM crew_map_route_undo WHERE workspace = ?1 AND state = 'applied'",
                    [n],
                    |r| {
                        Ok((
                            r.get(0)?,
                            r.get(1)?,
                            r.get(2)?,
                            r.get(3)?,
                            r.get(4)?,
                            r.get(5)?,
                        ))
                    },
                )
                .optional()
                .ok()
                .flatten();
            let (card, stage, before, before_pins, after_rev, after_pins) = row?;
            Some(Self::undo_map_route_locked(
                &mut inner,
                n,
                (&card, &stage, before.as_deref(), &before_pins),
                (&after_rev, &after_pins),
            ))
        };
        match res {
            Some(Ok(())) => {
                if let Err(e) = self.emit_workspace(n) {
                    return Some(Err(e));
                }
                self.flush_router_chat();
                Some(self.crew_map_file(n))
            }
            Some(Err(e)) => Some(Err(e)),
            None => None,
        }
    }

    fn undo_map_route_locked(
        inner: &mut Inner,
        n: u32,
        (card, stage, before, before_pins): (&str, &str, Option<&str>, &str),
        (after_rev, after_pins): (&str, &str),
    ) -> Result<()> {
        let gone = |inner: &Inner, why: &str| {
            let _ = inner
                .db
                .execute("DELETE FROM crew_map_route_undo WHERE workspace = ?1", [n]);
            CoreError::Conflict(format!(
                "{why} after the route change, so undoing it would throw that away: \
                 change it back in the map editor"
            ))
        };
        if map_rev(inner, n) != after_rev {
            return Err(gone(inner, "the crew map changed"));
        }
        if pins_json(&load_pins(&inner.db, n)) != after_pins {
            return Err(gone(inner, "your pinned lines changed"));
        }
        let live = live_in(&inner.db, n, stage);
        if live > 0 {
            return Err(CoreError::Conflict(busy(stage, live)));
        }
        inner.db.execute(
            "UPDATE crew_map_route_undo SET state = 'undoing' WHERE workspace = ?1",
            [n],
        )?;
        let wrote = match before {
            Some(text) => Self::save_map_locked(inner, n, text).map(|_| ()),
            None => Self::reset_map_locked(inner, n),
        };
        if let Err(e) = wrote {
            let _ = inner.db.execute(
                "UPDATE crew_map_route_undo SET state = 'applied' WHERE workspace = ?1",
                [n],
            );
            return Err(e);
        }
        let keys: Vec<String> = serde_json::from_str(before_pins).unwrap_or_default();
        store_pins(&inner.db, n, &keys)?;
        inner
            .db
            .execute("DELETE FROM crew_map_route_undo WHERE workspace = ?1", [n])?;
        router_chat::set_map_card(&inner.db, card, "map_undone");
        Self::audit(inner, "crew_map_route_undo", None, &format!("{n} {card}"));
        Ok(())
    }
}
