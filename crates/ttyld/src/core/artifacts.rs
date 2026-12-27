//! Artifacts (docs/ARTIFACTS.md): files a mate publishes for the owner to
//! open again, on the Mac or the phone. The same mate publishing the same
//! path again makes the next version of the same artifact. Each version is
//! a copy under `data_dir/artifacts/<id>/`, so later edits to the source
//! file never change what the owner already saw.

use super::*;
use sha2::{Digest, Sha256};
use std::io::Read;
use std::time::SystemTime;
use ttyl_api::api::{ArtifactAuthor, ArtifactVersion, ArtifactView, RouterRef};
use ttyl_api::channel::ArtifactAck;

/// Largest version a mate may publish.
pub const MAX_ARTIFACT_BYTES: usize = 25 * 1024 * 1024;
/// Versions kept per artifact: the first and the newest.
pub const MAX_ARTIFACT_VERSIONS: u32 = 50;
const MAX_TITLE_CHARS: usize = 120;

/// The extension of `path`, lowercased, when it's a plain one.
pub(super) fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .filter(|e| e.len() <= 16 && e.chars().all(|c| c.is_ascii_alphanumeric()))
        .map(str::to_ascii_lowercase)
        .unwrap_or_default()
}

/// What a file with this extension holds, before its bytes are looked at.
pub(super) fn ext_kind(ext: &str) -> ArtifactKind {
    match ext {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" => ArtifactKind::Image,
        "md" | "markdown" => ArtifactKind::Doc,
        "csv" | "tsv" => ArtifactKind::Table,
        "html" | "htm" => ArtifactKind::Page,
        "mmd" | "mermaid" => ArtifactKind::Diagram,
        _ => ArtifactKind::Code,
    }
}

fn kind_of(path: &Path, ext: &str, bytes: &[u8]) -> Result<ArtifactKind> {
    let kind = ext_kind(ext);
    if matches!(ext, "png" | "jpg" | "jpeg" | "gif" | "webp") {
        return Ok(kind);
    }
    if std::str::from_utf8(bytes).is_err() || bytes.contains(&0) {
        return Err(CoreError::BadRequest(format!(
            "`{}` isn't text or an image; send it with send_file instead",
            path.display()
        )));
    }
    Ok(kind)
}

/// One line of at most [`MAX_TITLE_CHARS`], or `None` when blank.
pub(super) fn clean_title(t: &str) -> Option<String> {
    let t: String = t
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(MAX_TITLE_CHARS)
        .collect();
    (!t.is_empty()).then_some(t)
}

/// `meal-plan.md` reads as "Meal plan".
fn title_from(path: &Path) -> String {
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().replace(['-', '_'], " "))
        .unwrap_or_default();
    let Some(t) = clean_title(&stem) else {
        return "Untitled".into();
    };
    let mut chars = t.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => t,
    }
}

/// How a new version came to be, which says who wrote it and how its
/// message reads.
pub(super) enum Made<'a> {
    /// The mate published it.
    Published,
    /// ttyld found the file in the fallback folder after a turn.
    Folder {
        turn: Option<&'a EndedTurn>,
        modified: SystemTime,
    },
    /// The owner restored version n.
    Restored(u32),
    /// The owner edited version n (core/artifact_edits.rs). Refused when n
    /// isn't the latest.
    Edited(u32),
}

pub(super) struct EndedTurn {
    pub id: String,
    /// The original delivery still applies if a disconnect queued it again.
    pub delivered_at: Option<i64>,
}

/// The latest version of the artifact for this mate and path.
struct Latest {
    id: String,
    title: String,
    n: u32,
    sha256: Option<String>,
    /// The session of its message: where the artifact is.
    session: Option<String>,
    workspace: u32,
}

impl Core {
    fn artifacts_root(&self, mate_id: &str) -> PathBuf {
        self.cfg
            .data_dir
            .join("mates")
            .join(mate_id)
            .join("artifacts")
    }

