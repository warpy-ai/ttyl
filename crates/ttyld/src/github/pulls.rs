//! Pull requests and issues in the side panel (docs/SPEC.md, "Pull
//! request tab"):
//! reading one with its files, checks and conversation, and the owner's
//! comment, review and merge. Reads use the owner's sign-in when there is
//! one and fall back to asking without it, so public repositories work
//! signed out. Writes always need the sign-in: they act as the owner.

use serde_json::{json, Value};
use ttyl_api::api::{IssueDetail, PrState, PullCheckRun, PullDetail, PullEvent, PullFile};

use super::{bad, split_full_name, Github};
use crate::core::{CoreError, Result};

/// What the panel shows when GitHub limits requests: never GitHub's own
/// text, which names the owner's IP address.
pub(super) const RATE_LIMITED: &str =
    "GitHub is limiting requests right now. Sign in to GitHub in Settings, or try again in a few minutes.";

/// GitHub lists up to 3000 files; three pages is plenty for review here.
const FILE_PAGES: u32 = 3;

enum ReadToken {
    Saved(String),
    Gh(String),
}

impl ReadToken {
    fn as_auth(&self) -> Auth<'_> {
        match self {
            Self::Saved(t) => Auth::Saved(t),
            Self::Gh(t) => Auth::Gh(t),
        }
    }

    fn is_saved(&self) -> bool {
        matches!(self, Self::Saved(_))
    }
}

#[derive(Clone, Copy)]
enum Auth<'a> {
    None,
    Saved(&'a str),
    Gh(&'a str),
}

impl<'a> Auth<'a> {
    fn token(self) -> Option<&'a str> {
        match self {
            Self::None => None,
            Self::Saved(t) | Self::Gh(t) => Some(t),
        }
    }
}

impl Github {
    /// The owner's token when signed in and still good, else the one the
    /// `gh` CLI holds. Without either, reads go out unauthenticated, which
    /// GitHub rate limits per address.
    async fn maybe_token(&self) -> Option<ReadToken> {
        if self.saved().is_some() {
            if let Ok(t) = self.token().await {
                return Some(ReadToken::Saved(t));
            }
        }
        self.gh_cli_token().await.map(ReadToken::Gh)
    }

    /// One request to the REST API. `Ok(None)` is a 404 (or a 401 from a
    /// stale `gh` fallback token, so `read` retries unauthenticated).
    async fn call(
        &self,
        method: reqwest::Method,
        auth: Auth<'_>,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Option<Value>> {
        let url = format!("{}{path}", self.api());
        let accept = if method == reqwest::Method::GET {
            accept_for(path)
        } else {
            "application/vnd.github+json"
        };
        let mut req = self
            .http
            .request(method, &url)
            .header(reqwest::header::ACCEPT, accept)
            .header("X-GitHub-Api-Version", "2022-11-28");
        if let Some(t) = auth.token() {
            req = req.bearer_auth(t);
        }
        if let Some(b) = body {
            req = req.json(b);
        }
        let res = req
            .send()
            .await
            .map_err(|e| bad(format!("couldn't reach GitHub: {e}")))?;
        let status = res.status();
        if status == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if status == reqwest::StatusCode::UNAUTHORIZED {
            match auth {
                Auth::Saved(_) => return Err(self.expired()),
                Auth::Gh(_) => return Ok(None),
                Auth::None => {}
            }
        }
        let drained = res
            .headers()
            .get("x-ratelimit-remaining")
            .is_some_and(|v| v == "0");
        let value: Value = res.json().await.unwrap_or(Value::Null);
        let limited = status == reqwest::StatusCode::TOO_MANY_REQUESTS
            || (status == reqwest::StatusCode::FORBIDDEN
                && (drained
                    || value["message"]
                        .as_str()
                        .is_some_and(|m| m.to_lowercase().contains("rate limit"))));
        if limited {
            return Err(bad(RATE_LIMITED));
        }
        if !status.is_success() {
            let why = value["message"].as_str().unwrap_or("GitHub said no");
            return Err(
                if status == reqwest::StatusCode::METHOD_NOT_ALLOWED
                    || status == reqwest::StatusCode::CONFLICT
                {
                    CoreError::Conflict(why.to_owned())
                } else {
                    bad(format!("{why} (HTTP {})", status.as_u16()))
                },
            );
        }
        Ok(Some(value))
    }

