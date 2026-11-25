//! Third-party integrations: Linear, GitHub, Slack, Gmail, Google Drive and Jira,
//! each reached through the provider's own remote MCP server
//! (docs/SPEC.md, "Integrations").
//!
//! clippyd runs the OAuth sign-in itself (PKCE, a loopback redirect, and
//! dynamic client registration where the provider offers it), keeps the
//! tokens in the macOS Keychain per profile, and never writes them to disk
//! in a profile folder. A clippy's session gets each connected server as an
//! HTTP MCP server whose `headersHelper` asks clippyd for a fresh
//! `Authorization` header, so tokens are refreshed in one place and Claude
//! Code's own credential storage is never touched.

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{Query, State};
use axum::response::Html;
use axum::routing::get;
use axum::Router;
use base64::Engine as _;
use clippy_api::api::{
    ConnectStarted, IntegrationApp, IntegrationState, IntegrationView, StreamEvent,
};
use rand::Rng;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Digest;
use tokio::sync::{broadcast, oneshot};

use crate::core::{CoreError, Result};
use crate::secrets::SecretStore;
use crate::util::{now_ms, write_private};

/// The fixed loopback port for the OAuth redirect. Slack and Google apps
/// must list `http://localhost:47615/callback` as a redirect URL.
pub const CALLBACK_PORT: u16 = 47615;
/// A sign-in left open in the browser is abandoned after this long.
pub const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// Tokens this close to expiry are refreshed before use.
const REFRESH_MARGIN_MS: i64 = 120_000;

/// How Clippy gets an OAuth client from a provider.
#[derive(Debug, Clone, PartialEq)]
pub enum Registration {
    /// The provider registers clients on the fly (RFC 7591), so connecting
    /// needs nothing from the owner but a sign-in.
    Dynamic,
    /// The owner registers an OAuth app once at `console` and pastes its
    /// client id and secret into Clippy. `app` names the app, so several
    /// integrations can share one (Gmail and Drive share `google`).
    App { app: String, console: String },
}

#[derive(Debug, Clone)]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub blurb: String,
    /// The provider's remote MCP server (streamable HTTP).
    pub mcp_url: String,
    pub registration: Registration,
    /// An RFC 8414 or OpenID metadata document. `None` discovers it from the
    /// MCP server's protected resource metadata (RFC 9728).
    pub auth_metadata: Option<String>,
    /// Space separated. `None` asks for the server's default (dynamic
    /// clients) or everything its metadata lists (owner apps).
    pub scopes: Option<String>,
    pub extra_auth_params: Vec<(String, String)>,
    /// Send the RFC 8707 `resource` parameter (MCP authorization servers
    /// want it; Google and Slack don't know it).
    pub send_resource: bool,
    /// Fixed authorization and token endpoints, for providers that publish
    /// no metadata (GitHub). Wins over `auth_metadata`.
    pub endpoints: Option<(String, String)>,
    /// The provider's REST API, for the few calls clippyd makes itself
    /// (GitHub: merging a pull request the owner approved).
    pub rest_api: Option<String>,
}

/// The integrations ttyl ships with.
pub fn catalog() -> Vec<Provider> {
    let google = |id: &str, name: &str, blurb: &str, url: &str, scopes: &str| Provider {
        id: id.into(),
        name: name.into(),
        blurb: blurb.into(),
        mcp_url: url.into(),
        registration: Registration::App {
            app: "google".into(),
            console: "https://console.cloud.google.com/apis/credentials".into(),
        },
        auth_metadata: Some("https://accounts.google.com/.well-known/openid-configuration".into()),
        scopes: Some(scopes.into()),
        extra_auth_params: vec![
            ("access_type".into(), "offline".into()),
            ("prompt".into(), "consent".into()),
        ],
        send_resource: false,
        endpoints: None,
        rest_api: None,
    };
    vec![
        Provider {
            id: "linear".into(),
            name: "Linear".into(),
            blurb: "Find, create and update issues, projects and comments".into(),
            mcp_url: "https://mcp.linear.app/mcp".into(),
            registration: Registration::Dynamic,
            auth_metadata: None,
            scopes: None,
            extra_auth_params: vec![],
            send_resource: true,
            endpoints: None,
            rest_api: None,
        },
        Provider {
            id: "github".into(),
            name: "GitHub".into(),
            blurb: "Read code and issues, push branches, open and review pull requests".into(),
            mcp_url: "https://api.githubcopilot.com/mcp/".into(),
            registration: Registration::App {
                app: "github".into(),
                console: "https://github.com/settings/applications/new".into(),
            },
            auth_metadata: None,
            scopes: Some("repo read:org".into()),
            extra_auth_params: vec![],
            send_resource: false,
            endpoints: Some((
                "https://github.com/login/oauth/authorize".into(),
                "https://github.com/login/oauth/access_token".into(),
            )),
            rest_api: Some("https://api.github.com".into()),
        },
        Provider {
            id: "slack".into(),
            name: "Slack".into(),
            blurb: "Search messages and channels, read threads, draft and send messages".into(),
            mcp_url: "https://mcp.slack.com/mcp".into(),
            registration: Registration::App {
                app: "slack".into(),
                console: "https://api.slack.com/apps".into(),
            },
            auth_metadata: Some(
                "https://mcp.slack.com/.well-known/oauth-authorization-server".into(),
            ),
            scopes: None,
            extra_auth_params: vec![],
            send_resource: false,
            endpoints: None,
            rest_api: None,
        },
        google(
            "gmail",
            "Gmail",
            "Search and read mail, and write drafts for you to send",
            "https://gmailmcp.googleapis.com/mcp/v1",
            "https://www.googleapis.com/auth/gmail.readonly \
             https://www.googleapis.com/auth/gmail.compose",
        ),
        google(
            "drive",
            "Google Drive",
            "Search and read Docs, Sheets and files, and create new ones",
            "https://drivemcp.googleapis.com/mcp/v1",
            "https://www.googleapis.com/auth/drive.readonly \
             https://www.googleapis.com/auth/drive.file",
        ),
        Provider {
            id: "jira".into(),
            name: "Jira".into(),
            blurb: "Search, create and update Jira issues (and Confluence pages)".into(),
            mcp_url: "https://mcp.atlassian.com/v1/mcp".into(),
            registration: Registration::Dynamic,
            auth_metadata: None,
            scopes: None,
            extra_auth_params: vec![],
            send_resource: true,
            endpoints: None,
            rest_api: None,
        },
    ]
}

