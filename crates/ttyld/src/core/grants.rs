//! What an artifact's page may do through the Mac's frame bridge
//! (docs/ARTIFACTS-PHASE-3.md, C8): the owner's grants, the state a page
//! keeps, and the message a page sends its mate. The app asks before it
//! calls; these checks are the ones that hold whatever calls.

use super::*;
use ttyl_api::api::{ArtifactGrant, ArtifactView, MAX_ARTIFACT_STATE_BYTES};

/// The longest message a page may send its mate.
pub const MAX_PAGE_MESSAGE_BYTES: usize = 16 * 1024;

type State = serde_json::Map<String, serde_json::Value>;

impl Core {
    /// Lets the artifact's page do `grant`. Only a page talks back.
    pub fn grant_artifact(&self, id: &str, grant: ArtifactGrant) -> Result<ArtifactView> {
        {
            let inner = self.lock();
            let kind: String = inner
                .db
                .query_row("SELECT kind FROM artifacts WHERE id = ?1", [id], |r| {
                    r.get(0)
                })
                .optional()?
                .ok_or_else(|| CoreError::NotFound("no such artifact".into()))?;
            if ArtifactKind::parse(&kind) != ArtifactKind::Page {
                return Err(CoreError::BadRequest("only a page can talk back".into()));
            }
            inner.db.execute(
                "INSERT OR IGNORE INTO artifact_grants (artifact_id, grant, created_at)
                 VALUES (?1, ?2, ?3)",
                params![id, grant.as_str(), now_ms()],
            )?;
            Self::audit(
                &inner,
                "artifact_grant",
                None,
                &format!("{id} {}", grant.as_str()),
            );
            self.emit_artifact(&inner, id)?;
        }
        self.artifact(id)
    }

    /// Takes `grant` back. Taking "state" back forgets what the page kept.
    pub fn revoke_artifact(&self, id: &str, grant: ArtifactGrant) -> Result<ArtifactView> {
        {
            let inner = self.lock();
            known(&inner.db, id)?;
            let tx = inner.db.unchecked_transaction()?;
            tx.execute(
                "DELETE FROM artifact_grants WHERE artifact_id = ?1 AND grant = ?2",
                params![id, grant.as_str()],
            )?;
            if grant == ArtifactGrant::State {
                tx.execute("DELETE FROM artifact_state WHERE artifact_id = ?1", [id])?;
            }
            tx.commit()?;
            Self::audit(
                &inner,
                "artifact_revoke",
                None,
                &format!("{id} {}", grant.as_str()),
            );
            self.emit_artifact(&inner, id)?;
        }
        self.artifact(id)
    }

    /// What the artifact's page keeps, for a page with the "state" grant.
    pub fn artifact_state(&self, id: &str) -> Result<State> {
        let inner = self.lock();
        require(&inner.db, id, ArtifactGrant::State)?;
        load(&inner.db, id)
    }

    /// Sets one key of what the page keeps (`null` removes it) and returns
    /// all of it. Past [`MAX_ARTIFACT_STATE_BYTES`] nothing changes.
    pub fn set_artifact_state(
        &self,
        id: &str,
        key: &str,
        value: serde_json::Value,
    ) -> Result<State> {
        if key.is_empty() {
            return Err(CoreError::BadRequest("the key is empty".into()));
        }
        let inner = self.lock();
        require(&inner.db, id, ArtifactGrant::State)?;
        let mut state = load(&inner.db, id)?;
        if value.is_null() {
            state.remove(key);
        } else {
            state.insert(key.to_owned(), value);
        }
        let json = serde_json::Value::Object(state.clone()).to_string();
        if json.len() > MAX_ARTIFACT_STATE_BYTES {
            return Err(CoreError::BadRequest(format!(
                "a page keeps at most {} KB",
                MAX_ARTIFACT_STATE_BYTES / 1024
            )));
        }
        inner.db.execute(
            "INSERT INTO artifact_state (artifact_id, state, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT (artifact_id) DO UPDATE SET state = ?2, updated_at = ?3",
            params![id, json, now_ms()],
        )?;
        Ok(state)
    }

