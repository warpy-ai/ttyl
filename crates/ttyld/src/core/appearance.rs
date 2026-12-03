//! How the owner's ttyl looks (`GET`/`PUT /v1/appearance`). The Mac app
//! picks it in Settings → Appearance and keeps it here, so the phone can
//! follow it. ttyld only checks its shape; the themes themselves are
//! app/src/lib/themes.json, and an app that doesn't know a theme falls
//! back to Default.

use rusqlite::params;
use ttyl_api::api::{Appearance, StreamEvent};

use super::{Core, CoreError, Result};

const META_KEY: &str = "appearance";

impl Core {
    /// The saved appearance, or the default when none is saved.
    pub fn appearance(&self) -> Appearance {
        let inner = self.lock();
        inner
            .db
            .query_row("SELECT value FROM meta WHERE key = ?1", [META_KEY], |r| {
                r.get::<_, String>(0)
            })
            .ok()
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default()
    }

    pub fn set_appearance(&self, mut a: Appearance) -> Result<Appearance> {
        let slug = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-';
        if a.theme.is_empty() || a.theme.len() > 32 || !a.theme.chars().all(slug) {
            return Err(CoreError::BadRequest(format!(
                "`{}` isn't a theme name",
                a.theme
            )));
        }
        if let Some(accent) = &a.accent {
            let hex = accent.strip_prefix('#').unwrap_or("");
            if hex.len() != 6 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
                return Err(CoreError::BadRequest(format!(
                    "`{accent}` isn't a #rrggbb colour"
                )));
            }
            a.accent = Some(accent.to_ascii_lowercase());
        }
        let json = serde_json::to_string(&a).map_err(anyhow::Error::from)?;
        self.lock().db.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            params![META_KEY, json],
        )?;
        self.emit(StreamEvent::Appearance {
            appearance: a.clone(),
        });
        Ok(a)
    }
}
