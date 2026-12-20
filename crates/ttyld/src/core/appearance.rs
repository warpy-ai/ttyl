//! How the owner's ttyl looks (`GET`/`PUT /v1/appearance`). The Mac app
//! picks it in Settings → Appearance and keeps it here, so the phone can
//! follow it. ttyld only checks its shape; the built-in themes are
//! app/src/lib/themes.json, the imported ones ride in `themes`, and an app
//! that doesn't know a theme falls back to Default.

use std::collections::HashSet;

use rusqlite::params;
use ttyl_api::api::{Appearance, StreamEvent};

use super::{Core, CoreError, Result};

const META_KEY: &str = "appearance";
/// Imported themes kept at once.
const MAX_THEMES: usize = 64;
const MAX_NAME: usize = 40;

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
        theme_id(&a.theme)?;
        for pick in [&a.dark_theme, &a.light_theme] {
            if !pick.is_empty() {
                theme_id(pick)?;
            }
        }
        if let Some(accent) = &a.accent {
            a.accent = Some(colour(accent)?);
        }
        if a.themes.len() > MAX_THEMES {
            return Err(CoreError::BadRequest(format!(
                "ttyl keeps at most {MAX_THEMES} imported themes"
            )));
        }
        let mut ids = HashSet::new();
        for t in &mut a.themes {
            theme_id(&t.id)?;
            if !ids.insert(t.id.clone()) {
                return Err(CoreError::BadRequest(format!(
                    "`{}` is imported twice",
                    t.id
                )));
            }
            t.name = t.name.trim().to_owned();
            if t.name.is_empty() || t.name.chars().count() > MAX_NAME {
                return Err(CoreError::BadRequest(format!(
                    "`{}` needs a name of 1 to {MAX_NAME} characters",
                    t.id
                )));
            }
            if t.light.is_none() && t.dark.is_none() {
                return Err(CoreError::BadRequest(format!(
                    "`{}` has neither a light nor a dark palette",
                    t.id
                )));
            }
            for p in [&mut t.light, &mut t.dark].into_iter().flatten() {
                let slots = [
                    &mut p.cursor,
                    &mut p.cursor_text,
                    &mut p.caret,
                    &mut p.selection,
                    &mut p.selection_text,
                ];
                let ansi = p.ansi.iter_mut().flatten();
                for c in [&mut p.bg, &mut p.fg, &mut p.accent]
                    .into_iter()
                    .chain(slots.into_iter().flatten())
                    .chain(ansi)
                {
                    *c = colour(c)?;
                }
            }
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

fn theme_id(id: &str) -> Result<()> {
    let slug = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-';
    if id.is_empty() || id.len() > 32 || !id.chars().all(slug) {
        return Err(CoreError::BadRequest(format!("`{id}` isn't a theme name")));
    }
    Ok(())
}

/// `#rrggbb`, lowercased.
fn colour(c: &str) -> Result<String> {
    let hex = c.strip_prefix('#').unwrap_or("");
    if hex.len() != 6 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(CoreError::BadRequest(format!(
            "`{c}` isn't a #rrggbb colour"
        )));
    }
    Ok(c.to_ascii_lowercase())
}
