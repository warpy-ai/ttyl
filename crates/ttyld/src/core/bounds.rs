//! The crew's bounds (docs/CREW-STEERING.md): the range of permission,
//! effort and models the Captain (the router in code) may move a
//! workspace's mates within. The owner sets them in the Captain chat, by a
//! proposed card or by hand. A mate outside them moves to the nearest
//! allowed value when its next turn starts, through the same path as an
//! owner's `PATCH`, never mid-turn; a pinned mate never moves.

use ttyl_api::api::{
    AgentView, Bounds, BoundsAnswer, CrewBounds, ModelView, PutCrewBounds, RouterSteer,
};

use super::steer::{Settings, CAPTAIN};
use super::*;
use crate::agents::{self, Agent};

/// The modes from least to most a mate may do on its own.
const MODES: [PermissionMode; 4] = [
    PermissionMode::Plan,
    PermissionMode::Ask,
    PermissionMode::AcceptEdits,
    PermissionMode::Auto,
];

/// A proposed card's buttons.
const CARD_OPTIONS: [&str; 2] = ["Set bounds", "Not now"];

pub(super) fn mode_rank(m: PermissionMode) -> usize {
    MODES.iter().position(|x| *x == m).unwrap_or(0)
}

pub(super) fn effort_rank(e: &str) -> Option<usize> {
    EFFORT_LEVELS.iter().position(|l| *l == e)
}

/// Checks bounds as the owner or the Captain sent them.
pub(super) fn check(b: &Bounds) -> Result<()> {
    let bad = |m: String| Err(CoreError::BadRequest(m));
    let (Some(lo), Some(hi)) = (effort_rank(&b.effort_min), effort_rank(&b.effort_max)) else {
        return bad(format!(
            "the effort range takes {}",
            EFFORT_LEVELS.join(", ")
        ));
    };
    if lo > hi {
        return bad(format!(
            "the effort range starts at {} and ends below it, at {}",
            b.effort_min, b.effort_max
        ));
    }
    if b.max_mode == PermissionMode::Auto && b.rules.ask_before_auto {
        return bad("Auto can't be the highest mode while the Captain asks before Auto".into());
    }
    if b.models.is_empty() {
        return bad("the bounds allow no model: name at least one".into());
    }
    for m in &b.models {
        if agents::by_id(m).is_none() && agents::check_model(m).is_err() {
            return bad(format!("`{m}` isn't a model or an agent"));
        }
    }
    Ok(())
}

/// Whether an entry of `Bounds.models` allows a mate's `model`. An agent's
/// id allows each of its models; `claude` also allows the profile's own.
fn allows(entry: &str, model: Option<&str>) -> bool {
    match model {
        None => entry == "claude",
        Some(m) => {
            m == entry || (agents::by_id(entry).is_some() && agents::agent_of(model).id == entry)
        }
    }
}

pub(super) fn allowed(b: &Bounds, model: Option<&str>) -> bool {
    b.models.iter().any(|e| allows(e, model))
}

/// Claude Code, Codex, and the agents ttyl reaches over ACP.
fn family(a: &Agent) -> &'static str {
    match a.id {
        "claude" | "codex" => a.id,
        _ => "acp",
    }
}

/// The model `model` names, as an agent offers it, if any does.
fn offered<'a>(agents: &'a [AgentView], model: Option<&str>) -> Option<&'a ModelView> {
    agents
        .iter()
        .flat_map(|a| &a.models)
        .find(|m| m.id.as_deref() == model)
}

