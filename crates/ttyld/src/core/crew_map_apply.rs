//! Applying a crew map scan (#783, part of #706): the workspace's map mode,
//! its pinned lines, and when a scan runs.
//!
//! The scanner (`crew_scan.rs`) drafts a map. This module decides what
//! happens to the draft:
//!
//! - **auto** saves a valid draft and posts one undoable line in the router
//!   chat (`map_applied`);
//! - **propose** (the default) posts a card with the change (`map_proposal`):
//!   Accept, Edit or Not now;
//! - **manual** never scans on its own.
//!
//! A draft that does not parse, or a pin that breaks it, is never applied in
//! any mode: it becomes a card that names the problem (`map_invalid`).
//!
//! Lines the owner edits by hand are pinned (`crew_map_pins.rs`): a scan
//! keeps them. A scan runs when crew is first on for a workspace that still
//! has the default map (also the one-off backfill), when a mate or a repo is
//! added, removed or renamed, and on a Rescan from the app or the router.

use rusqlite::{params, Connection, OptionalExtension};
use ttyl_api::api::{
    ApplyCrewMap, CrewMapFile, CrewMapPin, CrewMapProposal, CrewMapReason, CrewMapRescan,
    CrewMapScan, CrewMapSettings, MapMode, MapProposalAnswer, MapProposalAnswered,
    PutCrewMapSettings,
};

use super::crew::{self, CrewMap};
use super::crew_map_pins as pins;
use super::{
    captain, crew_map_edit, crew_queue, factory, router_chat, workspaces, Core, CoreError, Result,
};

/// How long a roster or repo change sits before it is scanned, so renaming
/// three mates in a row is one scan.
const SETTLE_MS: i64 = 10_000;

pub(super) fn mode_str(m: MapMode) -> &'static str {
    match m {
        MapMode::Auto => "auto",
        MapMode::Propose => "propose",
        MapMode::Manual => "manual",
    }
}

fn mode_of(s: Option<String>) -> MapMode {
    match s.as_deref() {
        Some("auto") => MapMode::Auto,
        Some("manual") => MapMode::Manual,
        _ => MapMode::Propose,
    }
}

pub(super) fn load_mode(db: &Connection, n: u32) -> MapMode {
    mode_of(
        db.query_row("SELECT map_mode FROM workspaces WHERE n = ?1", [n], |r| {
            r.get(0)
        })
        .optional()
        .ok()
        .flatten()
        .flatten(),
    )
}

pub(super) fn load_pins(db: &Connection, n: u32) -> Vec<String> {
    db.query_row("SELECT map_pins FROM workspaces WHERE n = ?1", [n], |r| {
        r.get::<_, Option<String>>(0)
    })
    .optional()
    .ok()
    .flatten()
    .flatten()
    .and_then(|j| serde_json::from_str(&j).ok())
    .unwrap_or_default()
}

pub(super) fn store_pins(db: &Connection, n: u32, keys: &[String]) -> rusqlite::Result<()> {
    let mut keys = keys.to_vec();
    keys.sort();
    keys.dedup();
    workspaces::ensure(db, n)?;
    db.execute(
        "UPDATE workspaces SET map_pins = ?2 WHERE n = ?1",
        params![
            n,
            serde_json::to_string(&keys).unwrap_or_else(|_| "[]".into())
        ],
    )?;
    Ok(())
}

/// Workspace `n`'s map file as text, when it has one.
pub(super) fn stored_text(inner: &super::Inner, n: u32) -> Option<String> {
    std::fs::read_to_string(crew::map_path(&inner.data_dir, n)).ok()
}

/// The map in use: the file's when it parses, else the default's.
fn current_map(text: Option<&str>) -> CrewMap {
    text.and_then(|t| crew::parse(t, None).ok())
        .map(|(m, _)| m)
        .unwrap_or_else(CrewMap::default_map)
}

fn pin_views(keys: &[String], map: &CrewMap) -> Vec<CrewMapPin> {
    keys.iter().filter_map(|k| pins::pin_of(k, map)).collect()
}

