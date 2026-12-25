//! The crew map editor's side of ttyld (#581): read a workspace's map file
//! as text with what it parses to, check a draft without saving it, save it
//! once it is valid, or drop it for the default. A saved map reaches the
//! workspace's live mates in their context right away.

use std::path::Path;

use ttyl_api::api::{CrewMapFile, CrewMapStage, CrewSplit, CrewStageEdge, StreamEvent};

use super::{captain, crew, factory, sessions, workspaces, Core, CoreError, Result};

/// The longest map the editor saves.
const MAX_TEXT: usize = 64 * 1024;

pub(super) fn view(n: u32, text: String, stored: bool, roles: Vec<String>) -> CrewMapFile {
    let mut out = CrewMapFile {
        workspace: n,
        stored,
        roles,
        ..Default::default()
    };
    match crew::parse(&text, Some(&out.roles)) {
        Ok((map, warnings)) => {
            out.stages = map.stages.iter().map(stage_view).collect();
            out.stuck_after = map.stuck_after.clone();
            out.warnings = warnings;
        }
        Err(e) => out.error = Some(e),
    }
    out.text = text;
    out
}

fn stage_view(s: &crew::Stage) -> CrewMapStage {
    CrewMapStage {
        stage: s.name.clone(),
        role: s.role.clone(),
        input: s.input.clone(),
        output: s.output.clone(),
        to: s
            .to
            .iter()
            .map(|e| CrewStageEdge {
                stage: e.stage.clone(),
                when: e.when.clone(),
                guard: e.guard.clone(),
                bounces: e.bounces,
            })
            .collect(),
        split: CrewSplit {
            subagent: s.split.subagent.clone(),
            helper: s.split.helper.clone(),
            mate: s.split.mate.clone(),
        },
    }
}

/// When the file at `path` last changed, in ms since the epoch.
fn edited_at(path: &Path) -> Option<i64> {
    let at = std::fs::metadata(path).ok()?.modified().ok()?;
    let ms = at.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis();
    i64::try_from(ms).ok()
}

/// Writes `text` next to its final place and renames it over, so a reader
/// never sees half a map.
fn write_atomic(path: &Path, text: &str) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("yml.tmp");
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, path)
}