/// The allowed model closest to `model` that this Mac has, if one is: of
/// the same agent, else the same family, else with the closest meters,
/// else the first. `other_than` leaves out one agent's models.
pub(super) fn nearest_model(
    b: &Bounds,
    model: Option<&str>,
    agents: &[AgentView],
    other_than: Option<&str>,
) -> Option<Option<String>> {
    let here = agents::agent_of(model);
    let meters = offered(agents, model).and_then(|m| Some((m.intelligence?, m.speed?)));
    // Each allowed model this Mac has, with its intelligence and speed.
    type Meters = Option<(u8, u8)>;
    let mut candidates: Vec<(Option<String>, Meters)> = Vec::new();
    for view in agents.iter().filter(|a| a.installed) {
        for m in &view.models {
            if allowed(b, m.id.as_deref()) {
                let meters = m.intelligence.zip(m.speed);
                candidates.push((m.id.clone(), meters));
            }
        }
    }
    // A model named in full that the agent didn't list still counts when
    // its agent is here.
    for entry in b.models.iter().filter(|e| agents::by_id(e).is_none()) {
        let agent = agents::agent_of(Some(entry));
        let here = agents.iter().any(|a| a.installed && a.id == agent.id);
        if here
            && !candidates
                .iter()
                .any(|(id, _)| id.as_deref() == Some(entry))
        {
            candidates.push((Some(entry.clone()), None));
        }
    }
    candidates
        .into_iter()
        .enumerate()
        .filter(|(_, (id, _))| other_than.is_none_or(|o| agents::agent_of(id.as_deref()).id != o))
        .min_by_key(|(i, (id, theirs))| {
            let there = agents::agent_of(id.as_deref());
            let tier = if there.id == here.id {
                0
            } else if family(there) == family(here) {
                1
            } else {
                2
            };
            let distance = match (meters, theirs) {
                (Some((i0, s0)), Some((i1, s1))) => (i0.abs_diff(*i1), s0.abs_diff(*s1)),
                _ => (u8::MAX, u8::MAX),
            };
            (tier, distance, *i)
        })
        .map(|(_, (id, _))| id)
}

/// What moves `rec` inside `b`, one field per change; empty when it is
/// inside. `auto` is Auto the owner allowed for the run it holds.
/// `agents` is read only when its model is outside.
fn clamp(
    b: &Bounds,
    rec: &Record,
    auto: bool,
    agents: impl FnOnce() -> Vec<AgentView>,
) -> Vec<Settings> {
    let mut out = Vec::new();
    let max_mode = if auto {
        PermissionMode::Auto
    } else {
        b.max_mode
    };
    if mode_rank(rec.permission_mode) > mode_rank(max_mode) {
        out.push(Settings {
            mode: Some(max_mode),
            ..Default::default()
        });
    }
    let agent = agents::agent_of(rec.model.as_deref());
    if let Some(e) = rec.effort.as_deref().filter(|_| agent.effort) {
        let (lo, hi) = (
            effort_rank(&b.effort_min).unwrap_or(0),
            effort_rank(&b.effort_max).unwrap_or(EFFORT_LEVELS.len() - 1),
        );
        if let Some(r) = effort_rank(e) {
            let to = r.clamp(lo, hi);
            if to != r {
                out.push(Settings {
                    effort: Some(Some(EFFORT_LEVELS[to].to_owned())),
                    ..Default::default()
                });
            }
        }
    }
    if !allowed(b, rec.model.as_deref()) {
        let agents = agents();
        if let Some(to) = nearest_model(b, rec.model.as_deref(), &agents, None) {
            out.push(Settings {
                model: Some(to),
                ..Default::default()
            });
        }
    }
    out
}

pub(super) fn mode_label(m: PermissionMode) -> &'static str {
    match m {
        PermissionMode::Plan => "Plan only",
        PermissionMode::Ask => "Ask first",
        PermissionMode::AcceptEdits => "Accept edits",
        PermissionMode::Auto => "Auto",
    }
}

/// `None` is the model's own default, which the wheel calls auto.
pub(super) fn effort_label(e: Option<&str>) -> String {
    match e {
        None => "Auto".into(),
        Some("xhigh") => "XHigh".into(),
        Some(e) => {
            let mut c = e.chars();
            c.next()
                .map(|f| f.to_uppercase().chain(c).collect())
                .unwrap_or_default()
        }
    }
}

/// A model as its picker names it, with its effort when its agent takes
/// one: `GPT-5.5 · High`.
pub(super) fn model_label(
    model: Option<&str>,
    effort: Option<&str>,
    agents: &[AgentView],
) -> String {
    let name = offered(agents, model)
        .map(|m| m.label.clone())
        .unwrap_or_else(|| model.unwrap_or("Default").to_owned());
    match effort.filter(|_| agents::agent_of(model).effort) {
        Some(e) => format!("{name} · {}", effort_label(Some(e))),
        None => name,
    }
}

/// The bounds in one line: `permission → accept edits · effort low → xhigh
/// · models opus, codex`.
fn summary(b: &Bounds) -> String {
    format!(
        "permission → {} · effort {} → {} · models {}",
        mode_label(b.max_mode).to_lowercase(),
        b.effort_min,
        b.effort_max,
        b.models.join(", ")
    )
}