    /// The page's text message to the mate that made it, for a page with
    /// the "message" grant. Stored like the owner's message to the mate,
    /// shown as from the page, and in the session that made the artifact's
    /// latest version (`artifact_session`): when that isn't the mate's
    /// current one, the mate goes back to it once idle (`switch_due`).
    pub fn page_message(&self, id: &str, text: &str) -> Result<MessageView> {
        let text = text.trim();
        if text.is_empty() {
            return Err(CoreError::BadRequest("the message is empty".into()));
        }
        if text.len() > MAX_PAGE_MESSAGE_BYTES {
            return Err(CoreError::BadRequest(format!(
                "a page's message is at most {} KB",
                MAX_PAGE_MESSAGE_BYTES / 1024
            )));
        }
        let mut inner = self.lock();
        require(&inner.db, id, ArtifactGrant::Message)?;
        let (mate_id, title, kind, source, version): (String, String, String, String, u32) =
            inner.db.query_row(
                "SELECT mate_id, title, kind, source_path, latest FROM artifacts WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )?;
        if open_live(&inner, &mate_id).is_err() {
            return Err(CoreError::Conflict(
                "the mate that made this page is archived".into(),
            ));
        }
        let session = artifacts::session_of(&inner.db, id)?;
        let current: Option<String> = inner.db.query_row(
            "SELECT session_id FROM mates WHERE id = ?1",
            [&mate_id],
            |r| r.get(0),
        )?;
        let here = session.is_none() || session == current;
        let name = Path::new(&source)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let from = format!("page {name} v{version}");
        let mut msg = insert_message(
            &mut inner,
            &mate_id,
            Role::User,
            EventKind::Handoff,
            text,
            None,
            None,
            None,
        )?;
        inner.db.execute(
            "UPDATE messages SET from_label = ?2, session_id = COALESCE(?3, session_id),
                                 artifact_id = ?4, artifact_version = ?5
             WHERE id = ?1",
            params![msg.id, from, session, id, version],
        )?;
        msg.from = Some(from);
        msg.session = session.or(msg.session);
        msg.artifact = Some(ArtifactRef {
            id: id.to_owned(),
            title,
            kind: ArtifactKind::parse(&kind),
            version,
        });
        let now = now_ms();
        if let Some(l) = inner.live.get_mut(&mate_id) {
            l.last_user_msg_at = Some(now);
            l.last_activity_at = now;
            l.nudged_at = None;
        }
        self.emit(StreamEvent::Message {
            message: msg.clone(),
        });
        if here {
            self.unsettle(&inner, &mate_id)?;
        }
        self.wake(&mut inner, &mate_id);
        self.flush(&mut inner, &mate_id)?;
        self.refresh(&mut inner, &mate_id, false);
        Self::audit(
            &inner,
            "page_message",
            Some(&mate_id),
            &format!("{id} ({} chars)", text.len()),
        );
        drop(inner);
        if !here {
            self.switch_due(Some(&mate_id));
        }
        Ok(msg)
    }
}

/// The grants an artifact holds, in order.
pub(super) fn of(db: &Connection, id: &str) -> rusqlite::Result<Vec<ArtifactGrant>> {
    let mut out: Vec<ArtifactGrant> = db
        .prepare("SELECT grant FROM artifact_grants WHERE artifact_id = ?1")?
        .query_map([id], |r| r.get::<_, String>(0))?
        .filter_map(|g| g.map(|g| ArtifactGrant::parse(&g)).transpose())
        .collect::<rusqlite::Result<_>>()?;
    out.sort();
    Ok(out)
}

fn known(db: &Connection, id: &str) -> Result<()> {
    db.query_row("SELECT 1 FROM artifacts WHERE id = ?1", [id], |_| Ok(()))
        .optional()?
        .ok_or_else(|| CoreError::NotFound("no such artifact".into()))
}

/// Fails unless the artifact exists and holds `grant`.
fn require(db: &Connection, id: &str, grant: ArtifactGrant) -> Result<()> {
    known(db, id)?;
    let held = db
        .query_row(
            "SELECT 1 FROM artifact_grants WHERE artifact_id = ?1 AND grant = ?2",
            params![id, grant.as_str()],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    if held {
        return Ok(());
    }
    Err(CoreError::Conflict(match grant {
        ArtifactGrant::Message => "this page isn't allowed to message the mate".into(),
        ArtifactGrant::State => "this page isn't allowed to remember state".into(),
    }))
}

fn load(db: &Connection, id: &str) -> Result<State> {
    let json: Option<String> = db
        .query_row(
            "SELECT state FROM artifact_state WHERE artifact_id = ?1",
            [id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(json
        .and_then(|j| serde_json::from_str(&j).ok())
        .unwrap_or_default())
}