/// What changed between two maps, in a line.
pub(super) fn summary(old: &CrewMap, new: &CrewMap) -> String {
    let mut parts = vec![];
    let added: Vec<String> = new
        .stages
        .iter()
        .filter(|s| old.stage(&s.name).is_none())
        .map(|s| format!("`{}` ({})", s.name, s.role))
        .collect();
    if !added.is_empty() {
        parts.push(format!("adds {}", added.join(", ")));
    }
    let dropped: Vec<String> = old
        .stages
        .iter()
        .filter(|s| new.stage(&s.name).is_none())
        .map(|s| format!("`{}`", s.name))
        .collect();
    if !dropped.is_empty() {
        parts.push(format!("drops {}", dropped.join(", ")));
    }
    // The order of the stages both have: the first is where work enters.
    let order = |m: &CrewMap, other: &CrewMap| -> Vec<String> {
        m.stages
            .iter()
            .filter(|s| other.stage(&s.name).is_some())
            .map(|s| s.name.clone())
            .collect()
    };
    let entry = |m: &CrewMap| m.stages.first().map(|s| s.name.clone());
    if entry(old) != entry(new) {
        if let Some(first) = entry(new) {
            parts.push(format!("starts work in `{first}`"));
        }
    } else if order(old, new) != order(new, old) {
        parts.push("reorders its stages".into());
    }
    let (a, b) = (pins::lines(old), pins::lines(new));
    let kept_stage = |k: &str| {
        k.split_once('.')
            .is_none_or(|(s, _)| old.stage(s).is_some() && new.stage(s).is_some())
    };
    let edited = b
        .iter()
        .filter(|(k, v)| kept_stage(k) && a.get(*k).is_some_and(|o| o != *v))
        .count()
        + b.keys()
            .filter(|k| kept_stage(k) && !a.contains_key(*k))
            .count()
        + a.keys()
            .filter(|k| kept_stage(k) && !b.contains_key(*k))
            .count();
    if edited > 0 {
        parts.push(format!(
            "changes {edited} line{}",
            if edited == 1 { "" } else { "s" }
        ));
    }
    if parts.is_empty() {
        "no change".into()
    } else {
        parts.join("; ")
    }
}

fn unfit_note(unfit: &[(String, String)]) -> String {
    if unfit.is_empty() {
        return String::new();
    }
    let parts: Vec<String> = unfit
        .iter()
        .map(|(k, why)| format!("`{k}` ({why})"))
        .collect();
    format!(" Couldn't keep {}.", parts.join(", "))
}

fn pinned_note(kept: usize) -> String {
    match kept {
        0 => String::new(),
        1 => " Kept 1 line you edited by hand.".into(),
        k => format!(" Kept {k} lines you edited by hand."),
    }
}

/// 64-bit FNV-1a, so a fingerprint stays the same between ttyld versions.
pub(super) fn fnv(s: &str) -> u64 {
    s.bytes().fold(0xcbf29ce484222325, |h, b| {
        (h ^ u64::from(b)).wrapping_mul(0x100000001b3)
    })
}

/// What a scan reads that a person changes: `(mates, repos)` hashes.
fn fingerprint(db: &Connection, n: u32) -> (String, String) {
    let mut mates: Vec<String> = vec![];
    if let Ok(mut stmt) = db.prepare(
        "SELECT name, profile, role FROM mates
         WHERE workspace = ?1 AND closed_at IS NULL AND parent_id IS NULL",
    ) {
        let rows = stmt.query_map([n], |r| {
            Ok(format!(
                "{}|{}|{}",
                r.get::<_, Option<String>>(0)?.unwrap_or_default(),
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?.unwrap_or_default()
            ))
        });
        mates.extend(rows.into_iter().flatten().flatten());
    }
    mates.sort();
    let mut repos: Vec<String> = workspaces::load(db, n)
        .resolved()
        .0
        .iter()
        .map(|r| r.path.to_string())
        .collect();
    repos.sort();
    (
        format!("{:016x}", fnv(&mates.join("\n"))),
        format!("{:016x}", fnv(&repos.join("\n"))),
    )
}

/// What the last look at workspace `n`'s mates and repos is compared with.
pub(super) fn crew_print(db: &Connection, n: u32) -> String {
    let (mates, repos) = fingerprint(db, n);
    format!("{mates};{repos}")
}