/// A workspace's bounds as stored.
#[derive(Default)]
struct Row {
    bounds: Option<Bounds>,
    previous: Option<Bounds>,
    can_undo: bool,
    /// The chat line of the last set, which an undo marks `undone`.
    set_line: Option<String>,
}

fn load(db: &Connection, n: u32) -> rusqlite::Result<Row> {
    let parse = |s: Option<String>| s.and_then(|s| serde_json::from_str(&s).ok());
    Ok(db
        .query_row(
            "SELECT bounds, previous, can_undo, set_line FROM crew_bounds WHERE workspace = ?1",
            [n],
            |r| {
                Ok(Row {
                    bounds: parse(r.get(0)?),
                    previous: parse(r.get(1)?),
                    can_undo: r.get::<_, i64>(2)? != 0,
                    set_line: r.get(3)?,
                })
            },
        )
        .optional()?
        .unwrap_or_default())
}

fn save(db: &Connection, n: u32, row: &Row) -> rusqlite::Result<()> {
    let json = |b: &Option<Bounds>| b.as_ref().and_then(|b| serde_json::to_string(b).ok());
    db.execute(
        "INSERT INTO crew_bounds (workspace, bounds, previous, can_undo, set_line)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(workspace) DO UPDATE SET bounds = ?2, previous = ?3, can_undo = ?4,
                                              set_line = ?5",
        params![
            n,
            json(&row.bounds),
            json(&row.previous),
            row.can_undo,
            row.set_line
        ],
    )?;
    Ok(())
}

/// Workspace `n`'s bounds, if it has any.
pub(super) fn current(db: &Connection, n: u32) -> Option<Bounds> {
    load(db, n).ok().and_then(|r| r.bounds)
}

/// A mate's name as the chat says it.
fn name(rec: &Record) -> String {
    rec.name
        .clone()
        .unwrap_or_else(|| format!("#{}", rec.number))
}

impl Core {
    /// `GET /v1/workspaces/{n}/crew/bounds`.
    pub fn crew_bounds(&self, n: u32) -> Result<CrewBounds> {
        workspaces::check_n(n)?;
        let row = load(&self.lock().db, n)?;
        Ok(CrewBounds {
            workspace: n,
            bounds: row.bounds,
            can_undo: row.can_undo,
        })
    }

    /// `PUT /v1/workspaces/{n}/crew/bounds`: sets them, or clears them with
    /// `None`, and says so in the Captain chat.
    pub fn put_crew_bounds(&self, n: u32, req: PutCrewBounds) -> Result<CrewBounds> {
        workspaces::check_n(n)?;
        {
            let mut inner = self.lock();
            self.set_bounds(&mut inner, n, req.bounds, None)?;
        }
        self.flush_router_chat();
        self.crew_bounds(n)
    }

    /// `POST /v1/workspaces/{n}/crew/bounds/undo`: the bounds before the
    /// last change come back, and the chat says so.
    pub fn undo_crew_bounds(&self, n: u32) -> Result<CrewBounds> {
        workspaces::check_n(n)?;
        {
            let inner = self.lock();
            let mut row = load(&inner.db, n)?;
            if !row.can_undo {
                return Err(CoreError::Conflict(
                    "there is no change to the crew's bounds to undo".into(),
                ));
            }
            if let Some(line) = row.set_line.take() {
                router_chat::set_state(&inner.db, &line, "undone");
            }
            let back = row.previous.take();
            let text = match &back {
                Some(b) => format!("you undid the crew's bounds · back to {}", summary(b)),
                None => "you undid the crew's bounds · none are set".to_owned(),
            };
            router_chat::post_bounds(&inner.db, n, &text, "undone", back.as_ref(), &[])?;
            row.bounds = back;
            row.can_undo = false;
            save(&inner.db, n, &row)?;
            if let Some(b) = &row.bounds {
                if let Some(note) = self.moves_note(&inner, n, b) {
                    router_chat::post_note(&inner.db, n, &note)?;
                }
            }
            self.emit(StreamEvent::CrewBounds { workspace: n });
        }
        self.flush_router_chat();
        self.crew_bounds(n)
    }

