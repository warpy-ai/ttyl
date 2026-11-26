//! Listing a repository's pull requests, issues, comments, workflow runs
//! and releases, for routines that start on GitHub events
//! (core/gh_routines.rs). With the owner's sign-in when there is one,
//! without it (public repositories only) otherwise, and with the last
//! `ETag` so an unchanged list costs nothing.

use super::*;

/// What GitHub said about a list.
#[derive(Debug, Clone, PartialEq)]
pub enum ListCheck {
    Now {
        items: Vec<Value>,
        etag: Option<String>,
    },
    /// 304: same as last time.
    Unchanged,
    /// 404: gone, or private and out of reach.
    Missing,
    /// Couldn't ask (offline, rate limited); try again later.
    Unknown,
}

impl Github {
    /// `GET /repos/{repo}/{path}`, where `path` carries its own query.
    pub async fn repo_list(&self, repo: &str, path: &str, etag: Option<&str>) -> ListCheck {
        let token = match self.saved() {
            Some(_) => self.token().await.ok(),
            None => None,
        };
        let url = format!("{}/repos/{repo}/{path}", self.api());
        let ask = |auth: Option<&str>| {
            let mut req = self
                .http
                .get(&url)
                .header(reqwest::header::ACCEPT, "application/vnd.github+json")
                .header("X-GitHub-Api-Version", "2022-11-28");
            if let Some(t) = auth {
                req = req.bearer_auth(t);
            }
            if let Some(e) = etag {
                req = req.header(reqwest::header::IF_NONE_MATCH, e);
            }
            req.send()
        };
        let Ok(mut res) = ask(token.as_deref()).await else {
            return ListCheck::Unknown;
        };
        if token.is_some()
            && matches!(
                res.status(),
                reqwest::StatusCode::NOT_FOUND | reqwest::StatusCode::UNAUTHORIZED
            )
        {
            let Ok(r) = ask(None).await else {
                return ListCheck::Unknown;
            };
            res = r;
        }
        match res.status() {
            reqwest::StatusCode::NOT_MODIFIED => return ListCheck::Unchanged,
            reqwest::StatusCode::NOT_FOUND => return ListCheck::Missing,
            s if !s.is_success() => return ListCheck::Unknown,
            _ => {}
        }
        let etag = res
            .headers()
            .get(reqwest::header::ETAG)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let Ok(body) = res.json::<Value>().await else {
            return ListCheck::Unknown;
        };
        // Workflow runs come wrapped.
        let items = match body {
            Value::Array(a) => a,
            Value::Object(mut o) => match o.remove("workflow_runs") {
                Some(Value::Array(a)) => a,
                _ => return ListCheck::Unknown,
            },
            _ => return ListCheck::Unknown,
        };
        ListCheck::Now { items, etag }
    }
}
