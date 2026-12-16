//! The live canvas (#839): an artifact the mate is writing shows as it is
//! written, and its version is made the moment the tool completes, not
//! when the turn ends.
//!
//! The worker sends the input of `Write`, `Edit`, `MultiEdit` and the
//! `artifact` tool as `step_input` frames while the model streams it. A
//! call that writes into the mate's artifacts folder (or `artifact` with
//! `content` or `patch`) becomes a draft here: its text goes on as
//! `ArtifactDraft` events, and nothing is stored. The frame that says the
//! call ended makes the version (`Write`/`Edit`: the file is read and
//! published; `artifact`: the tool already published it) or drops the
//! draft. A turn that ends with a draft open drops it too, and the end of
//! the turn still publishes the folder, as before, so a file whose result
//! was lost isn't.

use super::artifacts::{ext_kind, extension};
use super::*;
use std::io::Read;
use ttyl_api::api::DraftEnd;
use ttyl_api::channel::StepInputEnd;

/// Calls tracked at once per mate; more are not drawn.
const MAX_PER_MATE: usize = 16;

/// What one `step_input` frame says.
pub(super) struct StepInput {
    pub id: String,
    pub tool: String,
    pub path: Option<String>,
    pub field: String,
    pub append: String,
    pub end: Option<StepInputEnd>,
}

/// A tool call that may be writing an artifact.
pub(super) struct Draft {
    /// The file it writes, when that is an artifact's: in the mate's
    /// artifacts folder. `None`: not ours, its frames are ignored.
    target: Option<PathBuf>,
    tool: String,
    /// The first text went out as an event.
    opened: bool,
    /// The artifact it makes a new version of, when it exists.
    artifact: Option<String>,
    /// Characters of each field already sent on for the step's diff card.
    forwarded: HashMap<String, usize>,
}

/// Characters of one field sent to the app for a step's diff card (#840);
/// the step's own `edit` carries the capped whole when the call lands.
const MAX_CARD_FIELD: usize = 16 * 1024;

/// Whether `field` of this edit tool's input draws in the step's diff card.
fn is_card_field(tool: &str, field: &str) -> bool {
    matches!(
        (tool, field),
        ("Write", "content") | ("Edit", "old_string" | "new_string")
    )
}

/// Whether this tool is ttyl's `artifact`.
pub(super) fn is_artifact_tool(tool: &str) -> bool {
    tool == "artifact" || tool == "mcp__ttyl__artifact"
}

/// Whether `field` of `tool`'s input is the file's text, or a change to it.
fn is_text(tool: &str, field: &str) -> bool {
    if is_artifact_tool(tool) {
        matches!(field, "content" | "patch")
    } else {
        matches!((tool, field), ("Write", "content") | ("Edit", "new_string"))
    }
}

impl Core {
    /// Where the call's file is when it's an artifact's.
    fn draft_target(&self, mate_id: &str, tool: &str, path: &str) -> Option<PathBuf> {
        if is_artifact_tool(tool) {
            // `content` and `patch` name a file in the artifacts folder.
            let name = Path::new(path).file_name()?;
            if name.to_string_lossy().starts_with('.') {
                return None;
            }
            let workspace = sessions::workspace_of(&self.lock().db, mate_id).ok()??;
            return Some(self.artifact_folder(mate_id, workspace).ok()?.join(name));
        }
        let path = Path::new(path);
        if !path.is_absolute() || path.file_name()?.to_string_lossy().starts_with('.') {
            return None;
        }
        // The file may not exist yet; its folder does.
        let dir = path.parent()?.canonicalize().ok()?;
        self.artifact_folders(mate_id)
            .contains(&dir)
            .then(|| dir.join(path.file_name().unwrap_or_default()))
    }