impl Core {
    /// Workspace `n`'s map file, or the default map when it has none.
    pub fn crew_map_file(&self, n: u32) -> Result<CrewMapFile> {
        workspaces::check_n(n)?;
        let inner = self.lock();
        let roles = factory::known_roles(&inner.db, n);
        let path = crew::map_path(&inner.data_dir, n);
        match std::fs::read_to_string(&path) {
            Ok(text) => Ok(CrewMapFile {
                edited_at: edited_at(&path),
                ..view(n, text, true, roles)
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                Ok(view(n, crew::DEFAULT_MAP.to_string(), false, roles))
            }
            Err(e) => Err(CoreError::Internal(anyhow::anyhow!(
                "cannot read {}: {e}",
                path.display()
            ))),
        }
    }

    /// What a draft of workspace `n`'s map parses to, without saving it.
    pub fn check_crew_map(&self, n: u32, text: &str) -> Result<CrewMapFile> {
        workspaces::check_n(n)?;
        let inner = self.lock();
        let stored = crew::map_path(&inner.data_dir, n).exists();
        Ok(view(
            n,
            text.to_string(),
            stored,
            factory::known_roles(&inner.db, n),
        ))
    }

    /// Saves workspace `n`'s map when it is valid; an invalid one is refused
    /// with its error and the file is left as it was.
    pub fn save_crew_map(&self, n: u32, text: &str) -> Result<CrewMapFile> {
        self.save_crew_map_from(n, text, None)
    }

    /// The owner's save (#783): the lines they changed are pinned, so a scan
    /// keeps them. They are counted against the file in use, or against the
    /// map of the proposal card `base_card` when the draft began there.
    pub fn save_crew_map_from(
        &self,
        n: u32,
        text: &str,
        base_card: Option<&str>,
    ) -> Result<CrewMapFile> {
        let base = match base_card {
            Some(card) => {
                let draft = self.proposal_text(n, card)?;
                captain::note_shaper(&self.lock().db, n, &draft);
                draft
            }
            None => {
                let inner = self.lock();
                std::fs::read_to_string(crew::map_path(&inner.data_dir, n))
                    .unwrap_or_else(|_| crew::DEFAULT_MAP.to_string())
            }
        };
        let base = crew::parse(&base, None)
            .map(|(m, _)| m)
            .unwrap_or_else(|_| crew::CrewMap::default_map());
        let out = self.write_crew_map(n, text, Some(&base))?;
        if let Some(card) = base_card {
            let inner = self.lock();
            let _ = inner
                .db
                .execute("DELETE FROM crew_map_proposals WHERE card = ?1", [card]);
        }
        Ok(out)
    }

    /// Saves workspace `n`'s map when it is valid, without touching pins.
    pub(super) fn save_crew_map_raw(&self, n: u32, text: &str) -> Result<CrewMapFile> {
        workspaces::check_n(n)?;
        let out = {
            let mut inner = self.lock();
            Self::save_map_locked(&mut inner, n, text)?
        };
        self.emit_workspace(n)?;
        Ok(out)
    }

    /// [`Self::save_crew_map_raw`] under a lock the caller already holds, so
    /// a check made under the same lock still holds when the file is
    /// written (`crew_map_route.rs`). The caller sends the workspace event.
    pub(super) fn save_map_locked(
        inner: &mut super::Inner,
        n: u32,
        text: &str,
    ) -> Result<CrewMapFile> {
        if text.len() > MAX_TEXT {
            return Err(CoreError::BadRequest(format!(
                "the map is over {} KB",
                MAX_TEXT / 1024
            )));
        }
        let out = view(
            n,
            text.to_string(),
            true,
            factory::known_roles(&inner.db, n),
        );
        if let Some(e) = &out.error {
            return Err(CoreError::BadRequest(e.clone()));
        }
        let path = crew::map_path(&inner.data_dir, n);
        write_atomic(&path, text).map_err(|e| CoreError::Internal(e.into()))?;
        let out = CrewMapFile {
            edited_at: edited_at(&path),
            ..out
        };
        super::crew_map_apply::settle_after_write(&inner.db, n);
        Self::audit(inner, "crew_map", None, &n.to_string());
        Self::resend_context(inner, n);
        Ok(out)
    }

    /// Drops workspace `n`'s map file, so the default map applies again.
    pub fn reset_crew_map(&self, n: u32) -> Result<CrewMapFile> {
        workspaces::check_n(n)?;
        {
            let mut inner = self.lock();
            Self::reset_map_locked(&mut inner, n)?;
        }
        self.emit_workspace(n)?;
        self.crew_map_file(n)
    }

    /// [`Self::reset_crew_map`] under a lock the caller holds.
    pub(super) fn reset_map_locked(inner: &mut super::Inner, n: u32) -> Result<()> {
        let path = crew::map_path(&inner.data_dir, n);
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(CoreError::Internal(e.into())),
        }
        super::crew_map_apply::settle_after_write(&inner.db, n);
        captain::note_shaper(&inner.db, n, "");
        Self::audit(inner, "crew_map_reset", None, &n.to_string());
        Self::resend_context(inner, n);
        Ok(())
    }

    /// Tells the app workspace `n` changed: a map edit can retire its lead
    /// or bring it back (`WorkspaceView.retired_lead`, #578).
    pub(super) fn emit_workspace(&self, n: u32) -> Result<()> {
        let workspace = self.workspace(n)?;
        self.emit(StreamEvent::Workspace { workspace });
        Ok(())
    }

    /// Sends the mates running in workspace `n` their context again: it
    /// carries the map, and only goes out when it changed.
    fn resend_context(inner: &mut super::Inner, n: u32) {
        let ids: Vec<String> = inner
            .live
            .values()
            .filter(|l| !l.closing && sessions::runs_in(&inner.db, &l.rec) == n)
            .map(|l| l.rec.id.clone())
            .collect();
        for id in ids {
            workspaces::push_context(inner, &id);
        }
    }
}