#[derive(Debug, Clone)]
pub struct IntegrationsConfig {
    /// State and per-profile MCP fragments live in `data_dir/integrations`.
    pub data_dir: PathBuf,
    pub profiles_dir: PathBuf,
    /// The command a session runs for headers; `<id> <profile>` is appended.
    pub helper: Vec<String>,
    /// `0` picks a free port (tests).
    pub callback_port: u16,
    pub providers: Vec<Provider>,
}

/// What clippyd remembers about connections (no secrets).
#[derive(Debug, Default, Serialize, Deserialize)]
struct StateFile {
    /// profile -> integration -> entry.
    #[serde(default)]
    profiles: BTreeMap<String, BTreeMap<String, Entry>>,
    /// Apps whose credentials are in the store.
    #[serde(default)]
    apps: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Entry {
    connected_at: i64,
    /// Set when the provider refused the saved sign-in.
    #[serde(default)]
    expired: Option<String>,
}

/// The secret half of a connection, kept in the store.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Grant {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    /// Unix milliseconds.
    #[serde(default)]
    expires_at: Option<i64>,
    token_endpoint: String,
    client_id: String,
    #[serde(default)]
    client_secret: Option<String>,
    #[serde(default)]
    resource: Option<String>,
}

struct Pending {
    state: String,
    provider: String,
    profile: String,
    verifier: String,
    redirect: String,
    client_id: String,
    client_secret: Option<String>,
    token_endpoint: String,
    resource: Option<String>,
    stop: Option<oneshot::Sender<()>>,
}

#[derive(Debug, Clone)]
struct AuthServer {
    authorization_endpoint: String,
    token_endpoint: String,
    registration_endpoint: Option<String>,
    scopes_supported: Vec<String>,
}

pub struct Integrations {
    cfg: IntegrationsConfig,
    store: Arc<dyn SecretStore>,
    http: reqwest::Client,
    events: broadcast::Sender<StreamEvent>,
    state: Mutex<StateFile>,
    /// One browser sign-in at a time.
    pending: Mutex<Option<Pending>>,
    /// Last failed sign-in per (profile, id).
    errors: Mutex<HashMap<(String, String), String>>,
    refresh: tokio::sync::Mutex<()>,
}

fn token_account(profile: &str, id: &str) -> String {
    format!("token:{profile}:{id}")
}

fn app_account(app: &str) -> String {
    format!("app:{app}")
}

/// Quotes one word for `sh`.
pub fn shell_quote(s: &str) -> String {
    if !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_./=:@".contains(c))
    {
        s.to_owned()
    } else {
        format!("'{}'", s.replace('\'', r"'\''"))
    }
}

fn random_token(len: usize) -> String {
    const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
    let mut rng = rand::rng();
    (0..len)
        .map(|_| CHARS[rng.random_range(0..CHARS.len())] as char)
        .collect()
}

fn pkce_challenge(verifier: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sha2::Sha256::digest(verifier))
}