/// The Captain changed who is in workspace `n`'s crew without a stage
/// gaining or losing its role, so the map needs no new look. Not when
/// something else had changed too since `before`, the print it had.
pub(super) fn follow_crew(db: &Connection, n: u32, before: &str) {
    let _ = db.execute(
        "UPDATE workspaces SET map_fp = ?3 WHERE n = ?1 AND map_fp = ?2",
        params![n, before, crew_print(db, n)],
    );
}

/// The roles of `map` that no open mate of workspace `n` fills, with how
/// many runs wait in the stages they work.
pub(super) fn empty_roles(db: &Connection, n: u32, map: &CrewMap) -> Vec<(String, u32)> {
    let mut mates: Vec<(Option<String>, String)> = vec![];
    if let Ok(mut stmt) = db.prepare(
        "SELECT name, profile FROM mates
         WHERE workspace = ?1 AND closed_at IS NULL AND parent_id IS NULL",
    ) {
        let rows = stmt.query_map([n], |r| {
            Ok((r.get::<_, Option<String>>(0)?, r.get::<_, String>(1)?))
        });
        mates.extend(rows.into_iter().flatten().flatten());
    }
    let mut out = vec![];
    for role in map.roles() {
        if mates
            .iter()
            .any(|(name, profile)| crew_queue::serves(name.as_deref(), profile, role))
        {
            continue;
        }
        let waiting: u32 = map
            .stages_for_role(role)
            .map(|s| {
                db.query_row(
                    "SELECT COUNT(*) FROM crew_queue WHERE workspace = ?1 AND stage = ?2",
                    params![n, s.name],
                    |r| r.get::<_, u32>(0),
                )
                .unwrap_or(0)
            })
            .sum();
        out.push((role.to_string(), waiting));
    }
    out
}

pub(super) fn empty_note(db: &Connection, n: u32, map: &CrewMap) -> String {
    let gone = empty_roles(db, n, map);
    if gone.is_empty() {
        return String::new();
    }
    let parts: Vec<String> = gone
        .iter()
        .map(|(r, w)| match w {
            0 => format!("`{r}`"),
            w => format!("`{r}` ({w} waiting)"),
        })
        .collect();
    format!(
        " No open mate fills {} now: waiting runs stay in the queue until one does.",
        parts.join(", ")
    )
}

/// How a scan ended up.
enum Draft {
    /// Nothing to change; `note` says why when the scan had too little.
    Same(Option<String>),
    Invalid(String),
    Ready {
        text: String,
        map: CrewMap,
        kept: Vec<String>,
        unfit: Vec<(String, String)>,
        reasons: Vec<CrewMapReason>,
    },
}

impl Core {
    /// Scans workspace `n` and lays its pinned lines over the draft.
    fn draft(&self, n: u32) -> Result<(Draft, CrewMap, Vec<String>)> {
        workspaces::check_n(n)?;
        let scan = self.scan_crew_map(n)?;
        let inner = self.lock();
        let current = current_map(stored_text(&inner, n).as_deref());
        let wanted = load_pins(&inner.db, n);
        let roles = factory::known_roles(&inner.db, n);
        drop(inner);
        let reasons: Vec<CrewMapReason> = scan
            .reasons
            .iter()
            .map(|r| CrewMapReason {
                stage: r.stage.clone(),
                reason: r.reason.clone(),
            })
            .collect();
        if let Some(e) = scan.error {
            return Ok((Draft::Invalid(e), current, wanted));
        }
        if scan.note.is_some() {
            return Ok((Draft::Same(scan.note), current, wanted));
        }
        let mut map = scan.map;
        let (kept, unfit) = pins::keep(&mut map, &current, &wanted);
        let text = pins::to_text(&map);
        match crew::parse(&text, Some(&roles)) {
            Err(e) => Ok((Draft::Invalid(e), current, wanted)),
            Ok((map, _)) if map == current => Ok((Draft::Same(None), current, wanted)),
            Ok((map, _)) => Ok((
                Draft::Ready {
                    text,
                    map,
                    kept,
                    unfit,
                    reasons,
                },
                current,
                wanted,
            )),
        }
    }