    /// A read: with the available token, and again without it when the
    /// token can't see the repository (404) or a `gh` fallback token is
    /// stale (401) — it may be public.
    async fn read(&self, auth: Auth<'_>, path: &str) -> Result<Option<Value>> {
        let first = self.call(reqwest::Method::GET, auth, path, None).await;
        match first {
            Ok(None) if auth.token().is_some() => {
                self.call(reqwest::Method::GET, Auth::None, path, None)
                    .await
            }
            other => other,
        }
    }

    /// A list read; anything but a list (a 404, a permission the app
    /// lacks) reads as empty, so one missing part doesn't hide the rest.
    async fn read_list(&self, auth: Auth<'_>, path: &str, key: Option<&str>) -> Vec<Value> {
        match self.read(auth, path).await {
            Ok(Some(v)) => {
                let v = match key {
                    Some(k) => v[k].clone(),
                    None => v,
                };
                v.as_array().cloned().unwrap_or_default()
            }
            _ => Vec::new(),
        }
    }

    /// A pull request with its files, checks and conversation.
    pub async fn pull(&self, repo: &str, number: u64) -> Result<PullDetail> {
        if split_full_name(repo).is_none() {
            return Err(bad(format!("{repo} isn't owner/name")));
        }
        let token = self.maybe_token().await;
        let t = token.as_ref().map_or(Auth::None, ReadToken::as_auth);
        let can_act = token.as_ref().is_some_and(ReadToken::is_saved);
        let base = format!("/repos/{repo}");
        let Some(pr) = self.read(t, &format!("{base}/pulls/{number}")).await? else {
            return Err(CoreError::NotFound(format!(
                "{repo}#{number} isn't a pull request ttyl can see"
            )));
        };
        let sha = pr["head"]["sha"].as_str().unwrap_or_default().to_owned();
        let files = async {
            let mut out = Vec::new();
            for page in 1..=FILE_PAGES {
                let items = self
                    .read_list(
                        t,
                        &format!("{base}/pulls/{number}/files?per_page=100&page={page}"),
                        None,
                    )
                    .await;
                let more = items.len() == 100;
                out.extend(items);
                if !more {
                    break;
                }
            }
            out
        };
        let (comments_at, reviews_at, lines_at) = (
            format!("{base}/issues/{number}/comments?per_page=100"),
            format!("{base}/pulls/{number}/reviews?per_page=100"),
            format!("{base}/pulls/{number}/comments?per_page=100"),
        );
        let comments = self.read_list(t, &comments_at, None);
        let reviews = self.read_list(t, &reviews_at, None);
        let lines = self.read_list(t, &lines_at, None);
        let runs = async {
            if sha.is_empty() {
                return Vec::new();
            }
            self.read_list(
                t,
                &format!("{base}/commits/{sha}/check-runs?per_page=100"),
                Some("check_runs"),
            )
            .await
        };
        let statuses = async {
            if sha.is_empty() {
                return Vec::new();
            }
            self.read_list(t, &format!("{base}/commits/{sha}/status"), Some("statuses"))
                .await
        };
        let (files, comments, reviews, lines, runs, statuses) =
            tokio::join!(files, comments, reviews, lines, runs, statuses);
        Ok(pull_detail(
            repo,
            &pr,
            &Parts {
                files,
                comments,
                reviews,
                lines,
                runs,
                statuses,
            },
            can_act,
        ))
    }

    /// The owner's token, or why there isn't one.
    async fn must_token(&self) -> Result<String> {
        if self.saved().is_none() {
            return Err(CoreError::Conflict(
                "sign in to GitHub first (Manage, Workspaces)".into(),
            ));
        }
        self.token().await
    }

    /// Comments on the pull request as the owner.
    pub async fn pull_comment(&self, repo: &str, number: u64, body: &str) -> Result<PullDetail> {
        let body = body.trim();
        if body.is_empty() {
            return Err(bad("the comment is empty"));
        }
        let token = self.must_token().await?;
        let path = format!("/repos/{repo}/issues/{number}/comments");
        self.call(
            reqwest::Method::POST,
            Auth::Saved(&token),
            &path,
            Some(&json!({ "body": body })),
        )
        .await?
        .ok_or_else(|| CoreError::NotFound(format!("{repo}#{number} isn't there")))?;
        self.pull(repo, number).await
    }