    /// The mate's artifacts folder for one workspace (docs/ARTIFACTS.md,
    /// "Fallback folder"), made if missing. It's outside the workspace, so
    /// the owner's checkout stays clean, no two mates share one, and the
    /// same file name in two workspaces is two artifacts. Canonical, so a
    /// file in it has one path however it's reached.
    pub(super) fn artifact_folder(
        &self,
        mate_id: &str,
        workspace: u32,
    ) -> std::io::Result<PathBuf> {
        let dir = self.artifacts_root(mate_id).join(workspace.to_string());
        std::fs::create_dir_all(&dir)?;
        dir.canonicalize()
    }

    /// Each of the mate's artifacts folders. A worker keeps the folder it
    /// started with when its mate moves without a restart, so all of them
    /// are published.
    pub(super) fn artifact_folders(&self, mate_id: &str) -> Vec<PathBuf> {
        let Ok(root) = self.artifacts_root(mate_id).canonicalize() else {
            return Vec::new();
        };
        std::fs::read_dir(root)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
            .filter(|e| {
                e.file_name()
                    .to_str()
                    .is_some_and(|n| n.parse::<u32>().is_ok())
            })
            .map(|e| e.path())
            .collect()
    }

    /// [`Self::publish_folders`] when a turn of the mate's ended since the
    /// last call.
    /// Never call with the core locked.
    pub(super) fn publish_artifact_folder(&self, mate_id: &str) {
        let ended = self
            .lock()
            .live
            .get_mut(mate_id)
            .and_then(|l| l.turn_ended.take());
        if let Some(turn) = ended {
            self.drop_drafts(mate_id);
            self.publish_folders(mate_id, Some(&turn));
        }
    }

    /// Publishes each file at the top of the mate's artifacts folders,
    /// oldest first, as the next version of the artifact for that path. A
    /// file is read again only once its size or mtime changes, so a file
    /// publishing refuses (binary, too big) is logged once, and the mate's
    /// box hears nothing of it.
    /// Never call with the core locked.
    pub(super) fn publish_folders(&self, mate_id: &str, turn: Option<&EndedTurn>) {
        let mut files: Vec<(SystemTime, PathBuf, u64)> = self
            .artifact_folders(mate_id)
            .into_iter()
            .flat_map(|dir| std::fs::read_dir(dir).into_iter().flatten().flatten())
            .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
            .filter_map(|e| {
                // Not followed, so links and folders are left out.
                let m = e.metadata().ok().filter(|m| m.is_file())?;
                Some((m.modified().ok()?, e.path(), m.len()))
            })
            .collect();
        files.sort();
        let mut seen = self
            .artifact_files
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        for (modified, path, size) in files {
            if seen.get(&path) == Some(&(size, modified)) {
                continue;
            }
            let mut bytes = Vec::new();
            let published = std::fs::File::open(&path)
                .and_then(|f| {
                    f.take(MAX_ARTIFACT_BYTES as u64 + 1)
                        .read_to_end(&mut bytes)
                })
                .map_err(CoreError::from)
                .and_then(|_| {
                    self.publish_version(
                        mate_id,
                        &path,
                        &bytes,
                        None,
                        Made::Folder { turn, modified },
                    )
                });
            match published {
                Ok((id, version)) => self.resolve_comments(&id, version),
                Err(CoreError::BadRequest(why)) => {
                    tracing::warn!("not publishing {}: {why}", path.display())
                }
                Err(e) => {
                    tracing::warn!("could not publish {}: {e}", path.display());
                    continue;
                }
            }
            seen.insert(path, (size, modified));
        }
    }

    /// Publishes `bytes`, read from `source_path`, as the next version of
    /// the mate's artifact for that path, creating it on the first publish,
    /// and announces it in the mate's box. Bytes equal to the latest
    /// version's add nothing. A `title` renames the artifact. Returns the
    /// artifact's id and its latest version.
    pub fn publish_artifact(
        &self,
        mate_id: &str,
        source_path: &Path,
        bytes: &[u8],
        title: Option<&str>,
    ) -> Result<(String, u32)> {
        let (id, n) = self.publish_version(mate_id, source_path, bytes, title, Made::Published)?;
        self.resolve_comments(&id, n);
        Ok((id, n))
    }