    /// Workspace `n`'s map mode and pinned lines.
    pub fn crew_map_settings(&self, n: u32) -> Result<CrewMapSettings> {
        workspaces::check_n(n)?;
        let inner = self.lock();
        super::crew_map_route::recover(&inner, n);
        let current = current_map(stored_text(&inner, n).as_deref());
        let keys = load_pins(&inner.db, n);
        let scanned_at = inner
            .db
            .query_row(
                "SELECT map_scanned_at FROM workspaces WHERE n = ?1",
                [n],
                |r| r.get::<_, Option<i64>>(0),
            )
            .optional()?
            .flatten();
        let proposal = inner
            .db
            .query_row(
                "SELECT c.id, p.text, p.base FROM router_chat c
                 JOIN crew_map_proposals p ON p.card = c.id
                 WHERE c.workspace = ?1 AND c.state = 'map_proposal'
                 ORDER BY c.created_at DESC LIMIT 1",
                [n],
                |r| {
                    Ok(CrewMapProposal {
                        card: r.get(0)?,
                        text: r.get(1)?,
                        base: r.get(2)?,
                    })
                },
            )
            .optional()?;
        let can_undo = inner
            .db
            .query_row(
                "SELECT map_undo IS NOT NULL FROM workspaces WHERE n = ?1",
                [n],
                |r| r.get::<_, bool>(0),
            )
            .optional()?
            .unwrap_or(false);
        let undo_route = super::crew_map_route::undo_line(&inner.db, n);
        let can_undo = can_undo || undo_route.is_some();
        Ok(CrewMapSettings {
            workspace: n,
            mode: load_mode(&inner.db, n),
            pins: pin_views(&keys, &current),
            scanned_at,
            proposal,
            can_undo,
            undo_route,
        })
    }

    /// Sets the map mode, and lets go of pinned lines.
    pub fn put_crew_map_settings(
        &self,
        n: u32,
        req: PutCrewMapSettings,
    ) -> Result<CrewMapSettings> {
        workspaces::check_n(n)?;
        {
            let inner = self.lock();
            workspaces::ensure(&inner.db, n)?;
            if let Some(m) = req.mode {
                inner.db.execute(
                    "UPDATE workspaces SET map_mode = ?2 WHERE n = ?1",
                    params![n, mode_str(m)],
                )?;
                Self::audit(
                    &inner,
                    "crew_map_mode",
                    None,
                    &format!("{n} {}", mode_str(m)),
                );
            }
            if !req.unpin.is_empty() {
                let keys: Vec<String> = load_pins(&inner.db, n)
                    .into_iter()
                    .filter(|k| !req.unpin.contains(k))
                    .collect();
                store_pins(&inner.db, n, &keys)?;
            }
        }
        self.crew_map_settings(n)
    }

    /// A scan's draft with the pinned lines kept in it. Reads only.
    pub fn draft_crew_map(&self, n: u32) -> Result<CrewMapScan> {
        let (draft, current, _) = self.draft(n)?;
        let mut out = CrewMapScan {
            workspace: n,
            ..Default::default()
        };
        let roles = {
            let inner = self.lock();
            factory::known_roles(&inner.db, n)
        };
        let show = |text: &str| -> (Vec<ttyl_api::api::CrewMapStage>, Option<String>) {
            let f = crew_map_edit::view(n, text.to_string(), true, roles.clone());
            (f.stages, f.error)
        };
        match draft {
            Draft::Same(note) => {
                out.text = pins::to_text(&current);
                out.valid = true;
                out.stages = show(&out.text).0;
                out.note = note;
            }
            Draft::Invalid(e) => {
                out.text = pins::to_text(&current);
                out.error = Some(e.clone());
                out.note = Some(format!("the draft was not valid ({e}), so the map stays"));
            }
            Draft::Ready {
                text,
                kept,
                unfit,
                reasons,
                ..
            } => {
                out.dropped = unfit
                    .iter()
                    .map(|(k, why)| format!("`{k}`: {why}"))
                    .collect();
                let (stages, error) = show(&text);
                out.valid = error.is_none();
                out.error = error;
                out.stages = stages;
                out.changed = true;
                out.reasons = reasons;
                out.pinned = pin_views(&kept, &current);
                out.text = text;
            }
        }
        Ok(out)
    }