    /// The artifact already made from `path`, if any.
    fn artifact_at(&self, mate_id: &str, path: &Path) -> Option<String> {
        self.lock()
            .db
            .query_row(
                "SELECT id FROM artifacts WHERE mate_id = ?1 AND source_path = ?2",
                params![mate_id, path.to_string_lossy()],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten()
    }

    fn emit_draft(
        &self,
        mate_id: &str,
        id: &str,
        target: &Path,
        artifact: Option<String>,
        (field, append): (&str, String),
        end: Option<DraftEnd>,
    ) {
        self.emit(StreamEvent::ArtifactDraft {
            mate_id: mate_id.to_owned(),
            id: id.to_owned(),
            artifact,
            name: target
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
            kind: ext_kind(&extension(target)),
            field: field.to_owned(),
            append,
            end,
        });
    }

    /// The `step_input` frame: draws the call's text, or ends the draft.
    /// `None` when `conn` is no longer the mate's channel.
    pub(super) fn on_step_input(
        &self,
        mate_id: &str,
        conn: u64,
        req: u64,
        f: StepInput,
    ) -> Option<DaemonFrame> {
        {
            let mut inner = self.lock();
            let l = inner.live.get_mut(mate_id)?;
            if l.channel.as_ref().map(|c| c.0) != Some(conn) {
                return None;
            }
            l.last_activity_at = now_ms();
            l.nudged_at = None;
        }
        let key = (mate_id.to_owned(), f.id.clone());
        if let Some(end) = f.end {
            self.finish_draft(&key, end);
        } else {
            self.extend_draft(&key, f);
        }
        Some(DaemonFrame::Ack {
            req,
            ok: true,
            error: None,
            artifact: None,
        })
    }

    fn extend_draft(&self, key: &(String, String), f: StepInput) {
        let (mate_id, id) = key;
        let tracked = self
            .artifact_drafts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains_key(key);
        if !tracked {
            let crowded = self
                .artifact_drafts
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .keys()
                .filter(|(m, _)| m == mate_id)
                .count()
                >= MAX_PER_MATE;
            let target = f
                .path
                .as_deref()
                .filter(|_| !crowded)
                .and_then(|p| self.draft_target(mate_id, &f.tool, p));
            self.artifact_drafts
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(
                    key.clone(),
                    Draft {
                        target,
                        tool: f.tool.clone(),
                        opened: false,
                        artifact: None,
                        forwarded: HashMap::new(),
                    },
                );
        }
        self.forward_card_text(mate_id, id, &f);
        if f.append.is_empty() || !is_text(&f.tool, &f.field) {
            return;
        }
        let (target, opened) = {
            let drafts = self
                .artifact_drafts
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            match drafts
                .get(key)
                .and_then(|d| Some((d.target.clone()?, d.opened)))
            {
                Some(t) => t,
                None => return,
            }
        };
        let mut artifact = None;
        if !opened {
            artifact = self.artifact_at(mate_id, &target);
            if let Some(d) = self
                .artifact_drafts
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get_mut(key)
            {
                d.opened = true;
                d.artifact = artifact.clone();
            }
        } else if let Some(d) = self
            .artifact_drafts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(key)
        {
            artifact = d.artifact.clone();
        }
        self.emit_draft(mate_id, id, &target, artifact, (&f.field, f.append), None);
    }

    /// The call's text, for its step's diff card, up to the cap per field.
    fn forward_card_text(&self, mate_id: &str, id: &str, f: &StepInput) {
        if f.append.is_empty() || !is_card_field(&f.tool, &f.field) {
            return;
        }
        let key = (mate_id.to_owned(), id.to_owned());
        let take = {
            let mut drafts = self
                .artifact_drafts
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let Some(d) = drafts.get_mut(&key) else {
                return;
            };
            let sent = d.forwarded.entry(f.field.clone()).or_insert(0);
            let room = MAX_CARD_FIELD.saturating_sub(*sent);
            let part: String = f.append.chars().take(room).collect();
            *sent += part.chars().count();
            part
        };
        if take.is_empty() {
            return;
        }
        self.emit(StreamEvent::StepInput {
            mate_id: mate_id.to_owned(),
            id: id.to_owned(),
            path: f.path.clone(),
            field: f.field.clone(),
            append: take,
        });
    }

    /// The call ended: its version is made, or its draft goes.
    fn finish_draft(&self, key: &(String, String), end: StepInputEnd) {
        let (mate_id, id) = key;
        let Some(d) = self
            .artifact_drafts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(key)
        else {
            return;
        };
        let Some(target) = d.target else { return };
        let ended = match end {
            StepInputEnd::Failed => None,
            StepInputEnd::Done if is_artifact_tool(&d.tool) => {
                // The tool published it before its result came.
                self.artifact_at(mate_id, &target)
            }
            StepInputEnd::Done => self.publish_written(mate_id, &target),
        };
        if d.opened {
            let end = if ended.is_some() {
                DraftEnd::Committed
            } else {
                DraftEnd::Dropped
            };
            self.emit_draft(mate_id, id, &target, ended, ("", String::new()), Some(end));
        }
    }

    /// Publishes the file a `Write`/`Edit`/`MultiEdit` just wrote, as the
    /// next version of its artifact. Its id, when there is one.
    fn publish_written(&self, mate_id: &str, path: &Path) -> Option<String> {
        // Not followed, as the folder's own publish doesn't.
        if !std::fs::symlink_metadata(path).ok()?.is_file() {
            return None;
        }
        let mut bytes = Vec::new();
        std::fs::File::open(path)
            .and_then(|f| {
                f.take(artifacts::MAX_ARTIFACT_BYTES as u64 + 1)
                    .read_to_end(&mut bytes)
            })
            .ok()?;
        match self.publish_artifact(mate_id, path, &bytes, None) {
            Ok((id, _)) => Some(id),
            Err(e) => {
                tracing::warn!("not publishing {}: {e}", path.display());
                None
            }
        }
    }

    /// The mate's turn ended: a draft still open lost its call, so it
    /// goes. Never call with the core locked.
    pub(super) fn drop_drafts(&self, mate_id: &str) {
        let open: Vec<(String, Draft)> = {
            let mut drafts = self
                .artifact_drafts
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let keys: Vec<_> = drafts
                .keys()
                .filter(|(m, _)| m == mate_id)
                .cloned()
                .collect();
            keys.into_iter()
                .filter_map(|k| drafts.remove(&k).map(|d| (k.1, d)))
                .collect()
        };
        for (id, d) in open {
            if let (true, Some(target)) = (d.opened, d.target) {
                self.emit_draft(
                    mate_id,
                    &id,
                    &target,
                    d.artifact,
                    ("", String::new()),
                    Some(DraftEnd::Dropped),
                );
            }
        }
    }
}
