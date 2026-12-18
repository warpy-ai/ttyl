//! The owner's GitHub sign-in for picking a workspace's repositories
//! (docs/SPEC.md, "GitHub").
//!
//! ttyl is a GitHub App. The owner signs in with the device flow (a code
//! typed at github.com/login/device, no client secret and no callback), and
//! chooses on GitHub which repositories the app may see. ttyld keeps the
//! user token in the Keychain, lists those repositories for the workspace
//! form, and clones the ones picked so mates can make worktrees of them.
//!
//! This is separate from the GitHub integration (an MCP server for mates,
//! per profile): this sign-in is the owner's. It reads, and it comments,
//! reviews and merges only when the owner does so in a pull request tab
//! (github/pulls.rs).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::broadcast;
use ttyl_api::api::{ClonedRepo, GithubDevice, GithubRepo, GithubView, PrState, StreamEvent};

use crate::core::{CoreError, Result};
use crate::secrets::SecretStore;

/// The ttyl GitHub App. Its client id is public (the device flow has no
/// secret); `TTYL_GITHUB_CLIENT_ID` and `TTYL_GITHUB_APP`, at build or run
/// time, override them.
pub const CLIENT_ID: &str = match option_env!("TTYL_GITHUB_CLIENT_ID") {
    Some(id) => id,
    None => "Iv23lip1VKFPdCK9lWa9",
};
/// The app's URL name (github.com/apps/<slug>). Once the owner has
/// installed it, the slug GitHub reports for the installation wins.
pub const APP_SLUG: &str = match option_env!("TTYL_GITHUB_APP") {
    Some(slug) => slug,
    None => "ttyl-codes",
};

/// The Keychain account the sign-in is kept under.
const ACCOUNT: &str = "github:owner";
/// The most repositories listed, across every installation.
const MAX_REPOS: usize = 1000;

#[derive(Debug, Clone)]
pub struct GithubConfig {
    /// `None`: sign-in isn't available in this build.
    pub client_id: Option<String>,
    /// The app's URL name, for the "choose repositories" link.
    pub app_slug: Option<String>,
    /// `https://github.com`.
    pub web: String,
    /// `https://api.github.com`.
    pub api: String,
    /// Clones come from `<clone_base>/<owner>/<name>.git`.
    pub clone_base: String,
    /// `~/ttyl/repos`: where clones go when no folder is given and the
    /// owner picked none in Settings → General.
    pub clone_root: PathBuf,
    /// `~/ttyl/checkouts`: where a peer clones a hub's workspace
    /// repositories it has no checkout of (docs/HOSTS.md).
    pub checkouts_root: PathBuf,
}

impl GithubConfig {
    pub fn standard(home: &Path) -> Self {
        let env = |k: &str| std::env::var(k).ok().filter(|v| !v.trim().is_empty());
        Self {
            client_id: env("TTYL_GITHUB_CLIENT_ID").or(Some(CLIENT_ID.to_owned())),
            app_slug: env("TTYL_GITHUB_APP").or(Some(APP_SLUG.to_owned())),
            web: "https://github.com".into(),
            api: "https://api.github.com".into(),
            clone_base: "https://github.com".into(),
            clone_root: home.join("ttyl/repos"),
            checkouts_root: home.join("ttyl/checkouts"),
        }
    }
}

/// What the Keychain holds.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Saved {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    /// Unix ms; `None` for tokens that don't expire.
    #[serde(default)]
    expires_at: Option<i64>,
    login: String,
    #[serde(default)]
    avatar_url: Option<String>,
}

struct Pending {
    device: GithubDevice,
    /// Bumped by each new sign-in, so an old poll stops.
    round: u64,
}

/// What GitHub said about a pull request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PullCheck {
    Now {
        state: PrState,
        title: Option<String>,
        etag: Option<String>,
        /// The commit a merged pull request landed as.
        merge_sha: Option<String>,
    },
    /// 304: same as last time.
    Unchanged,
    /// 404: gone, or private and out of reach.
    Missing,
    /// Couldn't ask (offline, rate limited); try again later.
    Unknown,
}