    /// Saves `text` as the workspace's map without pinning its lines: a
    /// scan's draft is not a hand edit. With no `text`, a fresh scan's.
    pub fn apply_crew_map(&self, n: u32, req: ApplyCrewMap) -> Result<CrewMapFile> {
        workspaces::check_n(n)?;
        let text = match req.text {
            Some(t) => t,
            None => match self.draft(n)?.0 {
                Draft::Ready { text, .. } => text,
                Draft::Invalid(e) => return Err(CoreError::BadRequest(e)),
                Draft::Same(note) => {
                    return Err(CoreError::Conflict(
                        note.unwrap_or_else(|| "the map already fits the workspace".into()),
                    ))
                }
            },
        };
        let out = self.write_crew_map(n, &text, None)?;
        captain::note_shaper(&self.lock().db, n, &text);
        Ok(out)
    }

    /// Runs a scan for workspace `n` and handles the draft by its map mode.
    /// `manual` is for triggers to check; a Rescan skips it.
    pub fn rescan_crew_map(&self, n: u32) -> Result<CrewMapRescan> {
        self.scan_and_handle(n, "You asked for a rescan.")
    }

    fn scan_and_handle(&self, n: u32, why: &str) -> Result<CrewMapRescan> {
        let (draft, current, _) = self.draft(n)?;
        let mode = {
            let inner = self.lock();
            let _ = inner.db.execute(
                "UPDATE workspaces SET map_scanned_at = ?2 WHERE n = ?1",
                params![n, super::now_ms()],
            );
            load_mode(&inner.db, n)
        };
        let out = match draft {
            Draft::Same(_) => CrewMapRescan {
                outcome: "unchanged".into(),
                card: None,
            },
            Draft::Invalid(e) => {
                let inner = self.lock();
                let text =
                    format!("{why} The crew map I drafted isn't valid, so it stays as it is: {e}");
                // The same problem is not posted again until something else is.
                let last: Option<(String, String)> = inner
                    .db
                    .query_row(
                        "SELECT id, text FROM router_chat WHERE workspace = ?1
                           AND kind = 'status' AND state LIKE 'map_%'
                         ORDER BY created_at DESC, rowid DESC LIMIT 1",
                        [n],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let same = last.as_ref().is_some_and(|(_, t)| t.ends_with(&e));
                let card = match last {
                    Some((id, _)) if same => Some(id),
                    _ => router_chat::post_map_card(&inner.db, n, "map_invalid", &text),
                };
                CrewMapRescan {
                    outcome: "invalid".into(),
                    card,
                }
            }
            Draft::Ready {
                text,
                map,
                kept,
                unfit,
                ..
            } => {
                let line = format!(
                    "{why} The new crew map {}.{}{}{}",
                    summary(&current, &map),
                    pinned_note(kept.len()),
                    unfit_note(&unfit),
                    {
                        let inner = self.lock();
                        empty_note(&inner.db, n, &map)
                    }
                );
                match mode {
                    MapMode::Auto => {
                        let prev = {
                            let inner = self.lock();
                            stored_text(&inner, n).unwrap_or_default()
                        };
                        self.write_crew_map(n, &text, None)?;
                        let inner = self.lock();
                        inner.db.execute(
                            "UPDATE workspaces SET map_undo = ?2 WHERE n = ?1",
                            params![n, prev],
                        )?;
                        captain::note_shaper(&inner.db, n, &text);
                        let card = router_chat::post_map_card(
                            &inner.db,
                            n,
                            "map_applied",
                            &format!("{line} Undo it from the Crew map tab."),
                        );
                        CrewMapRescan {
                            outcome: "applied".into(),
                            card,
                        }
                    }
                    MapMode::Propose | MapMode::Manual => {
                        let inner = self.lock();
                        let card = post_proposal(&inner.db, n, &line, &text)?;
                        CrewMapRescan {
                            outcome: "proposed".into(),
                            card,
                        }
                    }
                }
            }
        };
        self.flush_router_chat();
        Ok(out)
    }

    /// Puts back the map from before the last route change the owner
    /// accepted (`crew_map_route.rs`), or else the last automatic apply.
    pub fn undo_crew_map(&self, n: u32) -> Result<CrewMapFile> {
        workspaces::check_n(n)?;
        if let Some(done) = self.undo_map_route(n) {
            return done;
        }
        let prev: Option<String> = {
            let inner = self.lock();
            inner
                .db
                .query_row("SELECT map_undo FROM workspaces WHERE n = ?1", [n], |r| {
                    r.get(0)
                })
                .optional()?
                .flatten()
        };
        let Some(prev) = prev else {
            return Err(CoreError::Conflict(
                "there is no automatic change to undo".into(),
            ));
        };
        {
            let inner = self.lock();
            let _ = inner.db.execute(
                "UPDATE router_chat SET state = 'map_undone', emitted = 0,
                        state_at = CAST(strftime('%s','now') AS INTEGER) * 1000
                 WHERE workspace = ?1 AND state = 'map_applied'",
                [n],
            );
        }
        if prev.is_empty() {
            self.reset_crew_map(n)?;
        } else {
            self.write_crew_map(n, &prev, None)?;
        }
        captain::note_shaper(&self.lock().db, n, &prev);
        self.flush_router_chat();
        self.crew_map_file(n)
    }

    /// The owner's answer to a map proposal card.
    pub fn answer_map_proposal(
        &self,
        n: u32,
        card: &str,
        answer: MapProposalAnswer,
    ) -> Result<MapProposalAnswered> {
        workspaces::check_n(n)?;
        if answer == MapProposalAnswer::Accept {
            let route = {
                let inner = self.lock();
                router_chat::open_map_card(&inner.db, n, card, "map_proposal")?;
                inner
                    .db
                    .query_row(
                        "SELECT route IS NOT NULL FROM crew_map_proposals
                         WHERE card = ?1 AND workspace = ?2",
                        params![card, n],
                        |r| r.get::<_, bool>(0),
                    )
                    .optional()?
                    .unwrap_or(false)
            };
            if route {
                return self.accept_map_route(n, card);
            }
        }
        let text: String = {
            let inner = self.lock();
            router_chat::open_map_card(&inner.db, n, card, "map_proposal")?;
            inner
                .db
                .query_row(
                    "SELECT text FROM crew_map_proposals WHERE card = ?1",
                    [card],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or_else(|| CoreError::NotFound(format!("no map kept for card `{card}`")))?
        };
        let (state, map) = match answer {
            MapProposalAnswer::Accept => {
                let missing = self.missing_roles(n, &text);
                if !missing.is_empty() {
                    return Err(CoreError::Conflict(format!(
                        "this map needs {} on the project first: accept {} from the team \
                         proposal, then accept the map",
                        missing.join(", "),
                        if missing.len() == 1 { "it" } else { "them" },
                    )));
                }
                let map = self.write_crew_map(n, &text, None)?;
                captain::note_shaper(&self.lock().db, n, &text);
                ("accepted", map)
            }
            MapProposalAnswer::Edit => {
                let inner = self.lock();
                let roles = factory::known_roles(&inner.db, n);
                ("edited", crew_map_edit::view(n, text, false, roles))
            }
            MapProposalAnswer::NotNow => {
                let mut f = self.crew_map_file(n)?;
                f.warnings.clear();
                ("declined", f)
            }
        };
        {
            let inner = self.lock();
            router_chat::set_map_card(
                &inner.db,
                card,
                if state == "edited" {
                    "map_edited"
                } else if state == "accepted" {
                    "map_accepted"
                } else {
                    "map_declined"
                },
            );
            // An edit still needs its map to diff against.
            if state != "edited" {
                let _ = inner
                    .db
                    .execute("DELETE FROM crew_map_proposals WHERE card = ?1", [card]);
            }
        }
        self.flush_router_chat();
        Ok(MapProposalAnswered {
            state: state.into(),
            map,
        })
    }

    /// Roles `text` names that no mate or built-in role of workspace `n`
    /// has yet (an import's proposed mates the owner hasn't accepted).
    fn missing_roles(&self, n: u32, text: &str) -> Vec<String> {
        let Ok((map, _)) = crew::parse(text, None) else {
            return Vec::new();
        };
        let known = factory::known_roles(&self.lock().db, n);
        map.roles()
            .into_iter()
            .filter(|r| !known.iter().any(|k| k == r))
            .map(String::from)
            .collect()
    }

    /// The map a proposal card holds, to count an edit against it.
    pub(super) fn proposal_text(&self, n: u32, card: &str) -> Result<String> {
        let inner = self.lock();
        inner
            .db
            .query_row(
                "SELECT text FROM crew_map_proposals WHERE card = ?1 AND workspace = ?2",
                params![card, n],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| CoreError::NotFound(format!("no map kept for card `{card}`")))
    }

    /// Runs from the tick: a first scan for a workspace with crew on and the
    /// default map (also the one-off backfill), and a scan after a mate or
    /// a repo changed, once the change has sat for [`SETTLE_MS`].
    pub(super) fn tick_crew_maps(&self, now: i64) {
        type Row = (u32, Option<String>, Option<String>, Option<String>, i64);
        let rows: Vec<Row> = {
            let inner = self.lock();
            let ns: Vec<u32> = workspaces::rows(&inner.db)
                .into_iter()
                .filter(|n| factory::crew_on(&inner.db, *n))
                .filter(|n| load_mode(&inner.db, *n) != MapMode::Manual)
                .collect();
            ns.into_iter()
                .map(|n| {
                    let (fp, new, at) = inner
                        .db
                        .query_row(
                            "SELECT map_fp, map_fp_new, map_fp_at FROM workspaces WHERE n = ?1",
                            [n],
                            |r| {
                                Ok((
                                    r.get::<_, Option<String>>(0)?,
                                    r.get::<_, Option<String>>(1)?,
                                    r.get::<_, Option<i64>>(2)?,
                                ))
                            },
                        )
                        .unwrap_or((None, None, None));
                    (n, fp, new, Some(crew_print(&inner.db, n)), at.unwrap_or(0))
                })
                .collect()
        };
        for (n, seen, pending, now_fp, at) in rows {
            let Some(fp) = now_fp else { continue };
            if seen.as_deref() == Some(fp.as_str()) {
                if pending.is_some() {
                    let inner = self.lock();
                    let _ = inner.db.execute(
                        "UPDATE workspaces SET map_fp_new = NULL, map_fp_at = NULL WHERE n = ?1",
                        [n],
                    );
                }
                continue;
            }
            if pending.as_deref() != Some(fp.as_str()) {
                let inner = self.lock();
                let _ = inner.db.execute(
                    "UPDATE workspaces SET map_fp_new = ?2, map_fp_at = ?3 WHERE n = ?1",
                    params![n, fp, now],
                );
                continue;
            }
            if now - at < SETTLE_MS {
                continue;
            }
            let why = match &seen {
                None => "Crew is on and this workspace's map hasn't been scanned yet.",
                Some(old) => {
                    let (om, or) = old.split_once(';').unwrap_or((old, ""));
                    let (nm, _) = fp.split_once(';').unwrap_or((&fp, ""));
                    if om != nm {
                        "A mate was added, removed or renamed."
                    } else if or != fp.split_once(';').map_or("", |x| x.1) {
                        "A repo was added or removed."
                    } else {
                        "The workspace changed."
                    }
                }
            };
            // A map the owner wrote by hand is not the default: on first
            // sight its lines are pinned, and nothing is scanned over it
            // until something changes.
            let backfill = seen.is_none();
            {
                let inner = self.lock();
                let _ = inner.db.execute(
                    "UPDATE workspaces SET map_fp = ?2, map_fp_new = NULL, map_fp_at = NULL
                     WHERE n = ?1",
                    params![n, fp],
                );
                if backfill {
                    if let Some(text) = stored_text(&inner, n) {
                        // A file that doesn't parse is the owner's work in
                        // progress: not scanned over either.
                        if crew::parse(&text, None).is_err() {
                            continue;
                        }
                        let cur = current_map(Some(&text));
                        let keys = pins::changed_keys(&CrewMap::default_map(), &cur);
                        if !keys.is_empty() {
                            let mut all = load_pins(&inner.db, n);
                            all.extend(keys);
                            let _ = store_pins(&inner.db, n, &all);
                        }
                        if cur != CrewMap::default_map() {
                            continue;
                        }
                    }
                }
            }
            // A map the Captain shaped isn't drawn afresh: it looks again.
            {
                let inner = self.lock();
                if captain::shaped(&inner.db, n) {
                    captain::call_in(&inner.db, n, why);
                    continue;
                }
            }
            if let Err(e) = self.scan_and_handle(n, why) {
                tracing::warn!("crew map scan of workspace {n} failed: {e}");
            }
        }
    }

    /// Writes `text` as workspace `n`'s map. Lines of it are pinned only
    /// when `pin_against` is the map the owner started from (their edits).
    pub(super) fn write_crew_map(
        &self,
        n: u32,
        text: &str,
        pin_against: Option<&CrewMap>,
    ) -> Result<CrewMapFile> {
        let saved = self.save_crew_map_raw(n, text)?;
        if let Some(base) = pin_against {
            if let Ok((after, _)) = crew::parse(text, None) {
                let inner = self.lock();
                let mut keys: Vec<String> = load_pins(&inner.db, n);
                let have = pins::lines(&after);
                keys.retain(|k| have.contains_key(k));
                keys.extend(pins::changed_keys(base, &after));
                store_pins(&inner.db, n, &keys)?;
            }
        }
        Ok(saved)
    }
}

/// Posts `text` as workspace `n`'s one open map proposal, with `line` on
/// its card. A newer draft replaces the open one, and the same draft is not
/// posted twice. Returns the card's id.
pub(super) fn post_proposal(
    db: &Connection,
    n: u32,
    line: &str,
    text: &str,
) -> Result<Option<String>> {
    post_proposal_with(db, n, line, text, None)
}

/// What a route change card keeps besides its map (`crew_map_route.rs`):
/// the typed edit, the revisions it was drafted against, and the map in
/// use as text for the card's diff.
pub(super) struct RouteMeta {
    pub route: String,
    pub map_rev: String,
    pub pins_rev: String,
    pub base: String,
}

/// [`post_proposal`], with `route` kept on the card when it is a route
/// change. An open card with the same map becomes that route change.
pub(super) fn post_proposal_with(
    db: &Connection,
    n: u32,
    line: &str,
    text: &str,
    route: Option<&RouteMeta>,
) -> Result<Option<String>> {
    let open: Vec<(String, String)> = db
        .prepare(
            "SELECT c.id, p.text FROM router_chat c
             JOIN crew_map_proposals p ON p.card = c.id
             WHERE c.workspace = ?1 AND c.state = 'map_proposal'",
        )
        .and_then(|mut s| {
            s.query_map([n], |r| Ok((r.get(0)?, r.get(1)?)))
                .map(|rows| rows.flatten().collect())
        })
        .unwrap_or_default();
    if let Some((id, _)) = open.iter().find(|(_, t)| t == text) {
        if let Some(m) = route {
            db.execute(
                "UPDATE crew_map_proposals SET route = ?2, map_rev = ?3, pins_rev = ?4, base = ?5
                 WHERE card = ?1",
                params![id, m.route, m.map_rev, m.pins_rev, m.base],
            )?;
        }
        return Ok(Some(id.clone()));
    }
    for (id, _) in &open {
        router_chat::set_map_card(db, id, "map_superseded");
    }
    let card = router_chat::post_map_card(db, n, "map_proposal", line);
    if let Some(id) = &card {
        db.execute(
            "INSERT INTO crew_map_proposals
               (card, workspace, text, created_at, route, map_rev, pins_rev, base)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                id,
                n,
                text,
                super::now_ms(),
                route.map(|m| &m.route),
                route.map(|m| &m.map_rev),
                route.map(|m| &m.pins_rev),
                route.map(|m| &m.base),
            ],
        )?;
    }
    Ok(card)
}

/// A map was written or dropped by someone else: proposals made against the
/// old one are stale, and an undo would throw the new one away (#783).
pub(super) fn settle_after_write(db: &Connection, n: u32) {
    let now = "CAST(strftime('%s','now') AS INTEGER) * 1000";
    for (from, to) in [
        ("map_proposal", "map_superseded"),
        ("map_applied", "map_kept"),
    ] {
        let _ = db.execute(
            &format!(
                "UPDATE router_chat SET state = ?3, emitted = 0, state_at = {now}
                 WHERE workspace = ?1 AND state = ?2"
            ),
            params![n, from, to],
        );
    }
    let _ = db.execute("UPDATE workspaces SET map_undo = NULL WHERE n = ?1", [n]);
    // A route change in flight keeps its row: it is the writer.
    let _ = db.execute(
        "DELETE FROM crew_map_route_undo WHERE workspace = ?1 AND state = 'applied'",
        [n],
    );
    let _ = db.execute(
        "DELETE FROM crew_map_proposals WHERE workspace = ?1 AND card IN
           (SELECT id FROM router_chat WHERE state IN ('map_superseded', 'map_accepted', 'map_declined'))",
        [n],
    );
}
