//! Daily budgets in US dollars, per mate and per workspace (#825). What a
//! turn cost comes from the agent (the Agent SDK's result carries it); any
//! engine reports it the same way, through [`Core::record_spend`], so a
//! gateway's cost tracking (#835) feeds the same limits.
//!
//! Limits are rows of three scopes: `profile` (the default for each mate of
//! that profile), `mate` (an override, which wins) and `workspace` (all its
//! mates together). A day is a UTC day. When a turn's cost takes a mate or
//! its workspace past its limit, the mate is held after that turn: its new
//! messages wait undelivered, the running turn is never cut, and a card in
//! the router chat tells the owner. The owner resumes it for the rest of
//! the day (`POST /v1/mates/{id}/budget/resume`, or the workspace's), or
//! tomorrow does. A message already handed to the worker before the hold
//! still runs; the hold is in memory, so a ttyld restart lifts it until the
//! next turn's cost trips it again. Nothing is limited until a row is set.

use rusqlite::{params, Connection, OptionalExtension};
use ttyl_api::api::{BudgetCap, BudgetLine, BudgetView};

use super::{now_ms, router_chat, second, Core, CoreError, Inner, Result};

const DAY_MS: i64 = 86_400_000;
const SCOPES: [&str; 3] = ["profile", "workspace", "mate"];

fn day_of(now: i64) -> i64 {
    now.div_euclid(DAY_MS)
}

fn limit(db: &Connection, scope: &str, key: &str) -> Option<f64> {
    db.query_row(
        "SELECT budget_usd FROM budgets WHERE scope = ?1 AND key = ?2",
        params![scope, key],
        |r| r.get(0),
    )
    .optional()
    .ok()
    .flatten()
}

fn mate_spent(db: &Connection, day: i64, id: &str) -> f64 {
    db.query_row(
        "SELECT COALESCE(SUM(usd), 0) FROM spend WHERE day = ?1 AND mate_id = ?2",
        params![day, id],
        |r| r.get(0),
    )
    .unwrap_or(0.0)
}

fn workspace_spent(db: &Connection, day: i64, n: u32) -> f64 {
    db.query_row(
        "SELECT COALESCE(SUM(usd), 0) FROM spend WHERE day = ?1 AND workspace = ?2",
        params![day, n],
        |r| r.get(0),
    )
    .unwrap_or(0.0)
}

fn usd(v: f64) -> String {
    format!("${v:.2}")
}

impl Inner {
    /// Whether `l` is held by either its own daily budget or its workspace's.
    /// A second worker spends its mate's.
    pub(super) fn is_mate_budget_paused(&self, l: &super::Live) -> bool {
        let mate = self.live.get(l.rec.mate_id()).unwrap_or(l);
        mate.budget_paused.is_some() || self.budget_ws_paused.contains_key(&l.rec.workspace)
    }
}

impl Core {
    /// Adds `cost` dollars to a mate's day, and holds it (or its whole
    /// workspace) when that crosses a limit. Called with the lock held, at
    /// the end of a turn.
    pub(super) fn record_spend(&self, inner: &mut Inner, mate_id: &str, cost: f64, now: i64) {
        if !cost.is_finite() || cost <= 0.0 {
            return;
        }
        let mate = second::mate_of(&inner.db, mate_id);
        let mate_id = mate.as_str();
        let Some((n, profile)) = inner
            .live
            .get(mate_id)
            .map(|l| (l.rec.workspace, l.rec.profile.clone()))
        else {
            return;
        };
        let day = day_of(now);
        let saved = inner.db.execute(
            "INSERT INTO spend (day, mate_id, workspace, usd) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(day, mate_id) DO UPDATE SET usd = usd + excluded.usd",
            params![day, mate_id, n, cost],
        );
        if saved.is_err() {
            return;
        }
        let db = &inner.db;
        let mate_cap = limit(db, "mate", mate_id).or_else(|| limit(db, "profile", &profile));
        let mate_over = mate_cap
            .map(|c| (c, mate_spent(db, day, mate_id)))
            .filter(|(c, s)| s >= c);
        let ws_over = limit(db, "workspace", &n.to_string())
            .map(|c| (c, workspace_spent(db, day, n)))
            .filter(|(c, s)| s >= c);
        let ws_ok =
            inner.budget_resumed.get(&n) == Some(&day) || inner.budget_ws_paused.contains_key(&n);
        let mate_ok = inner
            .live
            .get(mate_id)
            .is_some_and(|l| l.budget_resumed_day == Some(day) || l.budget_paused.is_some());

        if let (Some((cap, spent)), false) = (ws_over, ws_ok) {
            let text = format!(
                "Workspace {n} spent {} today, past its {} daily budget. Its mates are held \
                 after their current turn. Resume them for today at \
                 `POST /v1/workspaces/{n}/budget/resume`, or raise the budget.",
                usd(spent),
                usd(cap)
            );
            let card = router_chat::post_map_card(&inner.db, n, "budget_paused", &text);
            inner.budget_ws_paused.insert(n, (day, card));
        }
        if let (Some((cap, spent)), false) = (mate_over, mate_ok) {
            // Inside bounds that allow it, the Captain moves it to another
            // agent until tomorrow instead (core/steer_rules.rs), and the
            // budget doesn't hold it again today.
            let said = format!("{} of {}", usd(spent), usd(cap));
            if self.switch_on_cap(inner, mate_id, (day + 1) * DAY_MS, &said) {
                if let Some(l) = inner.live.get_mut(mate_id) {
                    l.budget_resumed_day = Some(day);
                }
                return;
            }
            let label = inner
                .live
                .get(mate_id)
                .map_or_else(|| mate_id.to_owned(), |l| l.label());
            let text = format!(
                "{label} spent {} today, past its {} daily budget. It is held after this turn. \
                 Resume it for today at `POST /v1/mates/{mate_id}/budget/resume`, or raise the \
                 budget.",
                usd(spent),
                usd(cap)
            );
            let card = router_chat::post_map_card(&inner.db, n, "budget_paused", &text);
            if let Some(l) = inner.live.get_mut(mate_id) {
                l.budget_paused = Some((day, card));
            }
        }
    }

