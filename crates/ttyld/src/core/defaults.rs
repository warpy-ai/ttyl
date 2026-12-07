//! What new mates and workspaces start with (`GET`/`PUT /v1/defaults`),
//! set in Settings → General: the agent and permission mode of a new mate,
//! and the folder GitHub repositories are cloned into; and in Settings →
//! Profiles, the profile a new mate starts in.

use rusqlite::{params, Connection};
use ttyl_api::api::Defaults;

use super::{Core, CoreError, Result};
use crate::agents;

const META_KEY: &str = "defaults";

/// The saved defaults. An agent this build no longer knows reads as
/// Claude Code.
pub(super) fn read(db: &Connection) -> Defaults {
    let mut d: Defaults = db
        .query_row("SELECT value FROM meta WHERE key = ?1", [META_KEY], |r| {
            r.get::<_, String>(0)
        })
        .ok()
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or_default();
    if agents::by_id(&d.agent).is_none() {
        d.agent = Defaults::default().agent;
    }
    d
}

impl Core {
    pub fn defaults(&self) -> Defaults {
        let mut d = read(&self.lock().db);
        if self.profile_dir(&d.profile).is_err() {
            d.profile = Defaults::default().profile;
        }
        d
    }

    pub fn set_defaults(&self, mut d: Defaults) -> Result<Defaults> {
        if agents::by_id(&d.agent).is_none() {
            return Err(CoreError::BadRequest(format!(
                "`{}` isn't an agent ttyl knows",
                d.agent
            )));
        }
        d.profile = d.profile.trim().to_owned();
        self.profile_dir(&d.profile)?;
        d.clone_folder = match d.clone_folder.as_deref().map(str::trim) {
            None | Some("") => None,
            Some(raw) => {
                let dir = crate::util::expand_home(raw);
                if !dir.is_absolute() {
                    return Err(CoreError::BadRequest(
                        "clone into a full path, like ~/code".into(),
                    ));
                }
                Some(dir.display().to_string())
            }
        };
        let json = serde_json::to_string(&d).map_err(anyhow::Error::from)?;
        self.lock().db.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            params![META_KEY, json],
        )?;
        Ok(d)
    }
}
