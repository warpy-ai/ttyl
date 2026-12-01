//! The client for ttyl's share service (docs/ARTIFACTS-PHASE-3.md, C0).
//! Its base URL is `TTYL_SHARE_URL`; with none set, sharing is off.
//!
//! The API, as ttyld calls it:
//! - `PUT /v1/shares` makes a link, `PUT /v1/shares/{slug}` moves one of
//!   the caller's links to new bytes. The body is the bytes, with their
//!   `Content-Type`; `kind`, `title`, `name` and `theme` ride in the query.
//!   `Authorization: Bearer <GitHub token>`. Answers `{slug, url}`.
//! - `DELETE /v1/shares/{slug}` deletes one of the caller's links.
//! - 401 means the GitHub token didn't check out, 413 that the bytes are
//!   past the size limit, 429 that the caller has too many live links.

use crate::core::{CoreError, Result};
use reqwest::{StatusCode, Url};
use serde::Deserialize;
use std::time::Duration;
use ttyl_api::api::{ArtifactKind, Theme};

pub struct ShareService {
    base: Url,
    http: reqwest::Client,
}

/// One version, as the share service stores it.
pub struct Upload<'a> {
    pub bytes: Vec<u8>,
    pub content_type: &'a str,
    pub kind: ArtifactKind,
    pub title: &'a str,
    /// The file name it was published from, e.g. `meal-plan.md`.
    pub name: &'a str,
    pub theme: Theme,
}

/// A link the share service made.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Link {
    pub slug: String,
    pub url: String,
}

/// Slugs go back into request paths, so only URL-safe ones are taken.
fn valid_slug(slug: &str) -> bool {
    (1..=64).contains(&slug.len())
        && slug
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn unreachable(e: reqwest::Error) -> CoreError {
    CoreError::Unavailable(format!("couldn't reach the share service: {e}"))
}

impl ShareService {
    /// `base` must be HTTPS, since requests carry the owner's GitHub
    /// token; plain HTTP is taken only for a loopback host.
    pub fn new(base: &str) -> anyhow::Result<Self> {
        let mut base = Url::parse(base.trim())?;
        let loopback = matches!(base.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
        match base.scheme() {
            "https" => {}
            "http" if loopback => {}
            _ => anyhow::bail!("the share service must be https: {base}"),
        }
        if !base.path().ends_with('/') {
            let path = format!("{}/", base.path());
            base.set_path(&path);
        }
        let mut http = reqwest::Client::builder()
            .user_agent("ttyl")
            .timeout(Duration::from_secs(60));
        if loopback {
            http = http.no_proxy();
        }
        Ok(Self {
            base,
            http: http.build()?,
        })
    }

    /// The service `TTYL_SHARE_URL` names, if any.
    pub fn from_env() -> Option<anyhow::Result<Self>> {
        let url = std::env::var("TTYL_SHARE_URL").ok()?;
        (!url.trim().is_empty()).then(|| Self::new(&url))
    }

    fn url(&self, path: &str) -> Url {
        self.base.join(path).expect("a relative path")
    }

    /// Makes a link to `upload`, or moves the link `slug` to it.
    pub async fn put(&self, token: &str, slug: Option<&str>, upload: Upload<'_>) -> Result<Link> {
        let path = match slug {
            Some(s) if valid_slug(s) => format!("v1/shares/{s}"),
            Some(_) => return Err(CoreError::NotFound("no such link".into())),
            None => "v1/shares".into(),
        };
        let theme = match upload.theme {
            Theme::Light => "light",
            Theme::Dark => "dark",
        };
        let res = self
            .http
            .put(self.url(&path))
            .bearer_auth(token)
            .header(reqwest::header::CONTENT_TYPE, upload.content_type)
            .query(&[
                ("kind", upload.kind.as_str()),
                ("title", upload.title),
                ("name", upload.name),
                ("theme", theme),
            ])
            .body(upload.bytes)
            .send()
            .await
            .map_err(unreachable)?;
        let res = check(res, slug.is_some()).await?;
        let link: Link = res.json().await.map_err(|e| {
            CoreError::Unavailable(format!("the share service sent a bad answer: {e}"))
        })?;
        let url_ok = Url::parse(&link.url).is_ok_and(|u| matches!(u.scheme(), "https" | "http"));
        if !valid_slug(&link.slug) || !url_ok {
            return Err(CoreError::Unavailable(
                "the share service sent a bad link".into(),
            ));
        }
        Ok(link)
    }

    /// Deletes the link `slug`. One that's already gone counts as deleted.
    pub async fn delete(&self, token: &str, slug: &str) -> Result<()> {
        if !valid_slug(slug) {
            return Ok(());
        }
        let res = self
            .http
            .delete(self.url(&format!("v1/shares/{slug}")))
            .bearer_auth(token)
            .send()
            .await
            .map_err(unreachable)?;
        if res.status() == StatusCode::NOT_FOUND {
            return Ok(());
        }
        check(res, true).await.map(drop)
    }
}

/// The service's answer, or what its status means for the owner.
async fn check(res: reqwest::Response, has_slug: bool) -> Result<reqwest::Response> {
    let status = res.status();
    if status.is_success() {
        return Ok(res);
    }
    let said = res.text().await.unwrap_or_default();
    let said = said.trim().chars().take(200).collect::<String>();
    Err(match status {
        StatusCode::UNAUTHORIZED => CoreError::SignInNeeded(
            "the share service didn't accept your GitHub sign-in; sign in again".into(),
        ),
        StatusCode::NOT_FOUND if has_slug => CoreError::NotFound("that link is gone".into()),
        StatusCode::PAYLOAD_TOO_LARGE => {
            CoreError::BadRequest("that version is too big to share".into())
        }
        StatusCode::TOO_MANY_REQUESTS => {
            CoreError::Conflict("you have as many live links as allowed; unshare one first".into())
        }
        _ => CoreError::Unavailable(format!(
            "the share service answered {}: {said}",
            status.as_u16()
        )),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_https_or_loopback_carries_the_token() {
        assert!(ShareService::new("https://share.example").is_ok());
        assert!(ShareService::new("http://127.0.0.1:8787").is_ok());
        assert!(ShareService::new("http://localhost:8787/").is_ok());
        assert!(ShareService::new("http://share.example").is_err());
        assert!(ShareService::new("ftp://share.example").is_err());
    }

    #[test]
    fn paths_keep_the_base_prefix() {
        let s = ShareService::new("https://share.example/api").unwrap();
        assert_eq!(
            s.url("v1/shares/abc").as_str(),
            "https://share.example/api/v1/shares/abc"
        );
    }

    #[test]
    fn slugs_are_url_safe() {
        assert!(valid_slug("Zx-9_aa"));
        assert!(!valid_slug(""));
        assert!(!valid_slug("../x"));
        assert!(!valid_slug("a/b"));
        assert!(!valid_slug(&"a".repeat(65)));
    }
}