    /// `POST /v1/workspaces/{n}/router/bounds/{id}`: the owner's answer to
    /// a bounds card the Captain proposed.
    pub fn answer_bounds_card(&self, n: u32, id: &str, answer: BoundsAnswer) -> Result<CrewBounds> {
        workspaces::check_n(n)?;
        {
            let mut inner = self.lock();
            let bounds = router_chat::open_bounds_card(&inner.db, n, id)?;
            match answer {
                BoundsAnswer::Set => {
                    self.set_bounds(&mut inner, n, Some(bounds), Some(id))?;
                    router_chat::set_state(&inner.db, id, "set");
                }
                BoundsAnswer::NotNow => router_chat::set_state(&inner.db, id, "declined"),
            }
        }
        self.flush_router_chat();
        self.crew_bounds(n)
    }

    /// Sets workspace `n`'s bounds. A card that was answered is the line
    /// that says so; else this posts one. Then the Captain says which mates
    /// move at their next turn.
    fn set_bounds(
        &self,
        inner: &mut Inner,
        n: u32,
        bounds: Option<Bounds>,
        card: Option<&str>,
    ) -> Result<()> {
        let bounds = match bounds {
            Some(mut b) => {
                check(&b)?;
                b.set_at = now_ms();
                Some(b)
            }
            None => None,
        };
        let mut row = load(&inner.db, n)?;
        let line = match card {
            Some(id) => id.to_owned(),
            None => {
                let text = match &bounds {
                    Some(b) => format!("you set the crew's bounds · {}", summary(b)),
                    None => "you cleared the crew's bounds".to_owned(),
                };
                router_chat::post_bounds(&inner.db, n, &text, "set", bounds.as_ref(), &[])?
            }
        };
        row.previous = row.bounds.take();
        row.bounds = bounds;
        row.can_undo = true;
        row.set_line = Some(line);
        save(&inner.db, n, &row)?;
        Self::audit(
            inner,
            "crew_bounds",
            None,
            &serde_json::json!({ "workspace": n, "bounds": row.bounds }).to_string(),
        );
        if let Some(b) = &row.bounds {
            if let Some(note) = self.moves_note(inner, n, b) {
                router_chat::post_note(&inner.db, n, &note)?;
            }
        }
        self.emit(StreamEvent::CrewBounds { workspace: n });
        Ok(())
    }

    /// Posts a bounds card the Captain proposes; invalid bounds post none.
    pub(super) fn propose_bounds(&self, db: &Connection, n: u32, b: &Bounds) {
        if let Err(e) = check(b) {
            tracing::info!("the router proposed bounds that don't hold: {e}");
            return;
        }
        let options = CARD_OPTIONS.map(String::from);
        if let Err(e) = router_chat::post_bounds(db, n, &summary(b), "proposed", Some(b), &options)
        {
            tracing::warn!("couldn't post the bounds card: {e}");
        }
    }

    /// Which of workspace `n`'s mates `b` moves and why, in one line:
    /// "review was on Max, so it drops to XHigh at its next turn. eng stays
    /// on GPT-5.5 · High."
    fn moves_note(&self, inner: &Inner, n: u32, b: &Bounds) -> Option<String> {
        let mut mates: Vec<&Live> = inner
            .live
            .values()
            .filter(|l| !l.closing && sessions::runs_in(&inner.db, &l.rec) == n)
            .collect();
        if mates.is_empty() {
            return None;
        }
        mates.sort_by_key(|l| l.rec.number);
        let catalog = self.agents.list();
        let mut said = Vec::new();
        for l in mates {
            let rec = &l.rec;
            let now = model_label(rec.model.as_deref(), rec.effort.as_deref(), &catalog);
            let changes = clamp(b, rec, false, || catalog.clone());
            if changes.is_empty() {
                said.push(format!("{} stays on {now}", name(rec)));
            } else if rec.steer.pinned {
                said.push(format!("{} is pinned, so it stays on {now}", name(rec)));
            } else {
                for s in changes {
                    let (from, to, up) = labels(rec, &s, &catalog);
                    let verb = match up {
                        Some(true) => "goes up to",
                        Some(false) => "drops to",
                        None => "moves to",
                    };
                    said.push(format!(
                        "{} was on {from}, so it {verb} {to} at its next turn",
                        name(rec)
                    ));
                }
            }
        }
        Some(format!("{}.", said.join(". ")))
    }