    /// Approves, asks for changes or comments, as the owner.
    pub async fn pull_review(
        &self,
        repo: &str,
        number: u64,
        event: &str,
        body: &str,
    ) -> Result<PullDetail> {
        let event = match event {
            "approve" => "APPROVE",
            "request_changes" => "REQUEST_CHANGES",
            "comment" => "COMMENT",
            other => {
                return Err(bad(format!(
                    "{other} isn't a review: approve, request_changes or comment"
                )))
            }
        };
        let body = body.trim();
        if event != "APPROVE" && body.is_empty() {
            return Err(bad("say what to change"));
        }
        let token = self.must_token().await?;
        let path = format!("/repos/{repo}/pulls/{number}/reviews");
        self.call(
            reqwest::Method::POST,
            Auth::Saved(&token),
            &path,
            Some(&json!({ "event": event, "body": body })),
        )
        .await?
        .ok_or_else(|| CoreError::NotFound(format!("{repo}#{number} isn't there")))?;
        self.pull(repo, number).await
    }

    /// Merges as the owner. `method`: merge (default, a merge commit), squash or rebase.
    pub async fn pull_merge(
        &self,
        repo: &str,
        number: u64,
        method: Option<&str>,
    ) -> Result<PullDetail> {
        let method = method.unwrap_or("merge");
        if !["squash", "merge", "rebase"].contains(&method) {
            return Err(bad(format!(
                "{method} isn't a merge method: squash, merge or rebase"
            )));
        }
        let token = self.must_token().await?;
        let path = format!("/repos/{repo}/pulls/{number}/merge");
        self.call(
            reqwest::Method::PUT,
            Auth::Saved(&token),
            &path,
            Some(&json!({ "merge_method": method })),
        )
        .await?
        .ok_or_else(|| CoreError::NotFound(format!("{repo}#{number} isn't there")))?;
        self.pull(repo, number).await
    }
}

impl Github {
    /// An issue with its comments. A pull request number answers too
    /// (GitHub numbers both alike); the app asks for the pull request first.
    pub async fn issue(&self, repo: &str, number: u64) -> Result<IssueDetail> {
        if split_full_name(repo).is_none() {
            return Err(bad(format!("{repo} isn't owner/name")));
        }
        let token = self.maybe_token().await;
        let t = token.as_ref().map_or(Auth::None, ReadToken::as_auth);
        let can_act = token.as_ref().is_some_and(ReadToken::is_saved);
        let Some(issue) = self
            .read(t, &format!("/repos/{repo}/issues/{number}"))
            .await?
        else {
            return Err(CoreError::NotFound(format!(
                "{repo}#{number} isn't an issue ttyl can see"
            )));
        };
        let comments = self
            .read_list(
                t,
                &format!("/repos/{repo}/issues/{number}/comments?per_page=100"),
                None,
            )
            .await;
        Ok(issue_detail(repo, &issue, &comments, can_act))
    }

    /// Comments on the issue as the owner.
    pub async fn issue_comment(&self, repo: &str, number: u64, body: &str) -> Result<IssueDetail> {
        let body = body.trim();
        if body.is_empty() {
            return Err(bad("the comment is empty"));
        }
        let token = self.must_token().await?;
        let path = format!("/repos/{repo}/issues/{number}/comments");
        self.call(
            reqwest::Method::POST,
            Auth::Saved(&token),
            &path,
            Some(&json!({ "body": body })),
        )
        .await?
        .ok_or_else(|| CoreError::NotFound(format!("{repo}#{number} isn't there")))?;
        self.issue(repo, number).await
    }

    /// Closes (as completed or not planned) or reopens the issue.
    pub async fn issue_state(
        &self,
        repo: &str,
        number: u64,
        state: &str,
        reason: Option<&str>,
    ) -> Result<IssueDetail> {
        let body = match (state, reason) {
            ("open", _) => json!({ "state": "open" }),
            ("closed", None | Some("completed")) => {
                json!({ "state": "closed", "state_reason": "completed" })
            }
            ("closed", Some("not_planned")) => {
                json!({ "state": "closed", "state_reason": "not_planned" })
            }
            ("closed", Some(other)) => {
                return Err(bad(format!(
                    "{other} isn't a reason: completed or not_planned"
                )))
            }
            (other, _) => return Err(bad(format!("{other} isn't a state: open or closed"))),
        };
        let token = self.must_token().await?;
        let path = format!("/repos/{repo}/issues/{number}");
        self.call(
            reqwest::Method::PATCH,
            Auth::Saved(&token),
            &path,
            Some(&body),
        )
        .await?
        .ok_or_else(|| CoreError::NotFound(format!("{repo}#{number} isn't there")))?;
        self.issue(repo, number).await
    }
}