pub struct Github {
    cfg: GithubConfig,
    store: Arc<dyn SecretStore>,
    http: crate::http::Http,
    events: broadcast::Sender<StreamEvent>,
    pending: Mutex<Option<Pending>>,
    /// The app's slug as GitHub reports it on an installation.
    learned_slug: Mutex<Option<String>>,
    round: Mutex<u64>,
    error: Mutex<Option<String>>,
    refresh: tokio::sync::Mutex<()>,
    /// One clone of a folder at a time.
    cloning: tokio::sync::Mutex<()>,
    /// The `gh` binary, whose `auth token` stands in for the sign-in on reads.
    gh_cli: Mutex<Option<PathBuf>>,
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn bad(msg: impl Into<String>) -> CoreError {
    CoreError::BadRequest(msg.into())
}

/// `owner/name`, both GitHub-safe.
fn split_full_name(full: &str) -> Option<(&str, &str)> {
    let (owner, name) = full.split_once('/')?;
    let ok = |s: &str| {
        !s.is_empty()
            && s != "."
            && s != ".."
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
    };
    (ok(owner) && ok(name)).then_some((owner, name))
}

impl Github {
    pub fn new(
        cfg: GithubConfig,
        store: Arc<dyn SecretStore>,
        events: broadcast::Sender<StreamEvent>,
    ) -> Arc<Self> {
        Arc::new(Self {
            cfg,
            store,
            http: crate::http::Http::shared(),
            events,
            pending: Mutex::new(None),
            learned_slug: Mutex::new(None),
            round: Mutex::new(0),
            error: Mutex::new(None),
            refresh: tokio::sync::Mutex::new(()),
            cloning: tokio::sync::Mutex::new(()),
            gh_cli: Mutex::new(None),
        })
    }

    /// Lets reads fall back to `gh auth token` when the owner isn't signed in.
    pub fn set_gh_cli(&self, gh: Option<PathBuf>) {
        *self.gh_cli.lock().unwrap() = gh;
    }

    /// The token `gh auth token` prints, if `gh` is installed and signed in.
    async fn gh_cli_token(&self) -> Option<String> {
        let gh = self.gh_cli.lock().unwrap().clone()?;
        let out = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            tokio::process::Command::new(gh)
                .args(["auth", "token", "--hostname", "github.com"])
                .kill_on_drop(true)
                .output(),
        )
        .await
        .ok()?
        .ok()?;
        let token = String::from_utf8_lossy(&out.stdout).trim().to_owned();
        (out.status.success() && !token.is_empty()).then_some(token)
    }

    fn saved(&self) -> Option<Saved> {
        let raw = self.store.get(ACCOUNT).ok()??;
        serde_json::from_str(&raw).ok()
    }

    fn install_url(&self) -> Option<String> {
        let learned = self.learned_slug.lock().unwrap().clone();
        let slug = learned.or_else(|| self.cfg.app_slug.clone())?;
        Some(format!(
            "{}/apps/{slug}/installations/new",
            self.cfg.web.trim_end_matches('/')
        ))
    }

    /// Whether the owner is signed in (the token may still turn out stale).
    pub fn signed_in(&self) -> bool {
        self.saved().is_some()
    }

    /// Where the owner installs the app on an account or organization.
    pub fn install_link(&self) -> Option<String> {
        self.install_url()
    }

    /// A working token for the owner's sign-in: what the GitHub
    /// integration hands mates' sessions (integrations.rs).
    pub async fn access_token(&self) -> Result<String> {
        self.token().await
    }

    /// Stops a device sign-in in progress and leaves a finished one alone.
    pub fn cancel_login(&self) {
        let had = self.pending.lock().unwrap().take().is_some();
        if had {
            self.emit();
        }
    }

    pub fn view(&self) -> GithubView {
        let saved = self.saved();
        GithubView {
            available: self.cfg.client_id.is_some(),
            signed_in: saved.is_some(),
            login: saved.as_ref().map(|s| s.login.clone()),
            avatar_url: saved.and_then(|s| s.avatar_url),
            install_url: self.install_url(),
            pending: self
                .pending
                .lock()
                .unwrap()
                .as_ref()
                .map(|p| p.device.clone()),
            error: self.error.lock().unwrap().clone(),
        }
    }