    /// When mate `id`'s next turn starts: the Captain moves it inside its
    /// workspace's bounds, then applies the bounds' rules
    /// (core/steer_rules.rs). `true` while its session has to restart on a
    /// new model first, so what starts the turn waits for that.
    pub(super) fn steer_at_turn(&self, inner: &mut Inner, id: &str) -> bool {
        let Some(l) = inner.live.get(id) else {
            return false;
        };
        if l.rec.steer.pinned {
            return false;
        }
        let claim = crew_claims::held(&inner.db, id).map(|(_, run, stage)| (run, stage));
        if !claim
            .as_ref()
            .is_some_and(|(_, stage)| steer_rules::easy(stage))
        {
            self.end_easy(inner, id);
        }
        let rec = inner.live[id].rec.clone();
        let n = sessions::runs_in(&inner.db, &rec);
        let Some(b) = current(&inner.db, n) else {
            return false;
        };
        let auto = claim
            .as_ref()
            .is_some_and(|(run, _)| steer_rules::auto_allowed(&inner.db, id, run));
        let changes = clamp(&b, &rec, auto, || self.agents.list());
        // Auto it was given by hand, not the Captain's for an earlier run.
        let needs_auto = b.rules.ask_before_auto
            && rec.permission_mode == PermissionMode::Auto
            && rec.steer.by != CAPTAIN
            && changes.iter().any(|s| s.mode.is_some());
        for s in changes {
            let why = Why::outside(&b, &s);
            if let Err(e) = self.captain_steer(inner, id, s, why) {
                tracing::warn!("the Captain couldn't steer {id}: {e}");
            }
        }
        if let Some((run, stage)) = &claim {
            if needs_auto {
                self.ask_for_auto(inner, id, n, run);
            }
            self.steer_by_rules(inner, id, &b, run, stage);
        }
        inner.live.get(id).is_some_and(|l| l.model_due.is_some())
    }

    /// One change the Captain makes to mate `id`, `s` holding one field:
    /// written as an owner's `PATCH` writes it but unpinned, posted to its
    /// workspace's Captain chat as a `steer` line, and said in the mate's
    /// own box. A new model waits for its session to restart (see
    /// [`Core::restart_due`]). Returns the line's id.
    pub(super) fn captain_steer(
        &self,
        inner: &mut Inner,
        id: &str,
        s: Settings,
        why: Why,
    ) -> Result<String> {
        let catalog = if s.model.is_some() {
            self.agents.list()
        } else {
            Vec::new()
        };
        let rec = inner.live[id].rec.clone();
        let (from_label, to_label, up) = labels(&rec, &s, &catalog);
        let (field, from, to) = raw(&rec, &s);
        let steer = Steer {
            by: CAPTAIN.into(),
            at: now_ms(),
            pinned: false,
        };
        let moved = self.write_settings(inner, id, &s, steer)?;
        restart_later(inner, id, moved);
        let n = sessions::runs_in(&inner.db, &rec);
        let run = crew_claims::held(&inner.db, id).map(|(_, run, _)| run);
        let line = router_chat::post_steer(
            &inner.db,
            n,
            id,
            run.as_deref(),
            &from_label,
            &to_label,
            &why.text,
            &RouterSteer {
                field: field.into(),
                from,
                to,
                timer: why.timer || why.until.is_some(),
                until: why.until,
            },
        )?;
        // The mate's side: "Captain raised effort High → XHigh · bounced
        // twice". Shown in its box, never sent to its session.
        let (verb, word) = match (field, up) {
            ("model", _) => ("switched", "model"),
            (f, Some(true)) => (
                "raised",
                if f == "effort" {
                    "effort"
                } else {
                    "permission"
                },
            ),
            (f, _) => (
                "lowered",
                if f == "effort" {
                    "effort"
                } else {
                    "permission"
                },
            ),
        };
        let said = format!(
            "Captain {verb} {word} {from_label} → {to_label} · {}",
            why.short
        );
        let msg = insert_message(
            inner,
            id,
            Role::System,
            EventKind::Chat,
            &said,
            None,
            None,
            None,
        )?;
        self.emit(StreamEvent::Message { message: msg });
        let view = Self::view(inner, &inner.live[id]);
        self.emit(StreamEvent::Mate { mate: view });
        Ok(line)
    }

