//! Sharing artifacts (docs/ARTIFACTS-PHASE-3.md, C1): a link anyone can
//! open to one version, on the share service (share.rs), made with the
//! owner's GitHub sign-in. The `shares` table holds each live link.
//!
//! Deleting an artifact unshares it first, and fails when the share
//! service can't be reached: a link nobody can see in the app anymore must
//! not stay live. Links already unshared stay unshared, so trying again
//! finishes the job.

use super::*;
use crate::share::{ShareService, Upload};
use ttyl_api::api::{ArtifactShare, ArtifactView, ShareArtifact};

/// The artifact's links matching `filter` (after `WHERE`), oldest first.
fn links(
    db: &Connection,
    filter: &str,
    args: impl rusqlite::Params,
) -> rusqlite::Result<Vec<ArtifactShare>> {
    db.prepare(&format!(
        "SELECT slug, url, n, created_at FROM shares WHERE {filter} ORDER BY created_at, slug"
    ))?
    .query_map(args, |r| {
        Ok(ArtifactShare {
            slug: r.get(0)?,
            url: r.get(1)?,
            version: r.get(2)?,
            created_at: r.get(3)?,
        })
    })?
    .collect()
}

/// Fills in each artifact's links.
pub(super) fn fill(db: &Connection, artifacts: &mut [ArtifactView]) -> rusqlite::Result<()> {
    for a in artifacts {
        a.shares = links(db, "artifact_id = ?1", [&a.id])?;
    }
    Ok(())
}

fn exists(db: &Connection, id: &str) -> rusqlite::Result<bool> {
    db.query_row("SELECT 1 FROM artifacts WHERE id = ?1", [id], |_| Ok(()))
        .optional()
        .map(|r| r.is_some())
}

/// What the share service is told about a version.
struct Version {
    title: String,
    name: String,
    kind: ArtifactKind,
    path: PathBuf,
}

impl Core {
    /// Hooks up the share service (once, at startup).
    pub fn set_share(&self, share: Arc<ShareService>) {
        let _ = self.share.set(share);
    }

    fn share_service(&self) -> Result<&Arc<ShareService>> {
        self.share
            .get()
            .ok_or_else(|| CoreError::Unavailable("sharing isn't set up in this ttyld".into()))
    }

    /// The owner's GitHub token, or why sharing needs a sign-in.
    async fn share_token(&self) -> Result<String> {
        let needed = || CoreError::SignInNeeded("sign in to GitHub to share artifacts".into());
        let github = self.github().map_err(|_| needed())?;
        if !github.signed_in() {
            return Err(needed());
        }
        github.access_token().await.map_err(|e| match e {
            CoreError::Conflict(why) => CoreError::SignInNeeded(why),
            CoreError::NotFound(_) => needed(),
            e => e,
        })
    }

    fn emit_shares(&self, id: &str) {
        if let Ok(artifact) = self.artifact(id) {
            self.emit(StreamEvent::Artifact { artifact });
        }
    }