    fn emit(&self) {
        let _ = self.events.send(StreamEvent::Github {
            github: self.view(),
        });
    }

    fn fail(&self, why: impl Into<String>) {
        *self.error.lock().unwrap() = Some(why.into());
        *self.pending.lock().unwrap() = None;
        self.emit();
    }

    /// Starts a device sign-in: the view comes back with the code to type,
    /// and a `github` event follows once GitHub says yes (or no).
    pub async fn login(self: &Arc<Self>) -> Result<GithubView> {
        let client_id = self.cfg.client_id.clone().ok_or_else(|| {
            CoreError::NotFound("GitHub sign-in isn't set up in this build of ttyl".into())
        })?;
        let res = self
            .http
            .post(format!(
                "{}/login/device/code",
                self.cfg.web.trim_end_matches('/')
            ))
            .header(reqwest::header::ACCEPT, "application/json")
            .form(&[("client_id", client_id.as_str())])
            .send()
            .await
            .map_err(|e| bad(format!("couldn't reach GitHub: {e}")))?;
        let body: Value = res.json().await.unwrap_or(Value::Null);
        if let Some(err) = body["error"].as_str() {
            let why = body["error_description"].as_str().unwrap_or(err);
            return Err(bad(format!("GitHub refused the sign-in: {why}")));
        }
        let s = |k: &str| body[k].as_str().map(str::to_owned);
        let (Some(device_code), Some(user_code), Some(uri)) =
            (s("device_code"), s("user_code"), s("verification_uri"))
        else {
            return Err(bad("GitHub sent no sign-in code"));
        };
        let expires_in = body["expires_in"].as_i64().unwrap_or(900);
        let interval = body["interval"].as_u64().unwrap_or(5);
        let round = {
            let mut r = self.round.lock().unwrap();
            *r += 1;
            *r
        };
        *self.error.lock().unwrap() = None;
        *self.pending.lock().unwrap() = Some(Pending {
            device: GithubDevice {
                user_code,
                verification_uri: uri,
                expires_at: now_ms() + expires_in * 1000,
            },
            round,
        });
        let me = Arc::clone(self);
        tokio::spawn(async move {
            me.poll(client_id, device_code, interval, round).await;
        });
        let view = self.view();
        self.emit();
        Ok(view)
    }

