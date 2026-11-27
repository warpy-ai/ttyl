//! The language the owner's ttyl is in (docs/I18N.md). The app sets it with
//! `PUT /v1/locale`; ttyld writes notifications in it and hands it to each
//! new mate as `TTYL_LOCALE`, so mates default to it.

use rusqlite::params;
use ttyl_api::api::LocaleView;
use ttyl_api::i18n::{self, Locale};

use super::{Core, CoreError, Result};

const META_KEY: &str = "locale";

impl Core {
    /// Reads the stored language into the process-wide one (at startup).
    pub(super) fn load_locale(&self) {
        let inner = self.lock();
        let stored: Option<String> = inner
            .db
            .query_row("SELECT value FROM meta WHERE key = ?1", [META_KEY], |r| {
                r.get(0)
            })
            .ok();
        i18n::set_locale(
            stored
                .as_deref()
                .and_then(Locale::parse)
                .unwrap_or_default(),
        );
    }

    pub fn locale(&self) -> LocaleView {
        LocaleView {
            locale: i18n::locale().tag().to_owned(),
        }
    }

    pub fn set_locale(&self, tag: &str) -> Result<LocaleView> {
        let l = Locale::parse(tag)
            .ok_or_else(|| CoreError::BadRequest(format!("ttyl doesn't speak `{tag}` yet")))?;
        let inner = self.lock();
        inner.db.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![META_KEY, l.tag()],
        )?;
        drop(inner);
        i18n::set_locale(l);
        Ok(self.locale())
    }
}