fn valid_profile_name(name: &str) -> bool {
    name.len() <= 32
        && name.chars().next().is_some_and(|c| c.is_ascii_lowercase())
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

impl Integrations {
    pub fn new(
        cfg: IntegrationsConfig,
        store: Arc<dyn SecretStore>,
        events: broadcast::Sender<StreamEvent>,
    ) -> Arc<Self> {
        let mut http = reqwest::Client::builder()
            .user_agent("Clippy")
            .timeout(Duration::from_secs(20));
        if cfg!(test) {
            http = http.no_proxy();
        }
        let state = std::fs::read_to_string(cfg.data_dir.join("integrations/state.json"))
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
        Arc::new(Self {
            cfg,
            store,
            http: http.build().expect("http client"),
            events,
            state: Mutex::new(state),
            pending: Mutex::new(None),
            errors: Mutex::new(HashMap::new()),
            refresh: tokio::sync::Mutex::new(()),
        })
    }

    fn dir(&self) -> PathBuf {
        self.cfg.data_dir.join("integrations")
    }

    /// The MCP config fragment a clippy in `profile` gets: one HTTP server
    /// per connected integration. Read by `Core::prepare_launch`.
    pub fn fragment_path(data_dir: &std::path::Path, profile: &str) -> PathBuf {
        data_dir
            .join("integrations")
            .join(format!("{profile}.mcp.json"))
    }

    fn provider(&self, id: &str) -> Result<&Provider> {
        self.cfg
            .providers
            .iter()
            .find(|p| p.id == id)
            .ok_or_else(|| CoreError::NotFound(format!("no integration named `{id}`")))
    }

    fn check_profile(&self, profile: &str) -> Result<()> {
        if valid_profile_name(profile) && self.cfg.profiles_dir.join(profile).is_dir() {
            Ok(())
        } else {
            Err(CoreError::NotFound(format!("no profile named `{profile}`")))
        }
    }

    pub fn redirect_uri(&self, port: u16) -> String {
        format!("http://localhost:{port}/callback")
    }

    fn save_state(&self, state: &StateFile) -> Result<()> {
        let text = serde_json::to_string_pretty(state).map_err(anyhow::Error::from)?;
        write_private(&self.dir().join("state.json"), &text)?;
        Ok(())
    }

    /// Rewrites the profile's MCP fragment from the state.
    fn write_fragment(&self, state: &StateFile, profile: &str) -> Result<()> {
        let mut servers = serde_json::Map::new();
        if let Some(entries) = state.profiles.get(profile) {
            for (id, entry) in entries {
                let Ok(p) = self.provider(id) else { continue };
                if entry.expired.is_some() {
                    continue;
                }
                let helper = self
                    .cfg
                    .helper
                    .iter()
                    .map(|w| shell_quote(w))
                    .chain([shell_quote(id), shell_quote(profile)])
                    .collect::<Vec<_>>()
                    .join(" ");
                servers.insert(
                    id.clone(),
                    json!({ "type": "http", "url": p.mcp_url, "headersHelper": helper }),
                );
            }
        }
        let text = serde_json::to_string_pretty(&json!({ "mcpServers": servers }))
            .map_err(anyhow::Error::from)?;
        write_private(&Self::fragment_path(&self.cfg.data_dir, profile), &text)?;
        Ok(())
    }

    fn view(&self, p: &Provider, profile: &str) -> IntegrationView {
        let state = self.state.lock().unwrap();
        let entry = state.profiles.get(profile).and_then(|m| m.get(&p.id));
        let connecting = self
            .pending
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|x| x.provider == p.id && x.profile == profile);
        let error = self
            .errors
            .lock()
            .unwrap()
            .get(&(profile.to_owned(), p.id.clone()))
            .cloned();
        let (state_, note) = match (connecting, entry, error) {
            (true, _, _) => (IntegrationState::Connecting, None),
            (_, Some(e), _) if e.expired.is_some() => {
                (IntegrationState::Expired, e.expired.clone())
            }
            (_, Some(_), _) => (IntegrationState::Connected, None),
            (_, None, Some(err)) => (IntegrationState::Error, Some(err)),
            (_, None, None) => (IntegrationState::Disconnected, None),
        };
        let (needs_app, console) = match &p.registration {
            Registration::Dynamic => (false, None),
            Registration::App { app, console } => {
                (!state.apps.contains(app), Some(console.clone()))
            }
        };
        let port = if self.cfg.callback_port == 0 {
            CALLBACK_PORT
        } else {
            self.cfg.callback_port
        };
        IntegrationView {
            id: p.id.clone(),
            name: p.name.clone(),
            blurb: p.blurb.clone(),
            profile: profile.to_owned(),
            state: state_,
            needs_app,
            redirect_uri: console.as_ref().map(|_| self.redirect_uri(port)),
            app_console: console,
            connected_at: entry.map(|e| e.connected_at),
            note,
        }
    }

    fn emit(&self, id: &str, profile: &str) {
        if let Ok(p) = self.provider(id) {
            let _ = self.events.send(StreamEvent::Integration {
                integration: self.view(p, profile),
            });
        }
    }

    pub fn list(&self, profile: &str) -> Result<Vec<IntegrationView>> {
        self.check_profile(profile)?;
        Ok(self
            .cfg
            .providers
            .iter()
            .map(|p| self.view(p, profile))
            .collect())
    }

    /// Names of integrations connected in a profile.
    pub fn connected(&self, profile: &str) -> Vec<String> {
        let state = self.state.lock().unwrap();
        state
            .profiles
            .get(profile)
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default()
    }

    /// Saves the owner's OAuth app for a provider without dynamic
    /// registration. Returns the integrations that use it, in `default`.
    pub fn set_app(&self, id: &str, app: IntegrationApp) -> Result<Vec<IntegrationView>> {
        let p = self.provider(id)?.clone();
        let Registration::App { app: name, .. } = &p.registration else {
            return Err(CoreError::BadRequest(format!(
                "{} registers Clippy by itself; there's no app to set",
                p.name
            )));
        };
        let client_id = app.client_id.trim().to_owned();
        if client_id.is_empty() {
            return Err(CoreError::BadRequest("the client id is empty".into()));
        }
        let secret = app
            .client_secret
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty());
        let value = serde_json::to_string(&IntegrationApp {
            client_id,
            client_secret: secret,
        })
        .map_err(anyhow::Error::from)?;
        self.store.set(&app_account(name), &value)?;
        {
            let mut state = self.state.lock().unwrap();
            if !state.apps.contains(name) {
                state.apps.push(name.clone());
                state.apps.sort();
            }
            self.save_state(&state)?;
        }
        let sharing: Vec<String> = self
            .cfg
            .providers
            .iter()
            .filter(|q| matches!(&q.registration, Registration::App { app, .. } if app == name))
            .map(|q| q.id.clone())
            .collect();
        for q in &sharing {
            self.emit(q, "default");
        }
        Ok(sharing
            .iter()
            .filter_map(|q| self.provider(q).ok())
            .map(|q| self.view(q, "default"))
            .collect())
    }

    /// Starts a browser sign-in. Returns the URL to open; the result comes
    /// back as an `integration` event once the browser hits the callback.
    pub async fn connect(self: &Arc<Self>, id: &str, profile: &str) -> Result<ConnectStarted> {
        let p = self.provider(id)?.clone();
        self.check_profile(profile)?;
        let app: Option<IntegrationApp> = match &p.registration {
            Registration::Dynamic => None,
            Registration::App { app, console } => {
                let raw = self.store.get(&app_account(app))?.ok_or_else(|| {
                    CoreError::BadRequest(format!(
                        "{} needs an OAuth app first: create one at {console}, then save its \
                         client id and secret in Integrations",
                        p.name
                    ))
                })?;
                Some(serde_json::from_str(&raw).map_err(anyhow::Error::from)?)
            }
        };

        // Free the port from an earlier sign-in that was never finished.
        let old = self.pending.lock().unwrap().take();
        if let Some(old) = old {
            if let Some(stop) = old.stop {
                let _ = stop.send(());
            }
            self.emit(&old.provider, &old.profile);
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", self.cfg.callback_port))
            .await
            .map_err(|e| {
                CoreError::Conflict(format!(
                    "can't listen for the sign-in on port {}: {e}",
                    self.cfg.callback_port
                ))
            })?;
        let port = listener.local_addr()?.port();
        // Browsers may resolve `localhost` to ::1 first; listen there too.
        let listener6 = tokio::net::TcpListener::bind(("::1", port)).await.ok();
        let redirect = self.redirect_uri(port);

        let result = self.begin(&p, profile, app, &redirect).await;
        let (auth_url, pending) = match result {
            Ok(v) => v,
            Err(e) => {
                self.fail(&p.id, profile, &e.to_string());
                return Err(e);
            }
        };
        let (stop_tx, stop_rx) = oneshot::channel::<()>();
        let state_token = pending.state.clone();
        *self.pending.lock().unwrap() = Some(Pending {
            stop: Some(stop_tx),
            ..pending
        });
        self.errors
            .lock()
            .unwrap()
            .remove(&(profile.to_owned(), p.id.clone()));
        self.emit(&p.id, profile);

        let router = Router::new()
            .route("/callback", get(callback))
            .with_state(Arc::clone(self));
        let (done_tx, _) = broadcast::channel::<()>(1);
        let serve = |l: tokio::net::TcpListener| {
            let mut done = done_tx.subscribe();
            let router = router.clone();
            tokio::spawn(async move {
                let _ = axum::serve(l, router)
                    .with_graceful_shutdown(async move {
                        let _ = done.recv().await;
                    })
                    .await;
            })
        };
        serve(listener);
        if let Some(l) = listener6 {
            serve(l);
        }
        let me = Arc::clone(self);
        let (id_, profile_) = (p.id.clone(), profile.to_owned());
        tokio::spawn(async move {
            let timed_out = tokio::select! {
                _ = stop_rx => false,
                _ = tokio::time::sleep(SIGN_IN_TIMEOUT) => true,
            };
            // Let the callback page reach the browser before closing.
            tokio::time::sleep(Duration::from_millis(200)).await;
            let _ = done_tx.send(());
            if timed_out {
                let mine = me
                    .pending
                    .lock()
                    .unwrap()
                    .as_ref()
                    .is_some_and(|x| x.state == state_token);
                if mine {
                    me.pending.lock().unwrap().take();
                    me.fail(&id_, &profile_, "the sign-in wasn't finished in 10 minutes");
                }
            }
        });
        Ok(ConnectStarted { auth_url })
    }

    /// Discovery, client registration and the authorization URL.
    async fn begin(
        &self,
        p: &Provider,
        profile: &str,
        app: Option<IntegrationApp>,
        redirect: &str,
    ) -> Result<(String, Pending)> {
        let server = self
            .discover(p)
            .await
            .map_err(|e| CoreError::Conflict(format!("couldn't reach {}: {e:#}", p.name)))?;
        let (client_id, client_secret) = match app {
            Some(a) => (a.client_id, a.client_secret),
            None => self.register(p, &server, redirect).await.map_err(|e| {
                CoreError::Conflict(format!("{} refused to register Clippy: {e:#}", p.name))
            })?,
        };
        let verifier = random_token(64);
        let state = random_token(32);
        let mut params: Vec<(String, String)> = vec![
            ("response_type".into(), "code".into()),
            ("client_id".into(), client_id.clone()),
            ("redirect_uri".into(), redirect.into()),
            ("state".into(), state.clone()),
            ("code_challenge".into(), pkce_challenge(&verifier)),
            ("code_challenge_method".into(), "S256".into()),
        ];
        let scope = match (&p.scopes, &p.registration) {
            (Some(s), _) => Some(s.split_whitespace().collect::<Vec<_>>().join(" ")),
            (None, Registration::App { .. }) if !server.scopes_supported.is_empty() => {
                Some(server.scopes_supported.join(" "))
            }
            _ => None,
        };
        if let Some(scope) = scope {
            params.push(("scope".into(), scope));
        }
        let resource = p.send_resource.then(|| p.mcp_url.clone());
        if let Some(r) = &resource {
            params.push(("resource".into(), r.clone()));
        }
        params.extend(p.extra_auth_params.iter().cloned());
        let url = Url::parse_with_params(&server.authorization_endpoint, &params)
            .map_err(|e| CoreError::Conflict(format!("{}: bad authorization URL: {e}", p.name)))?;
        Ok((
            url.to_string(),
            Pending {
                state,
                provider: p.id.clone(),
                profile: profile.to_owned(),
                verifier,
                redirect: redirect.into(),
                client_id,
                client_secret,
                token_endpoint: server.token_endpoint,
                resource,
                stop: None,
            },
        ))
    }

    async fn get_json(&self, url: &str) -> Option<Value> {
        let res = self.http.get(url).send().await.ok()?;
        if !res.status().is_success() {
            return None;
        }
        res.json().await.ok()
    }

    async fn discover(&self, p: &Provider) -> anyhow::Result<AuthServer> {
        if let Some((authorize, token)) = &p.endpoints {
            return Ok(AuthServer {
                authorization_endpoint: authorize.clone(),
                token_endpoint: token.clone(),
                registration_endpoint: None,
                scopes_supported: vec![],
            });
        }
        let meta = match &p.auth_metadata {
            Some(url) => self
                .get_json(url)
                .await
                .ok_or_else(|| anyhow::anyhow!("no OAuth metadata at {url}"))?,
            None => {
                let mcp = Url::parse(&p.mcp_url)?;
                let origin = mcp.origin().ascii_serialization();
                let path = mcp.path().trim_matches('/');
                let mut prm = None;
                for url in [
                    (!path.is_empty())
                        .then(|| format!("{origin}/.well-known/oauth-protected-resource/{path}")),
                    Some(format!("{origin}/.well-known/oauth-protected-resource")),
                ]
                .into_iter()
                .flatten()
                {
                    if let Some(v) = self.get_json(&url).await {
                        prm = Some(v);
                        break;
                    }
                }
                let issuer = prm
                    .as_ref()
                    .and_then(|v| v["authorization_servers"][0].as_str())
                    .map(|s| s.trim_end_matches('/').to_owned())
                    .unwrap_or(origin);
                let iu = Url::parse(&issuer)?;
                let io = iu.origin().ascii_serialization();
                let ip = iu.path().trim_matches('/');
                let candidates = if ip.is_empty() {
                    vec![
                        format!("{io}/.well-known/oauth-authorization-server"),
                        format!("{io}/.well-known/openid-configuration"),
                    ]
                } else {
                    vec![
                        format!("{io}/.well-known/oauth-authorization-server/{ip}"),
                        format!("{io}/.well-known/openid-configuration/{ip}"),
                        format!("{io}/{ip}/.well-known/openid-configuration"),
                    ]
                };
                let mut found = None;
                for url in candidates {
                    if let Some(v) = self.get_json(&url).await {
                        found = Some(v);
                        break;
                    }
                }
                found.ok_or_else(|| anyhow::anyhow!("no OAuth metadata for {issuer}"))?
            }
        };
        let s = |k: &str| meta[k].as_str().map(str::to_owned);
        Ok(AuthServer {
            authorization_endpoint: s("authorization_endpoint")
                .ok_or_else(|| anyhow::anyhow!("metadata has no authorization_endpoint"))?,
            token_endpoint: s("token_endpoint")
                .ok_or_else(|| anyhow::anyhow!("metadata has no token_endpoint"))?,
            registration_endpoint: s("registration_endpoint"),
            scopes_supported: meta["scopes_supported"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|v| v.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default(),
        })
    }

    /// Dynamic client registration (RFC 7591) as a public client.
    async fn register(
        &self,
        p: &Provider,
        server: &AuthServer,
        redirect: &str,
    ) -> anyhow::Result<(String, Option<String>)> {
        let endpoint = server
            .registration_endpoint
            .as_deref()
            .ok_or_else(|| anyhow::anyhow!("{} doesn't offer client registration", p.name))?;
        let res = self
            .http
            .post(endpoint)
            .json(&json!({
                "client_name": "Clippy",
                "redirect_uris": [redirect],
                "grant_types": ["authorization_code", "refresh_token"],
                "response_types": ["code"],
                "token_endpoint_auth_method": "none",
            }))
            .send()
            .await?;
        let status = res.status();
        let body: Value = res.json().await.unwrap_or(Value::Null);
        anyhow::ensure!(status.is_success(), "HTTP {status} {}", body);
        let id = body["client_id"]
            .as_str()
            .ok_or_else(|| anyhow::anyhow!("no client_id in the registration"))?;
        Ok((
            id.to_owned(),
            body["client_secret"].as_str().map(str::to_owned),
        ))
    }

    fn fail(&self, id: &str, profile: &str, why: &str) {
        tracing::warn!("integration {id} in {profile}: {why}");
        self.errors
            .lock()
            .unwrap()
            .insert((profile.to_owned(), id.to_owned()), why.to_owned());
        self.emit(id, profile);
    }

    /// The browser came back to the loopback redirect.
    async fn finish(&self, q: CallbackQuery) -> std::result::Result<String, String> {
        let pending = {
            let mut slot = self.pending.lock().unwrap();
            match slot.as_ref() {
                Some(p) if Some(&p.state) == q.state.as_ref() => slot.take(),
                _ => None,
            }
        };
        let Some(mut pending) = pending else {
            return Err("This sign-in link is stale. Start again from Clippy.".into());
        };
        if let Some(stop) = pending.stop.take() {
            let _ = stop.send(());
        }
        let name = self
            .provider(&pending.provider)
            .map(|p| p.name.clone())
            .unwrap_or_default();
        let result = match (q.code, q.error) {
            (Some(code), None) => self.exchange(&pending, &code).await,
            (_, err) => Err(anyhow::anyhow!(
                "{} said no: {}",
                name,
                q.error_description
                    .or(err)
                    .unwrap_or_else(|| "no code".into())
            )),
        };
        match result {
            Ok(grant) => {
                let saved = self.save_grant(&pending.profile, &pending.provider, &grant);
                if let Err(e) = saved {
                    self.fail(&pending.provider, &pending.profile, &e.to_string());
                    return Err(format!("Couldn't save the sign-in: {e}"));
                }
                self.emit(&pending.provider, &pending.profile);
                Ok(format!(
                    "{name} is connected to the {} profile. You can close this tab.",
                    pending.profile
                ))
            }
            Err(e) => {
                let why = format!("{e:#}");
                self.fail(&pending.provider, &pending.profile, &why);
                Err(why)
            }
        }
    }

    fn save_grant(&self, profile: &str, id: &str, grant: &Grant) -> Result<()> {
        let value = serde_json::to_string(grant).map_err(anyhow::Error::from)?;
        self.store.set(&token_account(profile, id), &value)?;
        let mut state = self.state.lock().unwrap();
        state
            .profiles
            .entry(profile.to_owned())
            .or_default()
            .insert(
                id.to_owned(),
                Entry {
                    connected_at: now_ms(),
                    expired: None,
                },
            );
        self.save_state(&state)?;
        self.write_fragment(&state, profile)?;
        drop(state);
        self.errors
            .lock()
            .unwrap()
            .remove(&(profile.to_owned(), id.to_owned()));
        Ok(())
    }

    async fn token_request(
        &self,
        endpoint: &str,
        form: &[(&str, &str)],
    ) -> anyhow::Result<TokenResponse> {
        // GitHub answers form-encoded unless asked for JSON.
        let res = self
            .http
            .post(endpoint)
            .header(reqwest::header::ACCEPT, "application/json")
            .form(form)
            .send()
            .await?;
        let status = res.status();
        let text = res.text().await?;
        let body: TokenResponse = serde_json::from_str(&text)
            .map_err(|_| anyhow::anyhow!("HTTP {status}: {}", truncate(&text, 200)))?;
        let body = match (body.access_token.is_none(), body.authed_user.clone()) {
            // Slack's user-token exchange nests the token.
            (true, Some(user)) if user.access_token.is_some() => *user,
            _ => body,
        };
        if let Some(err) = &body.error {
            anyhow::bail!(
                "{}",
                body.error_description
                    .clone()
                    .unwrap_or_else(|| err.clone())
            );
        }
        anyhow::ensure!(status.is_success(), "HTTP {status}");
        anyhow::ensure!(body.access_token.is_some(), "no access token in the answer");
        Ok(body)
    }

    async fn exchange(&self, p: &Pending, code: &str) -> anyhow::Result<Grant> {
        let mut form = vec![
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", p.redirect.as_str()),
            ("client_id", p.client_id.as_str()),
            ("code_verifier", p.verifier.as_str()),
        ];
        if let Some(s) = &p.client_secret {
            form.push(("client_secret", s));
        }
        if let Some(r) = &p.resource {
            form.push(("resource", r));
        }
        let t = self.token_request(&p.token_endpoint, &form).await?;
        Ok(Grant {
            access_token: t.access_token.unwrap_or_default(),
            refresh_token: t.refresh_token,
            expires_at: t.expires_in.map(|s| now_ms() + s * 1000),
            token_endpoint: p.token_endpoint.clone(),
            client_id: p.client_id.clone(),
            client_secret: p.client_secret.clone(),
            resource: p.resource.clone(),
        })
    }

    /// Forgets a connection in one profile. The provider keeps the grant
    /// until it expires or the owner revokes it in the provider's settings.
    pub fn disconnect(&self, id: &str, profile: &str) -> Result<IntegrationView> {
        let p = self.provider(id)?.clone();
        self.check_profile(profile)?;
        self.store.delete(&token_account(profile, id))?;
        {
            let mut state = self.state.lock().unwrap();
            if let Some(m) = state.profiles.get_mut(profile) {
                m.remove(id);
                if m.is_empty() {
                    state.profiles.remove(profile);
                }
            }
            self.save_state(&state)?;
            self.write_fragment(&state, profile)?;
        }
        {
            let mut pending = self.pending.lock().unwrap();
            if pending
                .as_ref()
                .is_some_and(|x| x.provider == id && x.profile == profile)
            {
                if let Some(stop) = pending.take().and_then(|x| x.stop) {
                    let _ = stop.send(());
                }
            }
        }
        self.errors
            .lock()
            .unwrap()
            .remove(&(profile.to_owned(), id.to_owned()));
        self.emit(id, profile);
        Ok(self.view(&p, profile))
    }

    /// Drops every connection of a profile that is being removed.
    pub fn forget_profile(&self, profile: &str) {
        let ids: Vec<String> = self.connected(profile);
        for id in &ids {
            let _ = self.store.delete(&token_account(profile, id));
        }
        let mut state = self.state.lock().unwrap();
        state.profiles.remove(profile);
        let _ = self.save_state(&state);
        let _ = std::fs::remove_file(Self::fragment_path(&self.cfg.data_dir, profile));
    }

    /// The headers a session sends to the integration's MCP server,
    /// refreshing the access token when it is about to expire.
    pub async fn headers(&self, id: &str, profile: &str) -> Result<serde_json::Map<String, Value>> {
        self.provider(id)?;
        self.check_profile(profile)?;
        let _guard = self.refresh.lock().await;
        let account = token_account(profile, id);
        let raw = self.store.get(&account)?.ok_or_else(|| {
            CoreError::NotFound(format!("{id} isn't connected in the {profile} profile"))
        })?;
        let mut grant: Grant = serde_json::from_str(&raw).map_err(anyhow::Error::from)?;
        let due = grant
            .expires_at
            .is_some_and(|at| at - REFRESH_MARGIN_MS <= now_ms());
        if due {
            match grant.refresh_token.clone() {
                Some(refresh) => match self.refresh_grant(&grant, &refresh).await {
                    Ok(fresh) => {
                        grant = fresh;
                        let value = serde_json::to_string(&grant).map_err(anyhow::Error::from)?;
                        self.store.set(&account, &value)?;
                    }
                    Err(RefreshError::Refused(why)) => {
                        self.mark_expired(id, profile, &why)?;
                        return Err(CoreError::Conflict(format!(
                            "{id} needs signing in again: {why}"
                        )));
                    }
                    Err(RefreshError::Other(e)) => {
                        return Err(CoreError::Internal(e));
                    }
                },
                None if grant.expires_at.is_some_and(|at| at <= now_ms()) => {
                    self.mark_expired(id, profile, "the sign-in expired")?;
                    return Err(CoreError::Conflict(format!("{id} needs signing in again")));
                }
                None => {}
            }
        }
        let mut map = serde_json::Map::new();
        map.insert(
            "Authorization".into(),
            Value::String(format!("Bearer {}", grant.access_token)),
        );
        Ok(map)
    }

    /// Squash-merges a pull request with the profile's GitHub sign-in and
    /// returns the merge commit. Only ever called for a merge card the
    /// owner said yes to.
    pub async fn github_merge(
        &self,
        profile: &str,
        repo: &str,
        number: u64,
    ) -> anyhow::Result<String> {
        let api = self
            .provider("github")
            .ok()
            .and_then(|p| p.rest_api.clone())
            .ok_or_else(|| anyhow::anyhow!("GitHub isn't available in this build"))?;
        let headers = self.headers("github", profile).await.map_err(|e| match e {
            CoreError::NotFound(_) => anyhow::anyhow!(
                "connect GitHub in the {profile} profile first (Manage, Integrations)"
            ),
            other => anyhow::anyhow!("{other}"),
        })?;
        let auth = headers
            .get("Authorization")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_owned();
        let url = format!("{}/repos/{repo}/pulls/{number}", api.trim_end_matches('/'));
        let get = |u: String| {
            self.http
                .get(u)
                .header(reqwest::header::AUTHORIZATION, &auth)
                .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        };
        let pr: Value = get(url.clone())
            .send()
            .await?
            .json()
            .await
            .unwrap_or(Value::Null);
        if pr["merged"].as_bool() == Some(true) {
            return Ok(pr["merge_commit_sha"]
                .as_str()
                .unwrap_or("already merged")
                .to_owned());
        }
        if pr["state"].as_str() == Some("closed") {
            anyhow::bail!("{repo}#{number} was closed without merging");
        }
        let title = pr["title"].as_str().map(|t| format!("{t} (#{number})"));
        let res = self
            .http
            .put(format!("{url}/merge"))
            .header(reqwest::header::AUTHORIZATION, &auth)
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
            .json(&json!({ "merge_method": "squash", "commit_title": title }))
            .send()
            .await?;
        let status = res.status();
        let body: Value = res.json().await.unwrap_or(Value::Null);
        if !status.is_success() || body["merged"].as_bool() == Some(false) {
            let why = body["message"]
                .as_str()
                .unwrap_or("GitHub refused the merge");
            anyhow::bail!("{why} (HTTP {})", status.as_u16());
        }
        Ok(body["sha"].as_str().unwrap_or_default().to_owned())
    }

    async fn refresh_grant(
        &self,
        grant: &Grant,
        refresh: &str,
    ) -> std::result::Result<Grant, RefreshError> {
        let mut form = vec![
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh),
            ("client_id", grant.client_id.as_str()),
        ];
        if let Some(s) = &grant.client_secret {
            form.push(("client_secret", s));
        }
        if let Some(r) = &grant.resource {
            form.push(("resource", r));
        }
        let res = self
            .http
            .post(&grant.token_endpoint)
            .form(&form)
            .send()
            .await
            .map_err(|e| RefreshError::Other(e.into()))?;
        let status = res.status();
        if status.is_client_error() {
            let body: Value = res.json().await.unwrap_or(Value::Null);
            let why = body["error_description"]
                .as_str()
                .or(body["error"].as_str())
                .unwrap_or("the provider refused the saved sign-in")
                .to_owned();
            return Err(RefreshError::Refused(why));
        }
        let text = res
            .text()
            .await
            .map_err(|e| RefreshError::Other(e.into()))?;
        let t: TokenResponse = serde_json::from_str(&text)
            .map_err(|_| RefreshError::Other(anyhow::anyhow!("HTTP {status}")))?;
        if let Some(err) = t.error {
            return Err(RefreshError::Refused(t.error_description.unwrap_or(err)));
        }
        let access = t
            .access_token
            .ok_or_else(|| RefreshError::Other(anyhow::anyhow!("no access token")))?;
        Ok(Grant {
            access_token: access,
            refresh_token: t.refresh_token.or_else(|| grant.refresh_token.clone()),
            expires_at: t.expires_in.map(|s| now_ms() + s * 1000),
            ..grant.clone()
        })
    }

    fn mark_expired(&self, id: &str, profile: &str, why: &str) -> Result<()> {
        {
            let mut state = self.state.lock().unwrap();
            if let Some(e) = state.profiles.get_mut(profile).and_then(|m| m.get_mut(id)) {
                e.expired = Some(why.to_owned());
            }
            self.save_state(&state)?;
            self.write_fragment(&state, profile)?;
        }
        self.emit(id, profile);
        Ok(())
    }
}

enum RefreshError {
    /// The provider said no: the owner has to sign in again.
    Refused(String),
    Other(anyhow::Error),
}

#[derive(Debug, Clone, Deserialize)]
struct TokenResponse {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<i64>,
    error: Option<String>,
    error_description: Option<String>,
    authed_user: Option<Box<TokenResponse>>,
}

#[derive(Debug, Deserialize)]
struct CallbackQuery {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

fn truncate(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((i, _)) => format!("{}…", &s[..i]),
        None => s.to_owned(),
    }
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

async fn callback(
    State(me): State<Arc<Integrations>>,
    Query(q): Query<CallbackQuery>,
) -> Html<String> {
    let (title, body) = match me.finish(q).await {
        Ok(msg) => ("Connected", msg),
        Err(msg) => ("Not connected", msg),
    };
    Html(format!(
        "<!doctype html><meta charset=utf-8><title>Clippy · {title}</title>\
         <body style=\"font:15px -apple-system,system-ui,sans-serif;margin:15vh auto;\
         max-width:28em;text-align:center;color:#222\"><h2>{title}</h2><p>{}</p></body>",
        escape_html(&body)
    ))
}

#[cfg(test)]
mod tests;