    /// Uploads version `req.version` and keeps the link. A version that
    /// already has a link answers it; `req.replace` moves that link to
    /// the version instead of making a new one.
    pub async fn share_artifact(&self, id: &str, req: ShareArtifact) -> Result<ArtifactShare> {
        let (version, kept) = {
            let inner = self.lock();
            let version = inner
                .db
                .query_row(
                    "SELECT a.title, a.source_path, a.kind, v.path FROM artifacts a
                     JOIN artifact_versions v ON v.artifact_id = a.id
                     WHERE a.id = ?1 AND v.n = ?2",
                    params![id, req.version],
                    |r| {
                        Ok(Version {
                            title: r.get(0)?,
                            name: Path::new(&r.get::<_, String>(1)?)
                                .file_name()
                                .map(|n| n.to_string_lossy().into_owned())
                                .unwrap_or_default(),
                            kind: ArtifactKind::parse(&r.get::<_, String>(2)?),
                            path: PathBuf::from(r.get::<_, String>(3)?),
                        })
                    },
                )
                .optional()?
                .ok_or_else(|| CoreError::NotFound("no such artifact version".into()))?;
            let kept = match &req.replace {
                None => links(
                    &inner.db,
                    "artifact_id = ?1 AND n = ?2",
                    params![id, req.version],
                )?,
                Some(slug) => {
                    let link = links(
                        &inner.db,
                        "artifact_id = ?1 AND slug = ?2",
                        params![id, slug],
                    )?;
                    if link.is_empty() {
                        return Err(CoreError::NotFound("no such link".into()));
                    }
                    link.into_iter()
                        .filter(|l| l.version == req.version)
                        .collect()
                }
            };
            (version, kept)
        };
        if let Some(link) = kept.into_iter().next() {
            return Ok(link);
        }

        let service = self.share_service()?;
        let token = self.share_token().await?;
        let bytes = tokio::fs::read(&version.path).await?;
        // Every artifact that isn't a known image is text.
        let content_type = match crate::api::content_type(&version.name) {
            "application/octet-stream" => "text/plain; charset=utf-8",
            t => t,
        };
        let link = service
            .put(
                &token,
                req.replace.as_deref(),
                Upload {
                    bytes,
                    content_type,
                    kind: version.kind,
                    title: &version.title,
                    name: &version.name,
                    theme: req.theme,
                },
            )
            .await?;

        let now = now_ms();
        let deleted = {
            let inner = self.lock();
            if exists(&inner.db, id)? {
                if let Some(old) = &req.replace {
                    inner.db.execute(
                        "UPDATE shares SET slug = ?2, n = ?3, url = ?4 WHERE slug = ?1",
                        params![old, link.slug, req.version, link.url],
                    )?;
                } else {
                    inner.db.execute(
                        "INSERT OR REPLACE INTO shares (slug, artifact_id, n, url, created_at)
                         VALUES (?1, ?2, ?3, ?4, ?5)",
                        params![link.slug, id, req.version, link.url, now],
                    )?;
                }
                false
            } else {
                true
            }
        };
        if deleted {
            // Deleted while uploading: nothing may point at it now.
            service.delete(&token, &link.slug).await?;
            return Err(CoreError::NotFound("no such artifact".into()));
        }
        self.emit_shares(id);
        let mut shared = links(&self.lock().db, "slug = ?1", [&link.slug])?;
        shared
            .pop()
            .ok_or_else(|| CoreError::NotFound("no such link".into()))
    }

    /// Deletes the artifact's link `slug`, or every link it has. Asks the
    /// share service only when there is a link to delete.
    pub async fn unshare_artifact(&self, id: &str, slug: Option<&str>) -> Result<()> {
        let gone = {
            let inner = self.lock();
            if !exists(&inner.db, id)? {
                return Err(CoreError::NotFound("no such artifact".into()));
            }
            links(
                &inner.db,
                "artifact_id = ?1 AND (?2 IS NULL OR slug = ?2)",
                params![id, slug],
            )?
        };
        if gone.is_empty() {
            return match slug {
                Some(_) => Err(CoreError::NotFound("no such link".into())),
                None => Ok(()),
            };
        }
        let service = self.share_service()?;
        let token = self.share_token().await?;
        let mut done = Ok(());
        for link in gone {
            done = service.delete(&token, &link.slug).await;
            if done.is_err() {
                break;
            }
            self.lock()
                .db
                .execute("DELETE FROM shares WHERE slug = ?1", [&link.slug])?;
        }
        self.emit_shares(id);
        done
    }

    /// Unshares the artifact, then deletes it ([`Self::delete_artifact`]).
    pub async fn remove_artifact(&self, id: &str) -> Result<()> {
        self.unshare_artifact(id, None).await?;
        self.delete_artifact(id)
    }
}

#[cfg(test)]
mod tests;
