//! Third-party integrations: Linear, GitHub, Slack, Gmail, Google Drive, Jira
//! and Outlook,
//! each reached through the provider's own remote MCP server
//! (docs/SPEC.md, "Integrations"). Outlook is the exception: Microsoft's
//! hosted Outlook servers need a Microsoft 365 Copilot license, so ttyld
//! serves a small one of its own over Microsoft Graph (`outlook.rs`).
//!
//! ttyld runs the OAuth sign-in itself (PKCE, a loopback redirect, and
//! dynamic client registration where the provider offers it), keeps the
//! tokens in the macOS Keychain per profile, and never writes them to disk
//! in a profile folder. A mate's session gets each connected server as an
//! HTTP MCP server whose `headersHelper` asks ttyld for a fresh
//! `Authorization` header, so tokens are refreshed in one place and Claude
//! Code's own credential storage is never touched.
//!
//! The list is the Marketplace's Apps tab: seven services with their own
//! setup written here, and every other hosted server from `apps.json`.
//! A connection belongs to one profile, or to the `*` scope, which every
//! profile (or a chosen few) shares with one sign-in.

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{Query, State};
use axum::response::Html;
use axum::routing::get;
use axum::Router;
use base64::Engine as _;
use rand::RngExt;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Digest;
use tokio::sync::{broadcast, oneshot};
use ttyl_api::api::{
    ConnectStarted, IntegrationApp, IntegrationState, IntegrationView, StreamEvent,
};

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
/// The scope of a connection made once for several profiles.
pub const SHARED: &str = "*";
/// ttyl's OAuth client metadata (Client ID Metadata Documents), served
/// from the website (`site/public/oauth/client.json`). Servers that
/// support it take this URL as the client id instead of a registration.
/// `www`, because the bare domain redirects there and the document must be
/// served at exactly its own client id.
pub const CLIENT_METADATA_URL: &str = "https://www.ttyl.sh/oauth/client.json";

/// ttyl's own OAuth apps, registered once by warpy-ai, so owners don't
/// make their own: a Google "Desktop app" client (Gmail and Drive) and a
/// Slack app. Client ids are public. The secrets are not in the source:
/// release builds take them from `TTYL_GOOGLE_CLIENT_SECRET` and
/// `TTYL_SLACK_CLIENT_SECRET` (CI secrets). Google says a desktop client's
/// secret isn't confidential; Slack's token endpoint wants one even with
/// PKCE. Every sign-in still uses PKCE (S256). The same variables at run
/// time win, and an app the owner saved in Apps wins over both.
const GOOGLE_CLIENT_ID: Option<&str> = option_env!("TTYL_GOOGLE_CLIENT_ID");
const GOOGLE_CLIENT_SECRET: Option<&str> = option_env!("TTYL_GOOGLE_CLIENT_SECRET");
const SLACK_CLIENT_ID: Option<&str> = option_env!("TTYL_SLACK_CLIENT_ID");
const SLACK_CLIENT_SECRET: Option<&str> = option_env!("TTYL_SLACK_CLIENT_SECRET");
/// The client ids of ttyl's registered apps, used when a build sets none:
/// the Google Cloud project `ttyl-516018` ("ttyl desktop" client) and the
/// Slack app `A0CMKKY5F8A` in the Warpy workspace.
const DEFAULT_GOOGLE_CLIENT_ID: &str =
    "512488915024-4rclrp5h47lrlpv3g395ik989ekrcrao.apps.googleusercontent.com";
const DEFAULT_SLACK_CLIENT_ID: &str = "12728442161973.12733678185282";
/// ttyl's Microsoft Entra app (Outlook): a public client, so it has an id
/// and no secret at all, and every sign-in is PKCE only. Empty until the
/// app is registered; until then the owner saves their own app's id.
const MICROSOFT_CLIENT_ID: Option<&str> = option_env!("TTYL_MICROSOFT_CLIENT_ID");
const DEFAULT_MICROSOFT_CLIENT_ID: &str = "";

/// The delegated Microsoft Graph permissions Outlook asks for: read and
/// draft mail (no sending), and read and write the calendar.
pub const MICROSOFT_SCOPES: &str = "offline_access User.Read Mail.ReadWrite Calendars.ReadWrite";
/// Integrations whose MCP server is ttyld itself (`ttyld serve <id>`).
pub const SERVED: &[&str] = &["outlook"];

/// The user-token scopes ttyl's Slack app declares.
const SLACK_SCOPES: &str = "canvases:read canvases:write channels:history channels:read \
    chat:write emoji:read files:read files:write groups:history groups:read im:history \
    im:read mpim:history mpim:read reactions:read reactions:write search:read.files \
    search:read.im search:read.mpim search:read.private search:read.public search:read.users \
    users:read users:read.email";