/// GitHub's issue JSON, as the panel shows it.
pub(super) fn issue_detail(
    repo: &str,
    issue: &Value,
    comments: &[Value],
    can_act: bool,
) -> IssueDetail {
    let names = |v: &Value, key: &str| -> Vec<String> {
        v.as_array()
            .map(|a| a.iter().filter_map(|x| s(&x[key])).collect())
            .unwrap_or_default()
    };
    IssueDetail {
        repo: repo.to_owned(),
        number: n(&issue["number"]),
        url: s(&issue["html_url"]).unwrap_or_default(),
        title: s(&issue["title"]).unwrap_or_default(),
        body: s(&issue["body"]).unwrap_or_default(),
        body_html: s(&issue["body_html"]),
        state: s(&issue["state"]).unwrap_or_else(|| "open".into()),
        state_reason: s(&issue["state_reason"]),
        author: s(&issue["user"]["login"]),
        labels: names(&issue["labels"], "name"),
        assignees: names(&issue["assignees"], "login"),
        created_at: s(&issue["created_at"]),
        updated_at: s(&issue["updated_at"]),
        comments: comments
            .iter()
            .map(|c| PullEvent {
                kind: "comment".into(),
                author: s(&c["user"]["login"]),
                body: s(&c["body"]).unwrap_or_default(),
                body_html: s(&c["body_html"]),
                created_at: s(&c["created_at"]),
                url: s(&c["html_url"]),
                ..Default::default()
            })
            .collect(),
        can_act,
    }
}

/// The lists read beside the pull request itself.
#[derive(Default)]
pub(super) struct Parts {
    pub files: Vec<Value>,
    pub comments: Vec<Value>,
    pub reviews: Vec<Value>,
    pub lines: Vec<Value>,
    pub runs: Vec<Value>,
    pub statuses: Vec<Value>,
}

/// The media type for a read. Bodies come back with GitHub's own HTML
/// beside the markdown (`body_html`), so the panel matches github.com:
/// `full` for pull requests, issues and their comments, and the
/// commit-comment flavour for reviews and line comments, which is what
/// GitHub documents for those two.
fn accept_for(path: &str) -> &'static str {
    let path = path.split('?').next().unwrap_or(path);
    let parts: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    // repos/{owner}/{repo}/{kind}/{n}[/{more}]
    match parts.as_slice() {
        ["repos", _, _, "pulls" | "issues", n] if n.parse::<u64>().is_ok() => {
            "application/vnd.github.full+json"
        }
        ["repos", _, _, "issues", _, "comments"] => "application/vnd.github.full+json",
        ["repos", _, _, "pulls", _, "reviews" | "comments"] => {
            "application/vnd.github-commitcomment.full+json"
        }
        _ => "application/vnd.github+json",
    }
}

fn s(v: &Value) -> Option<String> {
    v.as_str().map(str::to_owned)
}

fn n(v: &Value) -> u64 {
    v.as_u64().unwrap_or(0)
}