    /// From the tick: a mate the Captain gave a new model restarts on it
    /// once it isn't mid-turn, and gets what waited for it there.
    pub(super) fn restart_due(&self) {
        let due: Vec<(String, &'static Agent, &'static Agent)> = {
            let inner = self.lock();
            inner
                .live
                .values()
                .filter(|l| !l.closing && !l.starting && l.wrap_up.is_none())
                .filter_map(|l| {
                    let from = l.model_due?;
                    let to = agents::agent_of(l.rec.model.as_deref());
                    (!sessions::mid_turn(&inner, l)).then(|| (l.rec.id.clone(), from, to))
                })
                .collect()
        };
        for (id, from, to) in due {
            let r = if from.id != to.id {
                self.switch_agent(&id, from.label, to.label)
            } else {
                self.restart(&id)
            };
            if let Err(e) = r {
                tracing::warn!("couldn't restart {id} on the Captain's model: {e}");
                // What waited goes to the session it has.
                let mut inner = self.lock();
                if let Some(l) = inner.live.get_mut(&id) {
                    l.model_due = None;
                }
                let _ = self.flush(&mut inner, &id);
            }
        }
    }
}

/// A new model for mate `id` waits for the tick to restart its session on
/// it ([`Core::restart_due`]); one asleep wakes on it.
pub(super) fn restart_later(inner: &mut Inner, id: &str, moved: Option<steer::Moved>) {
    let Some(m) = moved else {
        return;
    };
    let l = inner.live.get_mut(id).unwrap();
    if l.asleep.is_none() {
        // The agent its session still runs on.
        l.model_due = Some(l.model_due.unwrap_or(m.from));
    }
}

/// The field `s` changes on `rec`, and its raw values before and after.
pub(super) fn raw(rec: &Record, s: &Settings) -> (&'static str, String, String) {
    let opt = |v: &Option<String>| v.clone().unwrap_or_default();
    if let Some(m) = &s.model {
        ("model", opt(&rec.model), opt(m))
    } else if let Some(e) = &s.effort {
        ("effort", opt(&rec.effort), opt(e))
    } else {
        let to = s.mode.unwrap_or(rec.permission_mode);
        (
            "permission_mode",
            rec.permission_mode.as_str().into(),
            to.as_str().into(),
        )
    }
}

/// `s`'s change on `rec` as a person reads it: from, to, and whether it
/// goes up (`None` for a model).
fn labels(rec: &Record, s: &Settings, agents: &[AgentView]) -> (String, String, Option<bool>) {
    if let Some(m) = &s.model {
        (
            model_label(rec.model.as_deref(), rec.effort.as_deref(), agents),
            model_label(m.as_deref(), rec.effort.as_deref(), agents),
            None,
        )
    } else if let Some(e) = &s.effort {
        // The model's own default counts as high.
        let up = effort_rank(e.as_deref().unwrap_or("high"))
            > effort_rank(rec.effort.as_deref().unwrap_or("high"));
        (
            effort_label(rec.effort.as_deref()),
            effort_label(e.as_deref()),
            Some(up),
        )
    } else {
        let to = s.mode.unwrap_or(rec.permission_mode);
        (
            mode_label(rec.permission_mode).into(),
            mode_label(to).into(),
            Some(mode_rank(to) > mode_rank(rec.permission_mode)),
        )
    }
}

/// Why the Captain makes a change: `text` for its chat, `short` after the
/// change in the mate's box, and whether it takes it back on its own
/// (`until` a time, or `timer` alone for a moment it watches for).
pub(super) struct Why {
    pub text: String,
    pub short: String,
    pub timer: bool,
    pub until: Option<i64>,
}

impl Why {
    pub(super) fn new(text: impl Into<String>, short: impl Into<String>) -> Self {
        Why {
            text: text.into(),
            short: short.into(),
            timer: false,
            until: None,
        }
    }

    /// Why the clamp makes change `s`.
    fn outside(b: &Bounds, s: &Settings) -> Self {
        let text = if s.model.is_some() {
            format!(
                "Its model is outside the crew's bounds ({}).",
                b.models.join(", ")
            )
        } else if s.effort.is_some() {
            format!(
                "Its effort is outside the crew's bounds ({} to {}).",
                effort_label(Some(&b.effort_min)),
                effort_label(Some(&b.effort_max))
            )
        } else {
            format!(
                "Its permission is above the crew's bounds (up to {}).",
                mode_label(b.max_mode)
            )
        };
        Why::new(text, "outside the crew's bounds")
    }
}