    /// [`Self::publish_artifact`], announcing the new version as "Restored
    /// v<n> as v<m>" or "Edited v<n> as v<m>" when the owner made it.
    pub(super) fn publish_version(
        &self,
        mate_id: &str,
        source_path: &Path,
        bytes: &[u8],
        title: Option<&str>,
        made: Made<'_>,
    ) -> Result<(String, u32)> {
        if bytes.len() > MAX_ARTIFACT_BYTES {
            return Err(CoreError::BadRequest(
                "artifacts are limited to 25 MB".into(),
            ));
        }
        let ext = extension(source_path);
        let kind = kind_of(source_path, &ext, bytes)?;
        let sha256: String = Sha256::digest(bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let source = source_path.to_string_lossy().into_owned();
        let title = title.and_then(clean_title);
        let mut inner = self.lock();
        let workspace = sessions::workspace_of(&inner.db, mate_id)?
            .ok_or_else(|| CoreError::NotFound(format!("no mate `{mate_id}`")))?;
        let latest: Option<Latest> = inner
            .db
            .query_row(
                "SELECT a.id, a.title, a.latest, v.sha256, m.session_id, a.workspace_id FROM artifacts a
                 LEFT JOIN artifact_versions v ON v.artifact_id = a.id AND v.n = a.latest
                 LEFT JOIN messages m ON m.id = v.msg_id
                 WHERE a.mate_id = ?1 AND a.source_path = ?2",
                params![mate_id, source],
                |r| {
                    Ok(Latest {
                        id: r.get(0)?,
                        title: r.get(1)?,
                        n: r.get(2)?,
                        sha256: r.get(3)?,
                        session: r.get(4)?,
                        workspace: r.get(5)?,
                    })
                },
            )
            .optional()?;
        let live = inner.live.get(mate_id);
        let active = live
            .and_then(|l| l.turns.last())
            .filter(|t| t.ended_at.is_none());
        let authored = matches!(made, Made::Published | Made::Folder { .. });
        let turn = match made {
            Made::Published => {
                router_chat::mate_turn(&inner.db, mate_id, active.map(|t| t.turn.as_str()), None)?
            }
            Made::Folder {
                turn: Some(turn),
                modified,
            } => {
                let folder_workspace = source_path
                    .parent()
                    .and_then(Path::file_name)
                    .and_then(|n| n.to_str())
                    .and_then(|n| n.parse::<u32>().ok());
                router_chat::mate_turn(&inner.db, mate_id, Some(&turn.id), turn.delivered_at)?
                    .filter(|t| {
                        folder_workspace == Some(t.workspace)
                            && modified
                                .duration_since(SystemTime::UNIX_EPOCH)
                                .is_ok_and(|at| at.as_millis() >= t.delivered_at as u128)
                    })
            }
            _ => None,
        }
        .filter(|t| latest.as_ref().is_none_or(|a| a.workspace == t.workspace));
        let label = live.filter(|l| !l.closing).map(Live::label);
        if let Made::Edited(base) = made {
            match &latest {
                None => return Err(CoreError::NotFound("no such artifact".into())),
                Some(l) if l.n != base => {
                    return Err(CoreError::Conflict(format!(
                        "v{} is the latest now; edit that instead",
                        l.n
                    )))
                }
                Some(_) => {}
            }
        }
        let now = now_ms();
        if let Some(l) = latest
            .as_ref()
            .filter(|l| l.sha256.as_deref() == Some(sha256.as_str()))
        {
            if let Some(t) = title.filter(|t| *t != l.title) {
                inner.db.execute(
                    "UPDATE artifacts SET title = ?2, updated_at = ?3 WHERE id = ?1",
                    params![l.id, t, now],
                )?;
                self.emit_artifact(&inner, &l.id)?;
            }
            return Ok((l.id.clone(), l.n));
        }

        let (id, n, title) = match &latest {
            Some(l) => (
                l.id.clone(),
                l.n + 1,
                title.unwrap_or_else(|| l.title.clone()),
            ),
            None => (
                new_id("a"),
                1,
                title.unwrap_or_else(|| title_from(source_path)),
            ),
        };
        let dir = self.cfg.data_dir.join("artifacts").join(&id);
        std::fs::create_dir_all(&dir)?;
        let path = dir.join(if ext.is_empty() {
            n.to_string()
        } else {
            format!("{n}.{ext}")
        });
        std::fs::write(&path, bytes)?;
        inner.db.execute_batch("BEGIN")?;
        let written = (|| {
            if latest.is_none() {
                inner.db.execute(
                    "INSERT INTO artifacts (id, mate_id, workspace_id, title, kind, source_path,
                                            latest, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
                    params![id, mate_id, workspace, title, kind.as_str(), source, n, now],
                )?;
            } else {
                inner.db.execute(
                    "UPDATE artifacts SET title = ?2, latest = ?3, updated_at = ?4 WHERE id = ?1",
                    params![id, title, n, now],
                )?;
            }
            let mut msg = insert_message(
                &mut inner,
                mate_id,
                Role::Mate,
                EventKind::Chat,
                &match made {
                    Made::Published | Made::Folder { .. } => title.clone(),
                    Made::Restored(v) => format!("Restored v{v} as v{n}"),
                    Made::Edited(v) => format!("Edited v{v} as v{n}"),
                },
                None,
                None,
                None,
            )?;
            // A version the owner made leaves the artifact in its session.
            if let Some(s) = latest
                .as_ref()
                .and_then(|l| l.session.clone())
                .filter(|_| !authored)
            {
                msg.session = Some(s);
            }
            inner.db.execute(
                "UPDATE messages SET artifact_id = ?2, artifact_version = ?3, session_id = ?4
                 WHERE id = ?1",
                params![msg.id, id, n, msg.session],
            )?;
            inner.db.execute(
                "INSERT INTO artifact_versions (artifact_id, n, path, size, sha256, msg_id,
                                                created_at, author)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    id,
                    n,
                    path.display().to_string(),
                    bytes.len() as i64,
                    sha256,
                    msg.id,
                    now,
                    match made {
                        Made::Edited(_) => ArtifactAuthor::Owner,
                        _ => ArtifactAuthor::Mate,
                    }
                    .as_str()
                ],
            )?;
            if let (Some(turn), Some(label)) = (&turn, &label) {
                router_chat::post_mate_message(
                    &inner.db,
                    turn,
                    &msg,
                    label,
                    &[RouterRef::Artifact {
                        id: id.clone(),
                        title: title.clone(),
                        version: Some(n),
                        source: source_path
                            .file_name()
                            .map(|name| name.to_string_lossy().into_owned()),
                    }],
                )?;
            }
            let pruned = prune(&inner.db, &id)?;
            inner.db.execute_batch("COMMIT")?;
            Ok::<_, rusqlite::Error>((msg, pruned))
        })();
        let (msg, pruned) = match written {
            Ok(w) => w,
            Err(e) => {
                let _ = inner.db.execute_batch("ROLLBACK");
                let _ = std::fs::remove_file(&path);
                return Err(e.into());
            }
        };
        for p in pruned {
            let _ = std::fs::remove_file(p);
        }
        self.emit(StreamEvent::Message {
            message: MessageView {
                artifact: Some(ArtifactRef {
                    id: id.clone(),
                    title,
                    kind,
                    version: n,
                }),
                ..msg
            },
        });
        self.emit_artifact(&inner, &id)?;
        drop(inner);
        if turn.is_some() && label.is_some() {
            self.flush_router_chat();
        }
        Ok((id, n))
    }

    /// A tool call on `conn` counts as the mate's activity and answers any
    /// prompt it raised. `None` when `conn` is no longer the mate's channel.
    pub(super) fn touch_channel(&self, mate_id: &str, conn: u64) -> Option<()> {
        let mut inner = self.lock();
        let l = inner
            .live
            .get_mut(mate_id)
            .filter(|l| l.channel.as_ref().map(|c| c.0) == Some(conn))?;
        l.last_activity_at = now_ms();
        l.nudged_at = None;
        self.resolve_in_terminal(&mut inner, mate_id);
        self.refresh(&mut inner, mate_id, false);
        Some(())
    }

    /// The `preview` tool: renders the file the channel read as the Mac's
    /// frame would (preview.rs). Async, so the hub runs it off its reader.
    pub async fn on_preview(
        &self,
        mate_id: &str,
        conn: u64,
        req: u64,
        name: &str,
        data_b64: &str,
        theme: ttyl_api::api::Theme,
    ) -> Option<DaemonFrame> {
        self.touch_channel(mate_id, conn)?;
        let answer = match base64::engine::general_purpose::STANDARD.decode(data_b64) {
            Ok(bytes) => {
                crate::preview::render(crate::preview::helper(), name, &bytes, theme).await
            }
            Err(_) => Err("file data is not valid base64".into()),
        };
        Some(match answer {
            Ok(answer) => DaemonFrame::Preview { req, answer },
            Err(e) => DaemonFrame::Ack {
                req,
                ok: false,
                error: Some(e),
                artifact: None,
            },
        })
    }

    /// The `artifact` tool: publishes the file the channel read and acks
    /// with the version. `None` when `conn` is no longer the mate's channel.
    pub(super) fn on_artifact(
        &self,
        mate_id: &str,
        conn: u64,
        req: u64,
        path: &str,
        title: Option<&str>,
        data_b64: &str,
    ) -> Option<DaemonFrame> {
        self.touch_channel(mate_id, conn)?;
        let published = base64::engine::general_purpose::STANDARD
            .decode(data_b64)
            .map_err(|_| CoreError::BadRequest("file data is not valid base64".into()))
            .and_then(|bytes| self.publish_artifact(mate_id, Path::new(path), &bytes, title))
            .and_then(|(id, version)| {
                let title = self.artifact(&id)?.title;
                Ok(ArtifactAck { id, version, title })
            });
        Some(match published {
            Ok(a) => DaemonFrame::Ack {
                req,
                ok: true,
                error: None,
                artifact: Some(a),
            },
            Err(e) => DaemonFrame::Ack {
                req,
                ok: false,
                error: Some(e.to_string()),
                artifact: None,
            },
        })
    }

    /// One artifact and the versions it keeps.
    pub fn artifact(&self, id: &str) -> Result<ArtifactView> {
        let inner = self.lock();
        views(&inner.db, "WHERE id = ?1", [id])?
            .pop()
            .ok_or_else(|| CoreError::NotFound("no such artifact".into()))
    }

    /// The session of the message that announced the artifact's latest
    /// version, where a message about the artifact belongs
    /// (docs/PROJECTS-PHASE-3.md, "The data shape"), while it is its
    /// maker's: the artifact stays with its maker when the owner gives that
    /// session to another mate (core/sessions.rs), so then it is `None`.
    pub fn artifact_session(&self, id: &str) -> Result<Option<String>> {
        session_of(&self.lock().db, id)
    }

    /// The mates' artifacts, most recently updated first, from one workspace
    /// or one mate when given. A page drawn on the Prototypes board has no
    /// mate and is listed there (core/prototypes.rs).
    pub fn artifacts(
        &self,
        workspace: Option<u32>,
        mate_id: Option<&str>,
    ) -> Result<Vec<ArtifactView>> {
        let inner = self.lock();
        Ok(views(
            &inner.db,
            "WHERE mate_id != '' AND (?1 IS NULL OR workspace_id = ?1)
                   AND (?2 IS NULL OR mate_id = ?2)
             ORDER BY updated_at DESC",
            params![workspace, mate_id],
        )?)
    }

    /// The file holding version `n`, and the name it was published from.
    pub fn artifact_file(&self, id: &str, n: u32) -> Result<(String, PathBuf)> {
        let inner = self.lock();
        let (source, path): (String, String) = inner
            .db
            .query_row(
                "SELECT a.source_path, v.path FROM artifacts a
                 JOIN artifact_versions v ON v.artifact_id = a.id
                 WHERE a.id = ?1 AND v.n = ?2",
                params![id, n],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or_else(|| CoreError::NotFound("no such artifact version".into()))?;
        let name = Path::new(&source)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        Ok((name, PathBuf::from(path)))
    }

    /// Publishes version `n`'s bytes as the artifact's next version, from
    /// the mate's side like any other. When they equal the latest's, nothing
    /// changes. Returns the artifact as it is after.
    pub fn restore_artifact(&self, id: &str, n: u32) -> Result<ArtifactView> {
        let (mate_id, source, path): (String, String, String) = self
            .lock()
            .db
            .query_row(
                "SELECT a.mate_id, a.source_path, v.path FROM artifacts a
                 JOIN artifact_versions v ON v.artifact_id = a.id
                 WHERE a.id = ?1 AND v.n = ?2",
                params![id, n],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?
            .ok_or_else(|| CoreError::NotFound("no such artifact version".into()))?;
        let bytes = std::fs::read(path)?;
        self.publish_version(
            &mate_id,
            Path::new(&source),
            &bytes,
            None,
            Made::Restored(n),
        )?;
        self.artifact(id)
    }

    /// A unified diff from version `from` to version `to` of a text
    /// artifact, its files named `a/v<from>` and `b/v<to>`. Empty when
    /// they're equal.
    pub fn artifact_changes(&self, id: &str, from: u32, to: u32) -> Result<String> {
        if self.artifact(id)?.kind == ArtifactKind::Image {
            return Err(CoreError::BadRequest(
                "an image has no text to compare".into(),
            ));
        }
        let (_, old) = self.artifact_file(id, from)?;
        let (_, new) = self.artifact_file(id, to)?;
        let dir = old.parent().unwrap_or(Path::new("/"));
        let out = factory::git_in(
            dir,
            &[
                "diff",
                "--no-index",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--",
                &old.to_string_lossy(),
                &new.to_string_lossy(),
            ],
        )?;
        // 1 means they differ.
        if !matches!(out.status.code(), Some(0 | 1)) {
            return Err(CoreError::Internal(anyhow::anyhow!(
                "git diff failed: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            )));
        }
        let diff = String::from_utf8_lossy(&out.stdout);
        // git's header names the files where ttyld keeps them.
        Ok(match diff.find("\n@@") {
            Some(at) => format!("--- a/v{from}\n+++ b/v{to}{}", &diff[at..]),
            None => String::new(),
        })
    }

    /// Deletes an artifact and every version's file, and its source when
    /// that's in one of the mate's artifacts folders, or the next turn's end
    /// would publish it again. The messages that announced it stay, without
    /// it.
    pub fn delete_artifact(&self, id: &str) -> Result<()> {
        let (mate_id, source): (String, String) = {
            let inner = self.lock();
            let on_board: Option<(String, u32)> = inner
                .db
                .query_row(
                    "SELECT id, workspace_id FROM prototypes WHERE artifact_id = ?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let tx = inner.db.unchecked_transaction()?;
            let found = tx
                .query_row(
                    "SELECT mate_id, source_path FROM artifacts WHERE id = ?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?
                .ok_or_else(|| CoreError::NotFound("no such artifact".into()))?;
            tx.execute("DELETE FROM artifacts WHERE id = ?1", [id])?;
            tx.execute("DELETE FROM artifact_versions WHERE artifact_id = ?1", [id])?;
            tx.execute("DELETE FROM artifact_grants WHERE artifact_id = ?1", [id])?;
            tx.execute("DELETE FROM artifact_state WHERE artifact_id = ?1", [id])?;
            tx.execute("DELETE FROM prototypes WHERE artifact_id = ?1", [id])?;
            tx.commit()?;
            if let Some((id, workspace)) = on_board {
                self.emit(StreamEvent::PrototypeRemoved { id, workspace });
            }
            found
        };
        let source = Path::new(&source);
        if !mate_id.is_empty()
            && self
                .artifact_folders(&mate_id)
                .iter()
                .any(|d| source.parent() == Some(d.as_path()))
        {
            let _ = std::fs::remove_file(source);
        }
        match std::fs::remove_dir_all(self.cfg.data_dir.join("artifacts").join(id)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }

    pub(super) fn emit_artifact(&self, inner: &Inner, id: &str) -> Result<()> {
        let found = views(&inner.db, "WHERE id = ?1 AND mate_id != ''", [id])?.pop();
        if let Some(artifact) = found {
            self.emit(StreamEvent::Artifact { artifact });
        }
        Ok(())
    }
}

/// [`Core::artifact_session`], on a locked core.
pub(super) fn session_of(db: &Connection, id: &str) -> Result<Option<String>> {
    db.query_row(
        "SELECT s.id FROM artifacts a
         JOIN artifact_versions v ON v.artifact_id = a.id AND v.n = a.latest
         LEFT JOIN messages m ON m.id = v.msg_id
         LEFT JOIN sessions s ON s.id = m.session_id AND s.mate_id = a.mate_id
         WHERE a.id = ?1",
        [id],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(|| CoreError::NotFound("no such artifact".into()))
}

/// Drops the oldest versions past [`MAX_ARTIFACT_VERSIONS`], never the
/// first, and returns their files.
pub(super) fn prune(db: &Connection, id: &str) -> rusqlite::Result<Vec<PathBuf>> {
    let old: Vec<(u32, String)> = db
        .prepare(
            "SELECT n, path FROM artifact_versions WHERE artifact_id = ?1 AND n > 1
             ORDER BY n DESC LIMIT -1 OFFSET ?2",
        )?
        .query_map(params![id, MAX_ARTIFACT_VERSIONS - 1], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    if let Some((newest, _)) = old.first() {
        db.execute(
            "DELETE FROM artifact_versions WHERE artifact_id = ?1 AND n > 1 AND n <= ?2",
            params![id, newest],
        )?;
    }
    Ok(old.into_iter().map(|(_, p)| PathBuf::from(p)).collect())
}

/// Resolves a Captain reference to an immutable version in its workspace.
pub(crate) fn as_attachment(
    db: &Connection,
    workspace: u32,
    id: &str,
    version: Option<u32>,
) -> Result<Attachment> {
    let (title, kind, path, size, source, version): (String, String, String, i64, String, u32) = db
        .query_row(
            "SELECT a.title, a.kind, v.path, v.size, a.source_path, v.n FROM artifacts a
             JOIN artifact_versions v ON v.artifact_id = a.id AND v.n = COALESCE(?3, a.latest)
             WHERE a.id = ?1 AND a.workspace_id = ?2",
            params![id, workspace, version],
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
        .optional()?
        .ok_or_else(|| {
            CoreError::BadRequest(format!(
                "no matching version of artifact `{id}` in this workspace"
            ))
        })?;
    let source = Path::new(&source)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned());
    Ok(Attachment {
        name: title,
        path,
        kind: if ArtifactKind::parse(&kind) == ArtifactKind::Image {
            AttachmentKind::Image
        } else {
            AttachmentKind::File
        },
        size: size as u64,
        artifact: Some(id.to_owned()),
        artifact_version: Some(version),
        artifact_source: source,
    })
}

/// Artifacts matching `filter` (a `WHERE` clause and what follows), with
/// their versions oldest first.
pub(super) fn views(
    db: &Connection,
    filter: &str,
    args: impl rusqlite::Params,
) -> rusqlite::Result<Vec<ArtifactView>> {
    let mut out: Vec<ArtifactView> = db
        .prepare(&format!(
            "SELECT id, mate_id, workspace_id, title, kind, latest, created_at, updated_at,
                    source_path
             FROM artifacts {filter}"
        ))?
        .query_map(args, |r| {
            Ok(ArtifactView {
                id: r.get(0)?,
                mate_id: r.get(1)?,
                workspace_id: r.get(2)?,
                title: r.get(3)?,
                kind: ArtifactKind::parse(&r.get::<_, String>(4)?),
                name: Path::new(&r.get::<_, String>(8)?)
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                latest: r.get(5)?,
                created_at: r.get(6)?,
                updated_at: r.get(7)?,
                versions: Vec::new(),
                grants: Vec::new(),
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut stmt = db.prepare(
        "SELECT n, size, created_at, author FROM artifact_versions
         WHERE artifact_id = ?1 ORDER BY n",
    )?;
    for a in &mut out {
        a.versions = stmt
            .query_map([&a.id], |r| {
                Ok(ArtifactVersion {
                    n: r.get(0)?,
                    size: r.get::<_, i64>(1)? as u64,
                    created_at: r.get(2)?,
                    author: ArtifactAuthor::parse(
                        r.get::<_, Option<String>>(3)?.as_deref().unwrap_or(""),
                    ),
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        a.grants = grants::of(db, &a.id)?;
    }
    Ok(out)
}