/// GitHub's JSON, as the panel shows it.
pub(super) fn pull_detail(repo: &str, pr: &Value, parts: &Parts, can_act: bool) -> PullDetail {
    let state = if pr["merged"].as_bool() == Some(true) || !pr["merged_at"].is_null() {
        PrState::Merged
    } else if pr["state"].as_str() == Some("closed") {
        PrState::Closed
    } else if pr["draft"].as_bool() == Some(true) {
        PrState::Draft
    } else {
        PrState::Open
    };
    let mut checks: Vec<PullCheckRun> = parts
        .runs
        .iter()
        .map(|r| PullCheckRun {
            name: s(&r["name"]).unwrap_or_default(),
            status: s(&r["status"]).unwrap_or_else(|| "completed".into()),
            conclusion: s(&r["conclusion"]),
            url: s(&r["html_url"]).or_else(|| s(&r["details_url"])),
        })
        .collect();
    // Commit statuses (older CI, Vercel): pending, success, failure, error.
    checks.extend(parts.statuses.iter().map(|st| {
        let state = st["state"].as_str().unwrap_or("pending");
        PullCheckRun {
            name: s(&st["context"]).unwrap_or_default(),
            status: if state == "pending" {
                "in_progress"
            } else {
                "completed"
            }
            .into(),
            conclusion: match state {
                "pending" => None,
                "error" => Some("failure".into()),
                other => Some(other.to_owned()),
            },
            url: s(&st["target_url"]),
        }
    }));
    // Failures first, then what's running, then the rest by name.
    let rank = |c: &PullCheckRun| match (c.status.as_str(), c.conclusion.as_deref()) {
        (_, Some("failure" | "timed_out" | "action_required" | "cancelled")) => 0,
        ("queued" | "in_progress", _) => 1,
        _ => 2,
    };
    checks.sort_by(|a, b| rank(a).cmp(&rank(b)).then_with(|| a.name.cmp(&b.name)));

    let files = parts
        .files
        .iter()
        .map(|f| PullFile {
            path: s(&f["filename"]).unwrap_or_default(),
            previous_path: s(&f["previous_filename"]),
            status: s(&f["status"]).unwrap_or_else(|| "modified".into()),
            additions: n(&f["additions"]),
            deletions: n(&f["deletions"]),
            patch: s(&f["patch"]),
        })
        .collect();

    let login = |v: &Value| s(&v["user"]["login"]);
    let mut timeline: Vec<PullEvent> = parts
        .comments
        .iter()
        .map(|c| PullEvent {
            kind: "comment".into(),
            author: login(c),
            body: s(&c["body"]).unwrap_or_default(),
            body_html: s(&c["body_html"]),
            created_at: s(&c["created_at"]),
            url: s(&c["html_url"]),
            ..Default::default()
        })
        .collect();
    for r in &parts.reviews {
        let state = r["state"]
            .as_str()
            .unwrap_or("COMMENTED")
            .to_ascii_lowercase();
        let body = s(&r["body"]).unwrap_or_default();
        // A bare "commented" review only holds line comments, listed below.
        if state == "pending" || (state == "commented" && body.trim().is_empty()) {
            continue;
        }
        timeline.push(PullEvent {
            kind: "review".into(),
            author: login(r),
            body,
            body_html: s(&r["body_html"]),
            state: Some(state),
            created_at: s(&r["submitted_at"]),
            url: s(&r["html_url"]),
            ..Default::default()
        });
    }
    timeline.extend(parts.lines.iter().map(|c| PullEvent {
        kind: "line".into(),
        author: login(c),
        body: s(&c["body"]).unwrap_or_default(),
        body_html: s(&c["body_html"]),
        path: s(&c["path"]),
        line: c["line"].as_u64().or_else(|| c["original_line"].as_u64()),
        created_at: s(&c["created_at"]),
        url: s(&c["html_url"]),
        ..Default::default()
    }));
    // ISO 8601 in UTC sorts as text.
    timeline.sort_by(|a, b| a.created_at.cmp(&b.created_at));

    PullDetail {
        repo: repo.to_owned(),
        number: n(&pr["number"]),
        url: s(&pr["html_url"]).unwrap_or_default(),
        title: s(&pr["title"]).unwrap_or_default(),
        body: s(&pr["body"]).unwrap_or_default(),
        body_html: s(&pr["body_html"]),
        state,
        author: login(pr),
        head: s(&pr["head"]["ref"]).unwrap_or_default(),
        base: s(&pr["base"]["ref"]).unwrap_or_default(),
        head_sha: s(&pr["head"]["sha"]).unwrap_or_default(),
        merge_sha: s(&pr["merge_commit_sha"]).filter(|_| state == PrState::Merged),
        created_at: s(&pr["created_at"]),
        updated_at: s(&pr["updated_at"]),
        additions: n(&pr["additions"]),
        deletions: n(&pr["deletions"]),
        changed_files: n(&pr["changed_files"]),
        commits: n(&pr["commits"]),
        mergeable: pr["mergeable"].as_bool(),
        mergeable_state: s(&pr["mergeable_state"]),
        checks,
        files,
        timeline,
        can_act,
    }
}