/// The OAuth apps this build ships with, by app name (`google`, `slack`,
/// `microsoft`). Google and Slack need their id and secret: without the
/// secret (a local build that wasn't given one) the owner sets up their
/// own, as before. Microsoft's is a public client and needs only its id.
pub fn builtin_apps() -> HashMap<String, IntegrationApp> {
    let pick = |var: &str, built: Option<&str>, default: &str| {
        std::env::var(var)
            .ok()
            .or(built.map(str::to_owned))
            .map(|v| v.trim().to_owned())
            .filter(|v| !v.is_empty())
            .or_else(|| (!default.is_empty()).then(|| default.to_owned()))
    };
    let mut out = HashMap::new();
    for (app, id, secret, public) in [
        (
            "google",
            pick(
                "TTYL_GOOGLE_CLIENT_ID",
                GOOGLE_CLIENT_ID,
                DEFAULT_GOOGLE_CLIENT_ID,
            ),
            pick("TTYL_GOOGLE_CLIENT_SECRET", GOOGLE_CLIENT_SECRET, ""),
            false,
        ),
        (
            "slack",
            pick(
                "TTYL_SLACK_CLIENT_ID",
                SLACK_CLIENT_ID,
                DEFAULT_SLACK_CLIENT_ID,
            ),
            pick("TTYL_SLACK_CLIENT_SECRET", SLACK_CLIENT_SECRET, ""),
            false,
        ),
        (
            "microsoft",
            pick(
                "TTYL_MICROSOFT_CLIENT_ID",
                MICROSOFT_CLIENT_ID,
                DEFAULT_MICROSOFT_CLIENT_ID,
            ),
            None,
            true,
        ),
    ] {
        match (id, secret) {
            (Some(client_id), secret) if public || secret.is_some() => {
                out.insert(
                    app.to_owned(),
                    IntegrationApp {
                        client_id,
                        client_secret: secret,
                    },
                );
            }
            _ => {}
        }
    }
    out
}

/// Whether `redirect` is one of the callbacks the metadata document lists.
fn redirect_listed(redirect: &str) -> bool {
    [
        format!("http://localhost:{CALLBACK_PORT}/callback"),
        format!("http://127.0.0.1:{CALLBACK_PORT}/callback"),
    ]
    .iter()
    .any(|r| r == redirect)
}

/// The protected resource is on the same origin as our address. Servers
/// name it their own way (`https://mcp.vercel.com/` with a slash,
/// `https://mcp.evernote.com` without the `/mcp` path) and compare it
/// exactly, so their spelling wins; a resource on another origin is ignored.
fn same_resource(advertised: &str, mcp_url: &str) -> bool {
    match (Url::parse(advertised), Url::parse(mcp_url)) {
        (Ok(a), Ok(b)) => a.origin() == b.origin(),
        _ => false,
    }
}

/// The scopes to ask for when signing in with a client ttyl registered:
/// the protected resource's `scopes_supported` (as the MCP spec says), plus
/// `offline_access` where the authorization server offers it, so the
/// sign-in comes with a refresh token.
fn dynamic_scopes(resource_scopes: &[String], server_scopes: &[String]) -> Option<String> {
    let mut out: Vec<&str> = resource_scopes.iter().map(String::as_str).collect();
    if !out.is_empty()
        && !out.contains(&"offline_access")
        && server_scopes.iter().any(|s| s == "offline_access")
    {
        out.push("offline_access");
    }
    (!out.is_empty()).then(|| out.join(" "))
}

/// How ttyl gets an OAuth client from a provider.
#[derive(Debug, Clone, PartialEq)]
pub enum Registration {
    /// The provider registers clients on the fly (RFC 7591), so connecting
    /// needs nothing from the owner but a sign-in.
    Dynamic,
    /// The owner registers an OAuth app once at `console` and pastes its
    /// client id and secret into ttyl. `app` names the app, so several
    /// integrations can share one (Gmail and Drive share `google`).
    App { app: String, console: String },
    /// The ttyl GitHub App (github.rs): the owner installs it on their
    /// account or organizations and signs in once with a device code.
    /// Nothing to register and no client secret; every profile that
    /// connects GitHub uses that one sign-in.
    GithubApp,
    /// The server needs no sign-in at all.
    None,
    /// The owner pasted a key: fixed headers (a remote server) or
    /// environment variables (a command), kept in the store.
    Key,
}

#[derive(Debug, Clone)]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub blurb: String,
    /// The Marketplace group (`coding`, `docs`, `work`, ...).
    pub category: String,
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
    /// The provider's REST API, for the few calls ttyld makes itself
    /// (GitHub: merging a pull request the owner approved).
    pub rest_api: Option<String>,
    /// A local server: the program and its arguments, run over stdio.
    /// `mcp_url` is empty then.
    pub command: Option<Vec<String>>,
    /// Added by the owner in Apps ("Add custom app"), kept in `custom.json`.
    pub custom: bool,
}

/// One hosted app from `apps.json`.
#[derive(Deserialize)]
struct Listing {
    id: String,
    name: String,
    blurb: String,
    category: String,
    url: String,
    /// `oauth` (registered on the fly) or `none`.
    auth: String,
}

/// The apps ttyl ships with: the seven with their own setup, then the
/// hosted servers listed in `apps.json`.
pub fn catalog() -> Vec<Provider> {
    let mut all = builtin();
    let listed: Vec<Listing> =
        serde_json::from_str(include_str!("apps.json")).expect("apps.json is valid");
    all.extend(listed.into_iter().map(|l| Provider {
        id: l.id,
        name: l.name,
        blurb: l.blurb,
        category: l.category,
        mcp_url: l.url,
        registration: if l.auth == "none" {
            Registration::None
        } else {
            Registration::Dynamic
        },
        auth_metadata: None,
        scopes: None,
        extra_auth_params: vec![],
        send_resource: true,
        endpoints: None,
        rest_api: None,
        command: None,
        custom: false,
    }));
    all
}