    /// From the tick: a hold ends with its day.
    pub(super) fn tick_budget(&self, now: i64) {
        let day = day_of(now);
        let mut inner = self.lock();
        let ended_ws: Vec<u32> = inner
            .budget_ws_paused
            .iter()
            .filter(|(_, (d, _))| *d < day)
            .map(|(&n, _)| n)
            .collect();
        let ended_mates: Vec<String> = inner
            .live
            .values()
            .filter(|l| l.budget_paused.as_ref().is_some_and(|(d, _)| *d < day))
            .map(|l| l.rec.id.clone())
            .collect();
        inner.budget_resumed.retain(|_, d| *d >= day);
        for n in ended_ws {
            self.release_workspace_hold(&mut inner, n, "budget_ended");
        }
        for id in ended_mates {
            self.release_mate_hold(&mut inner, &id, "budget_ended");
        }
    }

    /// Delivers waiting messages for `id` if neither its own hold nor its
    /// workspace's hold is still active.
    fn deliver_if_unpaused(&self, inner: &mut Inner, id: &str) {
        let still_paused = inner
            .live
            .get(id)
            .is_none_or(|l| l.closing || inner.is_mate_budget_paused(l));
        if still_paused {
            return;
        }
        if super::sleep::pending(inner, id, now_ms()) {
            self.wake(inner, id);
            self.revive(inner, id);
        }
        let _ = self.flush(inner, id);
        self.refresh(inner, id, true);
    }

    /// Lifts a mate's own hold, settles its card, and delivers what waited for
    /// it and its second workers unless its workspace is also held.
    fn release_mate_hold(&self, inner: &mut Inner, id: &str, state: &str) {
        let Some((_, card)) = inner.live.get_mut(id).and_then(|l| l.budget_paused.take()) else {
            return;
        };
        if let Some(card) = card {
            router_chat::set_map_card(&inner.db, &card, state);
        }
        self.deliver_if_unpaused(inner, id);
        let beside: Vec<String> = second::open(inner, id)
            .iter()
            .map(|l| l.rec.id.clone())
            .collect();
        for id in beside {
            self.deliver_if_unpaused(inner, &id);
        }
    }

    /// Lifts a workspace's hold, settles its shared card, and delivers what
    /// waited for every mate in that workspace not held by its own limit.
    fn release_workspace_hold(&self, inner: &mut Inner, n: u32, state: &str) {
        let Some((_, card)) = inner.budget_ws_paused.remove(&n) else {
            return;
        };
        if let Some(card) = card {
            router_chat::set_map_card(&inner.db, &card, state);
        }
        let ids: Vec<String> = inner
            .live
            .values()
            .filter(|l| !l.closing && l.rec.workspace == n)
            .map(|l| l.rec.id.clone())
            .collect();
        for id in ids {
            self.deliver_if_unpaused(inner, &id);
        }
    }

    /// Lets one mate, or every mate of workspace `n`, carry on until the day
    /// ends.
    pub fn resume_budget(&self, mate: Option<&str>, workspace: Option<u32>) -> Result<BudgetView> {
        let day = day_of(now_ms());
        {
            let mut inner = self.lock();
            match (mate, workspace) {
                (Some(m), _) => {
                    let id = inner
                        .live
                        .get(m)
                        .filter(|l| !l.closing)
                        .map(|l| l.rec.mate_id().to_owned())
                        .ok_or_else(|| CoreError::NotFound(format!("no open mate `{m}`")))?;
                    if let Some(l) = inner.live.get_mut(&id) {
                        l.budget_resumed_day = Some(day);
                    }
                    self.release_mate_hold(&mut inner, &id, "budget_resumed");
                }
                (None, Some(n)) => {
                    super::workspaces::check_n(n)?;
                    let exists = inner
                        .db
                        .query_row("SELECT 1 FROM workspaces WHERE n = ?1", [n], |_| Ok(()))
                        .optional()?
                        .is_some()
                        || inner
                            .live
                            .values()
                            .any(|l| !l.closing && l.rec.workspace == n)
                        || inner.budget_ws_paused.contains_key(&n);
                    if !exists {
                        return Err(CoreError::NotFound(format!("no workspace {n}")));
                    }
                    inner.budget_resumed.insert(n, day);
                    self.release_workspace_hold(&mut inner, n, "budget_resumed");
                }
                (None, None) => {}
            }
        }
        self.drain_queues();
        self.flush_router_chat();
        self.switch_due(None);
        self.budget()
    }