    fn current_round(&self, round: u64) -> bool {
        self.pending
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|p| p.round == round)
    }

    async fn poll(&self, client_id: String, device_code: String, interval: u64, round: u64) {
        let step = if cfg!(test) {
            Duration::from_millis(20)
        } else {
            Duration::from_secs(1)
        };
        let mut wait = interval.max(1);
        loop {
            tokio::time::sleep(step * wait as u32).await;
            if !self.current_round(round) {
                return;
            }
            let expired = self
                .pending
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|p| now_ms() > p.device.expires_at);
            if expired {
                return self.fail("The sign-in code expired. Try again.");
            }
            let res = self
                .http
                .post(format!(
                    "{}/login/oauth/access_token",
                    self.cfg.web.trim_end_matches('/')
                ))
                .header(reqwest::header::ACCEPT, "application/json")
                .form(&[
                    ("client_id", client_id.as_str()),
                    ("device_code", device_code.as_str()),
                    ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
                ])
                .send()
                .await;
            let body: Value = match res {
                Ok(r) => r.json().await.unwrap_or(Value::Null),
                // A network blip: keep waiting.
                Err(_) => continue,
            };
            match body["error"].as_str() {
                Some("authorization_pending") => continue,
                Some("slow_down") => {
                    wait = body["interval"].as_u64().unwrap_or(wait + 5);
                    continue;
                }
                Some("access_denied") => return self.fail("The sign-in was cancelled on GitHub."),
                Some("expired_token") => return self.fail("The sign-in code expired. Try again."),
                Some(other) => {
                    let why = body["error_description"].as_str().unwrap_or(other);
                    return self.fail(format!("GitHub refused the sign-in: {why}"));
                }
                None => {}
            }
            let Some(token) = body["access_token"].as_str() else {
                return self.fail("GitHub sent no token");
            };
            if !self.current_round(round) {
                return;
            }
            let result = self
                .finish(
                    token,
                    body["refresh_token"].as_str(),
                    body["expires_in"].as_i64(),
                )
                .await;
            if let Err(e) = result {
                return self.fail(format!("Signed in, but {e}"));
            }
            *self.pending.lock().unwrap() = None;
            *self.error.lock().unwrap() = None;
            self.emit();
            return;
        }
    }

    async fn finish(
        &self,
        token: &str,
        refresh: Option<&str>,
        expires_in: Option<i64>,
    ) -> anyhow::Result<()> {
        let user: Value = self
            .get_json(token, &format!("{}/user", self.api()))
            .await?
            .ok_or_else(|| anyhow::anyhow!("GitHub didn't say who you are"))?;
        let login = user["login"]
            .as_str()
            .ok_or_else(|| anyhow::anyhow!("GitHub didn't say who you are"))?;
        let saved = Saved {
            access_token: token.to_owned(),
            refresh_token: refresh.map(str::to_owned),
            expires_at: expires_in.map(|s| now_ms() + s * 1000),
            login: login.to_owned(),
            avatar_url: user["avatar_url"].as_str().map(str::to_owned),
        };
        self.store.set(ACCOUNT, &serde_json::to_string(&saved)?)?;
        Ok(())
    }

    /// Forgets the sign-in (and stops one in progress). The app stays
    /// authorized on GitHub until the owner revokes it there.
    pub fn logout(&self) -> Result<GithubView> {
        *self.pending.lock().unwrap() = None;
        *self.error.lock().unwrap() = None;
        self.store.delete(ACCOUNT)?;
        self.emit();
        Ok(self.view())
    }

    fn api(&self) -> &str {
        self.cfg.api.trim_end_matches('/')
    }

    /// `Ok(None)` when GitHub said 401: the token no longer works.
    async fn get_json(&self, token: &str, url: &str) -> anyhow::Result<Option<Value>> {
        let res = self
            .http
            .get(url)
            .bearer_auth(token)
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .send()
            .await?;
        if res.status() == reqwest::StatusCode::UNAUTHORIZED {
            return Ok(None);
        }
        let status = res.status();
        let body: Value = res.json().await.unwrap_or(Value::Null);
        if !status.is_success() {
            let why = body["message"].as_str().unwrap_or("GitHub said no");
            anyhow::bail!("{why} (HTTP {})", status.as_u16());
        }
        Ok(Some(body))
    }

    /// A working token: refreshed first when it is about to expire.
    async fn token(&self) -> Result<String> {
        let _guard = self.refresh.lock().await;
        let saved = self
            .saved()
            .ok_or_else(|| CoreError::NotFound("sign in to GitHub first".into()))?;
        let soon = saved.expires_at.is_some_and(|t| t - now_ms() < 60_000);
        if !soon {
            return Ok(saved.access_token);
        }
        let Some(refresh) = saved.refresh_token.clone() else {
            return Err(self.expired());
        };
        let client_id = self.cfg.client_id.clone().unwrap_or_default();
        let res = self
            .http
            .post(format!(
                "{}/login/oauth/access_token",
                self.cfg.web.trim_end_matches('/')
            ))
            .header(reqwest::header::ACCEPT, "application/json")
            .form(&[
                ("client_id", client_id.as_str()),
                ("grant_type", "refresh_token"),
                ("refresh_token", refresh.as_str()),
            ])
            .send()
            .await
            .map_err(|e| bad(format!("couldn't reach GitHub: {e}")))?;
        let body: Value = res.json().await.unwrap_or(Value::Null);
        let Some(access) = body["access_token"].as_str() else {
            return Err(self.expired());
        };
        let next = Saved {
            access_token: access.to_owned(),
            refresh_token: body["refresh_token"]
                .as_str()
                .map(str::to_owned)
                .or(Some(refresh)),
            expires_at: body["expires_in"].as_i64().map(|s| now_ms() + s * 1000),
            ..saved
        };
        self.store.set(
            ACCOUNT,
            &serde_json::to_string(&next).map_err(anyhow::Error::from)?,
        )?;
        Ok(next.access_token)
    }

    /// The saved sign-in stopped working: forget it and say so.
    fn expired(&self) -> CoreError {
        let _ = self.store.delete(ACCOUNT);
        *self.error.lock().unwrap() = Some("Your GitHub sign-in expired. Sign in again.".into());
        self.emit();
        CoreError::Conflict("your GitHub sign-in expired; sign in again".into())
    }

    /// A pull request's state, for settling the mate that opened it
    /// (core/prs.rs). Uses the owner's sign-in when there is one and asks
    /// without it otherwise (public repositories only). `etag` makes a
    /// repeat ask cheap: GitHub answers 304 when nothing changed.
    pub async fn pull_state(&self, repo: &str, number: u64, etag: Option<&str>) -> PullCheck {
        let token = match self.saved() {
            Some(_) => self.token().await.ok(),
            None => None,
        };
        let url = format!("{}/repos/{repo}/pulls/{number}", self.api());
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
        let mut res = match ask(token.as_deref()).await {
            Ok(r) => r,
            Err(_) => return PullCheck::Unknown,
        };
        // The app may not be installed on that repository; it may still be
        // public.
        if token.is_some()
            && matches!(
                res.status(),
                reqwest::StatusCode::NOT_FOUND | reqwest::StatusCode::UNAUTHORIZED
            )
        {
            res = match ask(None).await {
                Ok(r) => r,
                Err(_) => return PullCheck::Unknown,
            };
        }
        match res.status() {
            reqwest::StatusCode::NOT_MODIFIED => return PullCheck::Unchanged,
            reqwest::StatusCode::NOT_FOUND => return PullCheck::Missing,
            s if !s.is_success() => return PullCheck::Unknown,
            _ => {}
        }
        let etag = res
            .headers()
            .get(reqwest::header::ETAG)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let Ok(body) = res.json::<Value>().await else {
            return PullCheck::Unknown;
        };
        let state = if body["merged"].as_bool() == Some(true) || !body["merged_at"].is_null() {
            PrState::Merged
        } else if body["state"].as_str() == Some("closed") {
            PrState::Closed
        } else if body["draft"].as_bool() == Some(true) {
            PrState::Draft
        } else {
            PrState::Open
        };
        let merge_sha = body["merge_commit_sha"]
            .as_str()
            .filter(|_| state == PrState::Merged)
            .map(str::to_owned);
        PullCheck::Now {
            state,
            title: body["title"].as_str().map(str::to_owned),
            etag,
            merge_sha,
        }
    }

    /// Every repository the app can see, across the owner's installations,
    /// most recently pushed first.
    pub async fn repos(&self) -> Result<Vec<GithubRepo>> {
        let token = self.token().await?;
        let mut out = Vec::new();
        let mut installations = Vec::new();
        for page in 1..=10 {
            let url = format!("{}/user/installations?per_page=100&page={page}", self.api());
            let Some(body) = self.get_json(&token, &url).await? else {
                return Err(self.expired());
            };
            let items = body["installations"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            installations.extend(items.iter().filter_map(|i| i["id"].as_u64()));
            if let Some(slug) = items.iter().find_map(|i| i["app_slug"].as_str()) {
                *self.learned_slug.lock().unwrap() = Some(slug.to_owned());
            }
            if items.len() < 100 {
                break;
            }
        }
        'outer: for id in installations {
            for page in 1..=10 {
                let url = format!(
                    "{}/user/installations/{id}/repositories?per_page=100&page={page}",
                    self.api()
                );
                let Some(body) = self.get_json(&token, &url).await? else {
                    return Err(self.expired());
                };
                let items = body["repositories"].as_array().cloned().unwrap_or_default();
                for r in &items {
                    let Some(full_name) = r["full_name"].as_str() else {
                        continue;
                    };
                    if out.iter().any(|x: &GithubRepo| x.full_name == full_name) {
                        continue;
                    }
                    out.push(GithubRepo {
                        full_name: full_name.to_owned(),
                        private: r["private"].as_bool().unwrap_or(false),
                        description: r["description"].as_str().map(str::to_owned),
                        pushed_at: r["pushed_at"].as_str().map(str::to_owned),
                    });
                    if out.len() >= MAX_REPOS {
                        break 'outer;
                    }
                }
                if items.len() < 100 {
                    break;
                }
            }
        }
        // ISO 8601 sorts as text.
        out.sort_by(|a, b| b.pushed_at.cmp(&a.pushed_at));
        Ok(out)
    }

    /// The folders ttyl clones into: `<clone_root>` and `<checkouts_root>`,
    /// each holding `<owner>/<name>`.
    pub fn clone_roots(&self) -> [&Path; 2] {
        [&self.cfg.clone_root, &self.cfg.checkouts_root]
    }

    /// Clones `owner/name` for a hub's workspace, into
    /// `~/ttyl/checkouts/<owner>/<name>` (docs/HOSTS.md), or finds the
    /// checkout already there.
    pub async fn checkout(&self, full_name: &str) -> Result<ClonedRepo> {
        let root = self.cfg.checkouts_root.clone();
        self.clone_repo(full_name, None, Some(&root)).await
    }

    /// Signs in as `login` with `token`, for tests.
    #[cfg(test)]
    pub(crate) fn sign_in_for_tests(&self, login: &str, token: &str) {
        let saved = Saved {
            access_token: token.into(),
            refresh_token: None,
            expires_at: None,
            login: login.into(),
            avatar_url: None,
        };
        self.store
            .set(ACCOUNT, &serde_json::to_string(&saved).unwrap())
            .unwrap();
    }

    /// Clones `owner/name` into `<into>/<name>`, else `<root>/<owner>/<name>`
    /// with `root` the owner's default folder or `clone_root`, with the
    /// sign-in, unless a checkout is already there. The token goes to git
    /// through its environment, never into the clone's config.
    pub async fn clone_repo(
        &self,
        full_name: &str,
        into: Option<&str>,
        root: Option<&Path>,
    ) -> Result<ClonedRepo> {
        let (owner, name) = split_full_name(full_name)
            .ok_or_else(|| bad(format!("\"{full_name}\" isn't owner/name")))?;
        let dest = match into.map(str::trim).filter(|s| !s.is_empty()) {
            Some(dir) => {
                let dir = crate::util::expand_home(dir);
                if !dir.is_absolute() {
                    return Err(bad("clone into a full path, like ~/code"));
                }
                dir.join(name)
            }
            None => root.unwrap_or(&self.cfg.clone_root).join(owner).join(name),
        };
        let _one = self.cloning.lock().await;
        if dest.join(".git").exists() {
            return Ok(ClonedRepo {
                path: dest.display().to_string(),
                cloned: false,
            });
        }
        if dest.exists() && std::fs::read_dir(&dest)?.next().is_some() {
            return Err(CoreError::Conflict(format!(
                "{} is already there and isn't a git checkout",
                dest.display()
            )));
        }
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let token = self.token().await?;
        let base = self.cfg.clone_base.trim_end_matches('/');
        let url = format!("{base}/{owner}/{name}.git");
        let basic =
            base64::engine::general_purpose::STANDARD.encode(format!("x-access-token:{token}"));
        let out = tokio::process::Command::new("git")
            .args(["clone", "--quiet", &url])
            .arg(&dest)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_CONFIG_COUNT", "1")
            .env("GIT_CONFIG_KEY_0", format!("http.{base}/.extraheader"))
            .env(
                "GIT_CONFIG_VALUE_0",
                format!("Authorization: Basic {basic}"),
            )
            .output()
            .await
            .map_err(|e| CoreError::Internal(anyhow::anyhow!("couldn't run git: {e}")))?;
        if !out.status.success() {
            let _ = std::fs::remove_dir_all(&dest);
            let err = String::from_utf8_lossy(&out.stderr);
            let why = err
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("git clone failed");
            return Err(bad(format!("couldn't clone {full_name}: {}", why.trim())));
        }
        Ok(ClonedRepo {
            path: dest.display().to_string(),
            cloned: true,
        })
    }
}

pub mod lists;
mod pulls;

#[cfg(test)]
mod tests;