fn builtin() -> Vec<Provider> {
    let google = |id: &str, name: &str, blurb: &str, url: &str, scopes: &str| Provider {
        id: id.into(),
        name: name.into(),
        blurb: blurb.into(),
        category: if id == "gmail" { "work" } else { "docs" }.into(),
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
        command: None,
        custom: false,
    };
    vec![
        Provider {
            id: "linear".into(),
            category: "coding".into(),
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
            command: None,
            custom: false,
        },
        Provider {
            id: "github".into(),
            category: "coding".into(),
            name: "GitHub".into(),
            blurb: "Read code and issues, push branches, open and review pull requests".into(),
            mcp_url: "https://api.githubcopilot.com/mcp/".into(),
            registration: Registration::GithubApp,
            auth_metadata: None,
            scopes: None,
            extra_auth_params: vec![],
            send_resource: false,
            endpoints: None,
            rest_api: Some("https://api.github.com".into()),
            command: None,
            custom: false,
        },
        Provider {
            id: "slack".into(),
            category: "work".into(),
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
            // The user scopes ttyl's Slack app declares: reading, searching,
            // posting, files, canvases and reactions. Slack refuses scopes
            // an app doesn't list, so this can't be "whatever the server
            // offers".
            scopes: Some(SLACK_SCOPES.into()),
            extra_auth_params: vec![],
            send_resource: false,
            endpoints: None,
            rest_api: None,
            command: None,
            custom: false,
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
            id: "outlook".into(),
            category: "work".into(),
            name: "Outlook".into(),
            blurb: "Search and read mail, write drafts for you to send, and manage your calendar"
                .into(),
            // Microsoft Graph, which ttyld's own server (`outlook.rs`) calls.
            mcp_url: "https://graph.microsoft.com/v1.0".into(),
            registration: Registration::App {
                app: "microsoft".into(),
                console: "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade"
                    .into(),
            },
            auth_metadata: None,
            scopes: Some(MICROSOFT_SCOPES.into()),
            // Work, school and personal (outlook.com) accounts alike.
            extra_auth_params: vec![("prompt".into(), "select_account".into())],
            send_resource: false,
            endpoints: Some((
                "https://login.microsoftonline.com/common/oauth2/v2.0/authorize".into(),
                "https://login.microsoftonline.com/common/oauth2/v2.0/token".into(),
            )),
            rest_api: None,
            command: None,
            custom: false,
        },
        Provider {
            id: "jira".into(),
            category: "work".into(),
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
            command: None,
            custom: false,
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
    /// The command a session runs to start a local server whose keys are
    /// in the store; `<id> <profile>` is appended (`ttyld mcp`).
    pub launcher: Vec<String>,
    /// The command a session runs for an MCP server ttyld serves itself
    /// (`SERVED`); `<id> <profile>` is appended (`ttyld serve`).
    pub server: Vec<String>,
    /// `0` picks a free port (tests).
    pub callback_port: u16,
    pub providers: Vec<Provider>,
    /// OAuth apps ttyl ships with (`builtin_apps`), by app name. An app the
    /// owner saved wins.
    pub apps: HashMap<String, IntegrationApp>,
    /// The `gh` whose `gh auth token` merges when the profile has no GitHub sign-in.
    pub gh_cli: Option<PathBuf>,
}

/// What ttyld remembers about connections (no secrets).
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
    /// In the `*` scope: the profiles that get it (`None`: every profile).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    only: Option<Vec<String>>,
    /// `false` when the owner switched it off: the sign-in stays, but no
    /// mate gets the server until it is switched back on.
    #[serde(default = "default_true")]
    enabled: bool,
}

fn default_true() -> bool {
    true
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
    /// For the `*` scope: the profiles that get it.
    only: Option<Vec<String>>,
    stop: Option<oneshot::Sender<()>>,
}

#[derive(Debug, Clone)]
struct AuthServer {
    authorization_endpoint: String,
    token_endpoint: String,
    registration_endpoint: Option<String>,
    scopes_supported: Vec<String>,
    /// The MCP server's own `scopes_supported` (protected resource metadata).
    resource_scopes: Vec<String>,
    /// The server takes an HTTPS URL as the client id and reads ttyl's
    /// metadata from it (OAuth Client ID Metadata Documents), so no
    /// registration is needed.
    metadata_client_ids: bool,
    /// The resource as the MCP server names it in its protected resource
    /// metadata. Servers compare RFC 8707 `resource` exactly, so
    /// `https://mcp.vercel.com/` must not go out as `https://mcp.vercel.com`.
    resource: Option<String>,
}

pub struct Integrations {
    cfg: IntegrationsConfig,
    /// The catalog, then the apps the owner added (`custom.json`).
    providers: Mutex<Vec<Provider>>,
    store: Arc<dyn SecretStore>,
    http: crate::http::Http,
    events: broadcast::Sender<StreamEvent>,
    state: Mutex<StateFile>,
    /// One browser sign-in at a time.
    pending: Mutex<Option<Pending>>,
    /// Last failed sign-in per (profile, id).
    errors: Mutex<HashMap<(String, String), String>>,
    refresh: tokio::sync::Mutex<()>,
    /// Providers that refused ttyl's client metadata URL: they get a
    /// registered client from then on (until ttyld restarts).
    no_metadata_client: Mutex<std::collections::HashSet<String>>,
    /// The owner's GitHub App sign-in, for `Registration::GithubApp`.
    github: std::sync::OnceLock<Arc<crate::github::Github>>,
    /// Scopes waiting on a GitHub device sign-in: (scope, only).
    github_waiting: Mutex<Vec<(String, Option<Vec<String>>)>>,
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

/// The client for provider APIs; built off the startup path (see `http.rs`).
fn client() -> reqwest::Client {
    let mut http = reqwest::Client::builder()
        .user_agent("ttyl")
        .timeout(Duration::from_secs(20));
    if cfg!(test) {
        http = http.no_proxy();
    }
    http.build().expect("http client")
}

impl Integrations {
    pub fn new(
        cfg: IntegrationsConfig,
        store: Arc<dyn SecretStore>,
        events: broadcast::Sender<StreamEvent>,
    ) -> Arc<Self> {
        let state = std::fs::read_to_string(cfg.data_dir.join("integrations/state.json"))
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
        let mut providers = cfg.providers.clone();
        providers.extend(custom::load(&cfg.data_dir.join("integrations")));
        Arc::new(Self {
            providers: Mutex::new(providers),
            cfg,
            store,
            http: crate::http::Http::warming(client),
            events,
            state: Mutex::new(state),
            pending: Mutex::new(None),
            errors: Mutex::new(HashMap::new()),
            refresh: tokio::sync::Mutex::new(()),
            no_metadata_client: Mutex::new(Default::default()),
            github: std::sync::OnceLock::new(),
            github_waiting: Mutex::new(Vec::new()),
        })
    }

    /// Hands over the owner's GitHub sign-in, which the GitHub
    /// integration uses instead of an OAuth app of its own.
    pub fn set_github(&self, github: Arc<crate::github::Github>) {
        let _ = self.github.set(github);
    }

    fn github(&self) -> Result<&Arc<crate::github::Github>> {
        self.github
            .get()
            .ok_or_else(|| CoreError::NotFound("GitHub sign-in isn't set up in ttyld".into()))
    }

    fn github_waits(&self, scope: &str) -> bool {
        self.github_waiting
            .lock()
            .unwrap()
            .iter()
            .any(|(s, _)| s == scope)
    }

    fn dir(&self) -> PathBuf {
        self.cfg.data_dir.join("integrations")
    }

    /// The MCP config fragment a mate in `profile` gets: one HTTP server
    /// per connected integration. Read by `Core::prepare_launch`.
    pub fn fragment_path(data_dir: &std::path::Path, profile: &str) -> PathBuf {
        data_dir
            .join("integrations")
            .join(format!("{profile}.mcp.json"))
    }

    fn provider(&self, id: &str) -> Result<Provider> {
        self.providers
            .lock()
            .unwrap()
            .iter()
            .find(|p| p.id == id)
            .cloned()
            .ok_or_else(|| CoreError::NotFound(format!("no integration named `{id}`")))
    }

    fn check_profile(&self, profile: &str) -> Result<()> {
        if profile == SHARED
            || valid_profile_name(profile) && self.cfg.profiles_dir.join(profile).is_dir()
        {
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

    /// The profiles that exist now.
    fn profile_names(&self) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(&self.cfg.profiles_dir)
            .map(|rd| {
                rd.flatten()
                    .filter(|e| e.path().is_dir())
                    .filter_map(|e| e.file_name().into_string().ok())
                    .filter(|n| valid_profile_name(n))
                    .collect()
            })
            .unwrap_or_default();
        names.sort();
        names
    }

    /// The scope whose connection `profile` uses for `id`: its own, or the
    /// shared one when it has none and the shared one includes it.
    fn scope_for(state: &StateFile, id: &str, profile: &str) -> Option<String> {
        if state
            .profiles
            .get(profile)
            .is_some_and(|m| m.contains_key(id))
        {
            return Some(profile.to_owned());
        }
        if profile == SHARED {
            return None;
        }
        let e = state.profiles.get(SHARED).and_then(|m| m.get(id))?;
        match &e.only {
            Some(list) if !list.iter().any(|p| p == profile) => None,
            _ => Some(SHARED.to_owned()),
        }
    }

    /// Rewrites the profile's MCP fragment from the state: its own
    /// connections and the shared ones that include it. A change to the
    /// shared scope rewrites every profile's.
    fn write_fragment(&self, state: &StateFile, profile: &str) -> Result<()> {
        if profile == SHARED {
            for name in self.profile_names() {
                self.write_fragment(state, &name)?;
            }
            return Ok(());
        }
        let mut servers = serde_json::Map::new();
        let ids: std::collections::BTreeSet<&String> = [profile, SHARED]
            .iter()
            .filter_map(|k| state.profiles.get(*k))
            .flat_map(|m| m.keys())
            .collect();
        for id in ids {
            let Some(scope) = Self::scope_for(state, id, profile) else {
                continue;
            };
            let entry = &state.profiles[&scope][id];
            let Ok(p) = self.provider(id) else { continue };
            if entry.expired.is_some() || !entry.enabled {
                continue;
            }
            if let Some(cmd) = &p.command {
                // A local server. With keys, ttyld starts it so they never
                // reach a file.
                let words: Vec<String> = if p.registration == Registration::Key {
                    self.cfg
                        .launcher
                        .iter()
                        .cloned()
                        .chain([id.clone(), scope.clone()])
                        .collect()
                } else {
                    cmd.clone()
                };
                let Some((program, args)) = words.split_first() else {
                    continue;
                };
                servers.insert(
                    id.clone(),
                    json!({ "type": "stdio", "command": program, "args": args }),
                );
                continue;
            }
            if p.registration == Registration::None {
                servers.insert(id.clone(), json!({ "type": "http", "url": p.mcp_url }));
                continue;
            }
            if SERVED.contains(&id.as_str()) {
                // ttyld's own server, which asks ttyld for a fresh token
                // before each call, so the token never reaches a file.
                let words: Vec<String> = self
                    .cfg
                    .server
                    .iter()
                    .cloned()
                    .chain([id.clone(), scope.clone()])
                    .collect();
                if let Some((program, args)) = words.split_first() {
                    servers.insert(
                        id.clone(),
                        json!({ "type": "stdio", "command": program, "args": args }),
                    );
                }
                continue;
            }
            let helper = self
                .cfg
                .helper
                .iter()
                .map(|w| shell_quote(w))
                .chain([shell_quote(id), shell_quote(&scope)])
                .collect::<Vec<_>>()
                .join(" ");
            servers.insert(
                id.clone(),
                json!({ "type": "http", "url": p.mcp_url, "headersHelper": helper }),
            );
        }
        let text = serde_json::to_string_pretty(&json!({ "mcpServers": servers }))
            .map_err(anyhow::Error::from)?;
        write_private(&Self::fragment_path(&self.cfg.data_dir, profile), &text)?;
        Ok(())
    }

    fn view(&self, p: &Provider, profile: &str) -> IntegrationView {
        let state = self.state.lock().unwrap();
        let github_app = p.registration == Registration::GithubApp;
        let busy = |scope: &str| {
            (github_app && self.github_waits(scope))
                || self
                    .pending
                    .lock()
                    .unwrap()
                    .as_ref()
                    .is_some_and(|x| x.provider == p.id && x.profile == scope)
                || self
                    .errors
                    .lock()
                    .unwrap()
                    .contains_key(&(scope.to_owned(), p.id.clone()))
        };
        // A profile shows the shared connection unless it is busy with its own.
        let scope = match Self::scope_for(&state, &p.id, profile) {
            Some(s) if s == SHARED && busy(profile) => profile.to_owned(),
            Some(s) => s,
            None => profile.to_owned(),
        };
        let entry = state.profiles.get(&scope).and_then(|m| m.get(&p.id));
        let connecting = (github_app && self.github_waits(&scope))
            || self
                .pending
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|x| x.provider == p.id && x.profile == scope);
        // A GitHub connection lives on the owner's GitHub sign-in: signed
        // out (or an OAuth-app connection from before) means sign in again.
        let github = if github_app { self.github.get() } else { None };
        let github_gone = github_app && github.is_none_or(|g| !g.signed_in());
        let error = self
            .errors
            .lock()
            .unwrap()
            .get(&(scope.clone(), p.id.clone()))
            .cloned();
        let (state_, note) = match (connecting, entry, error) {
            (true, _, _) => (IntegrationState::Connecting, None),
            (_, Some(e), _) if e.expired.is_some() => {
                (IntegrationState::Expired, e.expired.clone())
            }
            (_, Some(_), _) if github_gone => (
                IntegrationState::Expired,
                Some("Sign in to GitHub again to give mates the ttyl GitHub App.".into()),
            ),
            (_, Some(_), _) => (IntegrationState::Connected, None),
            (_, None, Some(err)) => (IntegrationState::Error, Some(err)),
            (_, None, None) => (IntegrationState::Disconnected, None),
        };
        let (needs_app, console, sign_in) = match &p.registration {
            Registration::Dynamic => (false, None, "browser"),
            Registration::None => (false, None, "none"),
            Registration::Key => (false, None, "key"),
            Registration::GithubApp => (false, None, "github_app"),
            Registration::App { app, console } => (
                !state.apps.contains(app) && !self.cfg.apps.contains_key(app),
                Some(console.clone()),
                "app",
            ),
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
            category: p.category.clone(),
            sign_in: sign_in.into(),
            shared: scope == SHARED && profile != SHARED,
            profiles: entry.and_then(|e| e.only.clone()),
            custom: p.custom,
            address: p.custom.then(|| custom::address(p)),
            install_url: github.and_then(|g| g.install_link()),
            enabled: entry.is_none_or(|e| e.enabled),
        }
    }

    /// Sends the view to the app. A change in the shared scope reaches
    /// every profile's list too.
    fn emit(&self, id: &str, profile: &str) {
        if let Ok(p) = self.provider(id) {
            let _ = self.events.send(StreamEvent::Integration {
                integration: self.view(&p, profile),
            });
            if profile == SHARED {
                for name in self.profile_names() {
                    let _ = self.events.send(StreamEvent::Integration {
                        integration: self.view(&p, &name),
                    });
                }
            }
        }
    }

    pub fn list(&self, profile: &str) -> Result<Vec<IntegrationView>> {
        self.check_profile(profile)?;
        let providers = self.providers.lock().unwrap().clone();
        Ok(providers.iter().map(|p| self.view(p, profile)).collect())
    }

    /// Names of integrations a profile's mates get: its own and the
    /// shared ones that include it, unless switched off.
    pub fn connected(&self, profile: &str) -> Vec<String> {
        let state = self.state.lock().unwrap();
        let mut ids: Vec<String> = [profile, SHARED]
            .iter()
            .filter_map(|k| state.profiles.get(*k))
            .flat_map(|m| m.keys().cloned())
            .filter(|id| {
                Self::scope_for(&state, id, profile)
                    .is_some_and(|scope| state.profiles[&scope][id].enabled)
            })
            .collect();
        ids.sort();
        ids.dedup();
        ids
    }

    /// Checks a list of profiles for the shared scope.
    fn check_only(&self, only: &Option<Vec<String>>) -> Result<Option<Vec<String>>> {
        let Some(list) = only else { return Ok(None) };
        if list.is_empty() {
            return Err(CoreError::BadRequest(
                "pick at least one profile, or every profile".into(),
            ));
        }
        let mut list = list.clone();
        list.sort();
        list.dedup();
        for p in &list {
            if p == SHARED {
                return Err(CoreError::BadRequest("`*` isn't a profile".into()));
            }
            self.check_profile(p)?;
        }
        Ok(Some(list))
    }

    /// Changes which profiles get a shared connection.
    pub fn set_profiles(&self, id: &str, only: Option<Vec<String>>) -> Result<IntegrationView> {
        let p = self.provider(id)?.clone();
        let only = self.check_only(&only)?;
        {
            let mut state = self.state.lock().unwrap();
            let entry = state
                .profiles
                .get_mut(SHARED)
                .and_then(|m| m.get_mut(id))
                .ok_or_else(|| {
                    CoreError::NotFound(format!("{} isn't connected for every profile", p.name))
                })?;
            entry.only = only;
            self.save_state(&state)?;
            self.write_fragment(&state, SHARED)?;
        }
        self.emit(id, SHARED);
        Ok(self.view(&p, SHARED))
    }

    /// Switches the connection `profile` uses for `id` off for its mates,
    /// or back on: its own, or the shared one it gets (which switches it
    /// for every profile that shares it). The sign-in stays in the store;
    /// only the MCP fragments change.
    pub fn set_enabled(&self, id: &str, profile: &str, enabled: bool) -> Result<IntegrationView> {
        let p = self.provider(id)?.clone();
        self.check_profile(profile)?;
        let scope = {
            let mut state = self.state.lock().unwrap();
            let scope = Self::scope_for(&state, id, profile)
                .ok_or_else(|| CoreError::NotFound(format!("{} isn't connected", p.name)))?;
            let entry = state
                .profiles
                .get_mut(&scope)
                .and_then(|m| m.get_mut(id))
                .expect("scope_for found it");
            if entry.enabled == enabled {
                drop(state);
                return Ok(self.view(&p, profile));
            }
            entry.enabled = enabled;
            self.save_state(&state)?;
            self.write_fragment(&state, &scope)?;
            scope
        };
        self.emit(id, &scope);
        Ok(self.view(&p, profile))
    }

    /// Saves the owner's OAuth app for a provider without dynamic
    /// registration. Returns the integrations that use it, in `default`.
    pub fn set_app(&self, id: &str, app: IntegrationApp) -> Result<Vec<IntegrationView>> {
        let p = self.provider(id)?.clone();
        let Registration::App { app: name, .. } = &p.registration else {
            return Err(CoreError::BadRequest(format!(
                "{} registers ttyl by itself; there's no app to set",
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
            .providers
            .lock()
            .unwrap()
            .iter()
            .filter(|q| matches!(&q.registration, Registration::App { app, .. } if app == name))
            .map(|q| q.id.clone())
            .collect();
        for q in &sharing {
            self.emit(q, SHARED);
        }
        Ok(sharing
            .iter()
            .filter_map(|q| self.provider(q).ok())
            .map(|q| self.view(&q, "default"))
            .collect())
    }

    /// Starts a browser sign-in. Returns the URL to open; the result comes
    /// back as an `integration` event once the browser hits the callback.
    /// `only` picks the profiles for the `*` scope (`None`: every one).
    pub async fn connect(
        self: &Arc<Self>,
        id: &str,
        profile: &str,
        only: Option<Vec<String>>,
    ) -> Result<ConnectStarted> {
        let p = self.provider(id)?.clone();
        self.check_profile(profile)?;
        if profile != SHARED && only.is_some() {
            return Err(CoreError::BadRequest(
                "profiles go with profile `*` only".into(),
            ));
        }
        let only = self.check_only(&only)?;
        if p.registration == Registration::Key
            && self.store.get(&token_account(profile, id))?.is_none()
        {
            return Err(CoreError::BadRequest(format!(
                "{} has no key saved here: remove it and add it again with its key",
                p.name
            )));
        }
        if p.registration == Registration::GithubApp {
            return self.connect_github(&p, profile, only).await;
        }
        if matches!(p.registration, Registration::None | Registration::Key) {
            self.save_entry(profile, id, only)?;
            self.emit(id, profile);
            return Ok(ConnectStarted {
                auth_url: String::new(),
                done: true,
                user_code: None,
            });
        }
        let app: Option<IntegrationApp> = match &p.registration {
            Registration::Dynamic
            | Registration::None
            | Registration::Key
            | Registration::GithubApp => None,
            Registration::App { app, console } => match self.store.get(&app_account(app))? {
                Some(raw) => Some(serde_json::from_str(&raw).map_err(anyhow::Error::from)?),
                None => Some(self.cfg.apps.get(app).cloned().ok_or_else(|| {
                    CoreError::BadRequest(format!(
                        "{} needs an OAuth app first: create one at {console}, then save its \
                         client id and secret in Apps",
                        p.name
                    ))
                })?),
            },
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

        let result = self
            .begin(&p, profile, app, &redirect)
            .await
            .map(|(url, pending)| (url, Pending { only, ..pending }));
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
        Ok(ConnectStarted {
            auth_url,
            done: false,
            user_code: None,
        })
    }

    /// GitHub through the ttyl GitHub App: connected at once when the
    /// owner is signed in, otherwise a device sign-in whose code comes back
    /// here; the connection is made when GitHub says yes.
    async fn connect_github(
        self: &Arc<Self>,
        p: &Provider,
        profile: &str,
        only: Option<Vec<String>>,
    ) -> Result<ConnectStarted> {
        let gh = Arc::clone(self.github()?);
        if gh.signed_in() {
            self.save_entry(profile, &p.id, only)?;
            self.emit(&p.id, profile);
            return Ok(ConnectStarted {
                auth_url: String::new(),
                done: true,
                user_code: None,
            });
        }
        // Listen before starting, so the answer can't slip past.
        let rx = self.events.subscribe();
        let device = match gh.view().pending {
            Some(d) => d,
            None => match gh.login().await {
                Ok(v) => v
                    .pending
                    .ok_or_else(|| CoreError::Conflict("GitHub sent no sign-in code".into()))?,
                Err(e) => {
                    self.fail(&p.id, profile, &e.to_string());
                    return Err(e);
                }
            },
        };
        let first = {
            let mut w = self.github_waiting.lock().unwrap();
            let first = w.is_empty();
            w.retain(|(s, _)| s != profile);
            w.push((profile.to_owned(), only));
            first
        };
        self.errors
            .lock()
            .unwrap()
            .remove(&(profile.to_owned(), p.id.clone()));
        self.emit(&p.id, profile);
        if first {
            let me = Arc::clone(self);
            let id = p.id.clone();
            tokio::spawn(async move { me.await_github(id, rx).await });
        }
        Ok(ConnectStarted {
            auth_url: device.verification_uri,
            done: false,
            user_code: Some(device.user_code),
        })
    }

    /// Waits for the owner's GitHub device sign-in to finish, then
    /// connects (or fails) every scope that asked for it.
    async fn await_github(&self, id: String, mut rx: broadcast::Receiver<StreamEvent>) {
        let outcome = tokio::time::timeout(SIGN_IN_TIMEOUT + Duration::from_secs(300), async {
            loop {
                if self.github_waiting.lock().unwrap().is_empty() {
                    return None;
                }
                match rx.recv().await {
                    Ok(StreamEvent::Github { github }) if github.signed_in => return Some(Ok(())),
                    Ok(StreamEvent::Github { github }) if github.pending.is_none() => {
                        return Some(Err(github
                            .error
                            .unwrap_or_else(|| "the GitHub sign-in was cancelled".into())))
                    }
                    Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => return None,
                }
            }
        })
        .await
        .unwrap_or_else(|_| Some(Err("the GitHub sign-in wasn't finished in time".into())));
        let waiting = std::mem::take(&mut *self.github_waiting.lock().unwrap());
        for (scope, only) in waiting {
            match &outcome {
                Some(Ok(())) => {
                    if let Err(e) = self.save_entry(&scope, &id, only) {
                        self.fail(&id, &scope, &e.to_string());
                        continue;
                    }
                    self.emit(&id, &scope);
                }
                Some(Err(why)) => self.fail(&id, &scope, why),
                None => self.emit(&id, &scope),
            }
        }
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
        let scope = match (&p.scopes, &p.registration) {
            (Some(s), _) => Some(s.split_whitespace().collect::<Vec<_>>().join(" ")),
            (None, Registration::App { .. }) if !server.scopes_supported.is_empty() => {
                Some(server.scopes_supported.join(" "))
            }
            (None, _) => dynamic_scopes(&server.resource_scopes, &server.scopes_supported),
        };
        let (client_id, client_secret) = match app {
            Some(a) => (a.client_id, a.client_secret),
            // The metadata document lists the fixed callback only.
            None if server.metadata_client_ids
                && redirect_listed(redirect)
                && !self.no_metadata_client.lock().unwrap().contains(&p.id) =>
            {
                (CLIENT_METADATA_URL.to_owned(), None)
            }
            None => self
                .register(p, &server, redirect, scope.as_deref())
                .await
                .map_err(|e| {
                    CoreError::Conflict(format!("{} refused to register ttyl: {e:#}", p.name))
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
        if let Some(scope) = scope {
            params.push(("scope".into(), scope));
        }
        let resource = p
            .send_resource
            .then(|| server.resource.clone().unwrap_or_else(|| p.mcp_url.clone()));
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
                only: None,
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
                resource_scopes: vec![],
                metadata_client_ids: false,
                resource: None,
            });
        }
        let mut resource = None;
        let mut resource_scopes = vec![];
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
                resource = prm
                    .as_ref()
                    .and_then(|v| v["resource"].as_str())
                    .filter(|r| same_resource(r, &p.mcp_url))
                    .map(str::to_owned);
                resource_scopes = prm
                    .as_ref()
                    .and_then(|v| v["scopes_supported"].as_array())
                    .map(|a| {
                        a.iter()
                            .filter_map(|v| v.as_str().map(str::to_owned))
                            .collect()
                    })
                    .unwrap_or_default();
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
            resource_scopes,
            metadata_client_ids: meta["client_id_metadata_document_supported"] == json!(true),
            resource,
        })
    }

    /// Dynamic client registration (RFC 7591) as a public client.
    async fn register(
        &self,
        p: &Provider,
        server: &AuthServer,
        redirect: &str,
        scope: Option<&str>,
    ) -> anyhow::Result<(String, Option<String>)> {
        let endpoint = server
            .registration_endpoint
            .as_deref()
            .ok_or_else(|| anyhow::anyhow!("{} doesn't offer client registration", p.name))?;
        let mut body = json!({
            "client_name": "ttyl",
            "client_uri": "https://www.ttyl.sh",
            "redirect_uris": [redirect],
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "none",
        });
        if let Some(scope) = scope {
            body["scope"] = json!(scope);
        }
        let res = self.http.post(endpoint).json(&body).send().await?;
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
            return Err("This sign-in link is stale. Start again from ttyl.".into());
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
            (_, err) => {
                let why = q
                    .error_description
                    .or(err)
                    .unwrap_or_else(|| "no code".into());
                if pending.client_id == CLIENT_METADATA_URL {
                    // Try a registered client next time.
                    self.no_metadata_client
                        .lock()
                        .unwrap()
                        .insert(pending.provider.clone());
                    Err(anyhow::anyhow!(
                        "{name} said no: {why}. Connect again and ttyl will register itself another way."
                    ))
                } else {
                    Err(anyhow::anyhow!("{name} said no: {why}"))
                }
            }
        };
        match result {
            Ok(grant) => {
                let saved = self.save_grant(
                    &pending.profile,
                    &pending.provider,
                    &grant,
                    pending.only.clone(),
                );
                if let Err(e) = saved {
                    self.fail(&pending.provider, &pending.profile, &e.to_string());
                    return Err(format!("Couldn't save the sign-in: {e}"));
                }
                self.emit(&pending.provider, &pending.profile);
                Ok(if pending.profile == SHARED {
                    format!("{name} is connected for your mates. You can close this tab.")
                } else {
                    format!(
                        "{name} is connected to the {} profile. You can close this tab.",
                        pending.profile
                    )
                })
            }
            Err(e) => {
                let why = format!("{e:#}");
                self.fail(&pending.provider, &pending.profile, &why);
                Err(why)
            }
        }
    }

    fn save_grant(
        &self,
        profile: &str,
        id: &str,
        grant: &Grant,
        only: Option<Vec<String>>,
    ) -> Result<()> {
        let value = serde_json::to_string(grant).map_err(anyhow::Error::from)?;
        self.store.set(&token_account(profile, id), &value)?;
        self.save_entry(profile, id, only)
    }

    fn save_entry(&self, profile: &str, id: &str, only: Option<Vec<String>>) -> Result<()> {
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
                    only,
                    enabled: true,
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
        if p.registration == Registration::GithubApp {
            let none_left = {
                let mut w = self.github_waiting.lock().unwrap();
                let before = w.len();
                w.retain(|(s, _)| s != profile);
                before > 0 && w.is_empty()
            };
            if none_left {
                if let Some(gh) = self.github.get() {
                    gh.cancel_login();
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

    /// Drops every connection of a profile that is being removed, and
    /// takes it off the shared connections' lists.
    pub fn forget_profile(&self, profile: &str) {
        let mut state = self.state.lock().unwrap();
        let ids: Vec<String> = state
            .profiles
            .get(profile)
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default();
        for id in &ids {
            let _ = self.store.delete(&token_account(profile, id));
        }
        state.profiles.remove(profile);
        if let Some(shared) = state.profiles.get_mut(SHARED) {
            for e in shared.values_mut() {
                if let Some(list) = &mut e.only {
                    list.retain(|p| p != profile);
                }
            }
        }
        let _ = self.save_state(&state);
        let _ = std::fs::remove_file(Self::fragment_path(&self.cfg.data_dir, profile));
    }

    /// The headers a session sends to the integration's MCP server,
    /// refreshing the access token when it is about to expire.
    pub async fn headers(&self, id: &str, profile: &str) -> Result<serde_json::Map<String, Value>> {
        let p = self.provider(id)?;
        self.check_profile(profile)?;
        if p.registration == Registration::None {
            return Ok(serde_json::Map::new());
        }
        if p.registration == Registration::Key {
            return Ok(self
                .key(id, profile)?
                .headers
                .into_iter()
                .map(|(k, v)| (k, Value::String(v)))
                .collect());
        }
        if p.registration == Registration::GithubApp {
            let connected = {
                let state = self.state.lock().unwrap();
                Self::scope_for(&state, id, profile).is_some()
            };
            if !connected {
                return Err(CoreError::NotFound(format!(
                    "{id} isn't connected in the {profile} profile"
                )));
            }
            let token = self.github()?.access_token().await?;
            let mut map = serde_json::Map::new();
            map.insert(
                "Authorization".into(),
                Value::String(format!("Bearer {token}")),
            );
            return Ok(map);
        }
        // A profile without its own sign-in uses the shared one.
        let requested = profile;
        let scope = {
            let state = self.state.lock().unwrap();
            Self::scope_for(&state, id, profile).unwrap_or_else(|| profile.to_owned())
        };
        let profile = scope.as_str();
        let _guard = self.refresh.lock().await;
        let account = token_account(profile, id);
        let raw = self.store.get(&account)?.ok_or_else(|| {
            CoreError::NotFound(format!("{id} isn't connected in the {requested} profile"))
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

    /// Merges a pull request by `method` (the merge card's pick, a merge
    /// commit by default) with the profile's GitHub sign-in, or
    /// `gh`'s when the profile has none, and returns the merge commit. Only
    /// ever called for a merge card the owner said yes to.
    pub async fn github_merge(
        &self,
        profile: &str,
        repo: &str,
        number: u64,
        method: ttyl_api::api::MergeMethod,
    ) -> anyhow::Result<String> {
        let api = self
            .provider("github")
            .ok()
            .and_then(|p| p.rest_api.clone())
            .ok_or_else(|| anyhow::anyhow!("GitHub isn't available in this build"))?;
        let auth = match self.headers("github", profile).await {
            Ok(headers) => headers
                .get("Authorization")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_owned(),
            // A sign-in that exists but fails is the owner's to fix in Apps.
            Err(CoreError::NotFound(_)) => self.gh_cli_auth().await.ok_or_else(|| {
                anyhow::anyhow!(
                    "connect GitHub for the {profile} profile (Manage, Apps), or sign in with gh auth login"
                )
            })?,
            Err(other) => anyhow::bail!("{other}"),
        };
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
        let res = self
            .http
            .put(format!("{url}/merge"))
            .header(reqwest::header::AUTHORIZATION, &auth)
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
            .json(&json!({ "merge_method": method.as_str() }))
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

    async fn gh_cli_auth(&self) -> Option<String> {
        let gh = self.cfg.gh_cli.as_ref()?;
        let out = tokio::time::timeout(
            Duration::from_secs(10),
            tokio::process::Command::new(gh)
                .args(["auth", "token"])
                .kill_on_drop(true)
                .output(),
        )
        .await
        .ok()?
        .ok()?;
        let token = String::from_utf8_lossy(&out.stdout);
        let token = token.trim();
        (out.status.success() && !token.is_empty()).then(|| format!("Bearer {token}"))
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
        "<!doctype html><meta charset=utf-8><title>ttyl · {title}</title>\
         <body style=\"font:15px -apple-system,system-ui,sans-serif;margin:15vh auto;\
         max-width:28em;text-align:center;color:#222\"><h2>{title}</h2><p>{}</p></body>",
        escape_html(&body)
    ))
}

mod custom;
#[cfg(test)]
mod tests;