    /// The limits and today's spend.
    pub fn budget(&self) -> Result<BudgetView> {
        let inner = self.lock();
        let db = &inner.db;
        let day = day_of(now_ms());
        let caps = db
            .prepare("SELECT scope, key, budget_usd FROM budgets ORDER BY scope, key")?
            .query_map([], |r| {
                Ok(BudgetCap {
                    scope: r.get(0)?,
                    key: r.get(1)?,
                    budget_usd: r.get(2)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut today = Vec::new();
        let rows: Vec<(String, u32, f64)> = db
            .prepare("SELECT mate_id, workspace, usd FROM spend WHERE day = ?1 ORDER BY mate_id")?
            .query_map([day], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut spaces: std::collections::BTreeMap<u32, f64> = Default::default();
        for (id, n, spent) in rows {
            *spaces.entry(n).or_default() += spent;
            let profile = inner.live.get(&id).map(|l| l.rec.profile.clone());
            today.push(BudgetLine {
                scope: "mate".into(),
                budget_usd: limit(db, "mate", &id)
                    .or_else(|| profile.and_then(|p| limit(db, "profile", &p))),
                paused: inner
                    .live
                    .get(&id)
                    .is_some_and(|l| inner.is_mate_budget_paused(l)),
                spent_usd: spent,
                key: id,
            });
        }
        for (n, spent) in spaces {
            today.push(BudgetLine {
                scope: "workspace".into(),
                key: n.to_string(),
                spent_usd: spent,
                budget_usd: limit(db, "workspace", &n.to_string()),
                paused: inner.budget_ws_paused.contains_key(&n),
            });
        }
        Ok(BudgetView { day, caps, today })
    }

    /// Sets (or, with no `budget_usd`, removes) one limit.
    pub fn put_budget(&self, cap: BudgetCap) -> Result<BudgetView> {
        if !SCOPES.contains(&cap.scope.as_str()) {
            return Err(CoreError::BadRequest(
                "scope is `profile`, `workspace` or `mate`".into(),
            ));
        }
        let key = cap.key.trim();
        if key.is_empty() {
            return Err(CoreError::BadRequest("key is empty".into()));
        }
        if cap.scope == "workspace"
            && key
                .parse::<u32>()
                .ok()
                .filter(|&n| n >= 1 && n.to_string() == key)
                .is_none()
        {
            return Err(CoreError::BadRequest(
                "workspace key is a workspace number starting from 1".into(),
            ));
        }
        if cap.budget_usd.is_some_and(|b| !b.is_finite() || b <= 0.0) {
            return Err(CoreError::BadRequest(
                "a budget is more than 0 dollars".into(),
            ));
        }
        let day = day_of(now_ms());
        {
            let mut inner = self.lock();
            match cap.budget_usd {
                Some(b) => inner.db.execute(
                    "INSERT INTO budgets (scope, key, budget_usd) VALUES (?1, ?2, ?3)
                     ON CONFLICT(scope, key) DO UPDATE SET budget_usd = excluded.budget_usd",
                    params![cap.scope, key, b],
                )?,
                None => inner.db.execute(
                    "DELETE FROM budgets WHERE scope = ?1 AND key = ?2",
                    params![cap.scope, key],
                )?,
            };
            let release_ws: Vec<u32> = inner
                .budget_ws_paused
                .iter()
                .filter(|(&n, (hold_day, _))| {
                    let spent = workspace_spent(&inner.db, *hold_day, n);
                    *hold_day < day
                        || limit(&inner.db, "workspace", &n.to_string()).is_none_or(|c| spent < c)
                })
                .map(|(&n, _)| n)
                .collect();
            for n in release_ws {
                self.release_workspace_hold(&mut inner, n, "budget_resumed");
            }
            let release_mates: Vec<String> = inner
                .live
                .values()
                .filter_map(|l| {
                    let (hold_day, _) = l.budget_paused.as_ref()?;
                    let eff_cap = limit(&inner.db, "mate", &l.rec.id)
                        .or_else(|| limit(&inner.db, "profile", &l.rec.profile));
                    let spent = mate_spent(&inner.db, *hold_day, &l.rec.id);
                    (*hold_day < day || eff_cap.is_none_or(|c| spent < c)).then(|| l.rec.id.clone())
                })
                .collect();
            for id in release_mates {
                self.release_mate_hold(&mut inner, &id, "budget_resumed");
            }
        }
        self.drain_queues();
        self.flush_router_chat();
        self.switch_due(None);
        self.budget()
    }
}
