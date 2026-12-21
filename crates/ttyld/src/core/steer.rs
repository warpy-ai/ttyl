//! Steering a mate (docs/CREW-STEERING.md): its model, effort and permission
//! mode, and who set them last. The owner's `PATCH` and the Captain (the
//! router in code) write through [`Core::write_settings`], so each field
//! keeps its timing: the model when the session can restart, effort from the
//! next turn, the mode from the next tool call. A change by the owner pins
//! the mate, and the Captain leaves a pinned mate alone.

use crate::agents::Agent;

use super::*;

pub(super) const OWNER: &str = "owner";
pub(super) const CAPTAIN: &str = "captain";

/// A change to a mate's settings; a field left `None` stays as it is.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Settings {
    /// `Some(None)` goes back to the profile's default.
    pub model: Option<Option<String>>,
    /// `Some(None)` goes back to the model's default.
    pub effort: Option<Option<String>>,
    pub mode: Option<PermissionMode>,
}

impl Settings {
    /// What a `PATCH` asks for, checked before anything is written.
    pub(super) fn of_patch(req: &PatchMate) -> Result<Self> {
        let model = req
            .model
            .as_deref()
            .map(|raw| match raw.trim() {
                "" => Ok(None),
                m => check_model(m).map(Some),
            })
            .transpose()?;
        let effort = req.effort.as_deref().map(effort_of).transpose()?;
        Ok(Settings {
            model,
            effort,
            mode: req.permission_mode,
        })
    }

    pub(super) fn is_empty(&self) -> bool {
        self.model.is_none() && self.effort.is_none() && self.mode.is_none()
    }
}

/// An effort level as sent: `""` is the model's default.
pub(super) fn effort_of(raw: &str) -> Result<Option<String>> {
    match raw.trim() {
        "" => Ok(None),
        e if EFFORT_LEVELS.contains(&e) => Ok(Some(e.to_owned())),
        e => Err(CoreError::BadRequest(format!(
            "`{e}` isn't an effort level: use {}",
            EFFORT_LEVELS.join(", ")
        ))),
    }
}

/// A new model the mate's session has to restart on, between these agents.
pub(super) struct Moved {
    pub from: &'static Agent,
    pub to: &'static Agent,
}

impl Core {
    /// Writes `s` to mate `id` and records `steer` as who set it. Effort and
    /// mode reach its session at once; its worker applies them from the next
    /// turn and the next tool call. A new model changes only the record: the
    /// caller restarts the session on it once the lock is free, and `Moved`
    /// says between which agents.
    pub(super) fn write_settings(
        &self,
        inner: &mut Inner,
        id: &str,
        s: &Settings,
        steer: Steer,
    ) -> Result<Option<Moved>> {
        let mut moved = None;
        if let Some(model) = &s.model {
            let before = inner.live[id].rec.model.clone();
            if *model != before {
                inner.db.execute(
                    "UPDATE mates SET model = ?2 WHERE id = ?1",
                    params![id, model],
                )?;
                let to = crate::agents::agent_of(model.as_deref());
                self.follow(inner, id, sessions::Follow::Agent(to.id))?;
                inner.live.get_mut(id).unwrap().rec.model = model.clone();
                Self::audit(
                    inner,
                    "mate_model",
                    Some(id),
                    model.as_deref().unwrap_or(""),
                );
                moved = Some(Moved {
                    from: crate::agents::agent_of(before.as_deref()),
                    to,
                });
            }
        }
        if s.effort.is_some() || s.mode.is_some() {
            let l = inner.live.get_mut(id).unwrap();
            if let Some(effort) = &s.effort {
                l.rec.effort = effort.clone();
            }
            if let Some(mode) = s.mode {
                l.rec.permission_mode = mode;
                // What the worker reported was for the old pick; it says again.
                l.reported_mode = None;
            }
            l.send(settings_frame(&l.rec));
            let (effort, mode) = (l.rec.effort.clone(), l.rec.permission_mode);
            inner.db.execute(
                "UPDATE mates SET effort = ?2, permission_mode = ?3 WHERE id = ?1",
                params![id, effort, mode.as_str()],
            )?;
            Self::audit(
                inner,
                "mate_settings",
                Some(id),
                &format!(
                    "{} {}",
                    effort.as_deref().unwrap_or("default"),
                    mode.as_str()
                ),
            );
        }
        set_steer(inner, id, steer)?;
        Ok(moved)
    }
}

/// Records who last steered mate `id`.
pub(super) fn set_steer(inner: &mut Inner, id: &str, steer: Steer) -> Result<()> {
    inner.db.execute(
        "UPDATE mates SET steer_by = ?2, steer_at = ?3, steer_pinned = ?4 WHERE id = ?1",
        params![id, steer.by, steer.at, steer.pinned],
    )?;
    inner.live.get_mut(id).unwrap().rec.steer = steer;
    Ok(())
}
