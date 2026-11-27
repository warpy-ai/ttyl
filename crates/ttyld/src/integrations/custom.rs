//! Apps the owner adds in Apps ("Add custom app"): any MCP server that isn't
//! in the catalog, by its address or by the command that starts it
//! (docs/SPEC.md, "Integrations").
//!
//! What the app is lives in `integrations/custom.json`. A key the owner
//! pastes (a header for a remote server, environment variables for a
//! command) goes to the store under the connection's account, never to a
//! file: a remote server gets it through the `headersHelper`, and a command
//! with keys is started by `ttyld mcp`, which asks ttyld for them.

use std::collections::BTreeMap;
use std::path::Path;

use ttyl_api::api::{AddCustomApp, McpLaunch};

use super::*;

/// Apps one owner can add.
pub const MAX_CUSTOM: usize = 50;
const MAX_KEYS: usize = 20;
const MAX_ARGS: usize = 64;
const FILE: &str = "custom.json";

/// One added app as `custom.json` keeps it (no secrets).
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Saved {
    id: String,
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    command: Option<Vec<String>>,
    /// `browser`, `none` or `key`.
    sign_in: String,
}

/// The keys of an added app, in the store.
#[derive(Debug, Default, Serialize, Deserialize)]
pub(super) struct KeySecret {
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

fn host_of(url: &str) -> String {
    Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_owned))
        .unwrap_or_else(|| url.to_owned())
}

fn to_provider(s: &Saved) -> Provider {
    let blurb = match (&s.url, &s.command) {
        (Some(url), _) => format!("Your server at {}", host_of(url)),
        (None, Some(cmd)) => format!(
            "Runs `{}` on this Mac",
            cmd.first().map(String::as_str).unwrap_or("?")
        ),
        (None, None) => "Your server".into(),
    };
    Provider {
        id: s.id.clone(),
        name: s.name.clone(),
        blurb,
        category: "custom".into(),
        mcp_url: s.url.clone().unwrap_or_default(),
        registration: match s.sign_in.as_str() {
            "browser" => Registration::Dynamic,
            "key" => Registration::Key,
            _ => Registration::None,
        },
        auth_metadata: None,
        scopes: None,
        extra_auth_params: vec![],
        send_resource: true,
        endpoints: None,
        rest_api: None,
        command: s.command.clone(),
        custom: true,
    }
}

fn to_saved(p: &Provider) -> Saved {
    Saved {
        id: p.id.clone(),
        name: p.name.clone(),
        url: (!p.mcp_url.is_empty()).then(|| p.mcp_url.clone()),
        command: p.command.clone(),
        sign_in: match p.registration {
            Registration::Dynamic | Registration::App { .. } | Registration::GithubApp => "browser",
            Registration::Key => "key",
            Registration::None => "none",
        }
        .into(),
    }
}

/// The apps the owner added, from `dir/custom.json`.
pub(super) fn load(dir: &Path) -> Vec<Provider> {
    std::fs::read_to_string(dir.join(FILE))
        .ok()
        .and_then(|t| serde_json::from_str::<Vec<Saved>>(&t).ok())
        .unwrap_or_default()
        .iter()
        .map(to_provider)
        .collect()
}

/// What the sheet shows for an added app: its address, or its command.
pub(super) fn address(p: &Provider) -> String {
    match &p.command {
        Some(cmd) => cmd
            .iter()
            .map(|w| shell_quote(w))
            .collect::<Vec<_>>()
            .join(" "),
        None => p.mcp_url.clone(),
    }
}

/// `My Notes!` -> `my-notes`.
fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let out = out.trim_end_matches('-');
    let out: String = out.chars().take(32).collect();
    let out = out.trim_end_matches('-').to_owned();
    if out.is_empty() {
        "app".into()
    } else {
        out
    }
}

fn bad(why: impl Into<String>) -> CoreError {
    CoreError::BadRequest(why.into())
}

/// A remote server's address: `https`, or `http` on this Mac only.
fn check_url(raw: &str) -> Result<String> {
    let url = Url::parse(raw.trim()).map_err(|_| bad(format!("`{raw}` isn't an address")))?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    match url.scheme() {
        "https" => {}
        "http" if local => {}
        "http" => return Err(bad("use an https address (http works only on this Mac)")),
        _ => return Err(bad("the address starts with https://")),
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(bad("put the key under Headers, not in the address"));
    }
    if url.host_str().is_none() {
        return Err(bad(format!("`{raw}` has no host")));
    }
    Ok(url.to_string())
}

fn check_keys(
    what: &str,
    keys: &BTreeMap<String, String>,
    valid: fn(&str) -> bool,
) -> Result<BTreeMap<String, String>> {
    if keys.len() > MAX_KEYS {
        return Err(bad(format!("up to {MAX_KEYS} {what}")));
    }
    let mut out = BTreeMap::new();
    for (k, v) in keys {
        let (k, v) = (k.trim(), v.trim());
        if !valid(k) {
            return Err(bad(format!("`{k}` isn't a valid {what} name")));
        }
        if v.is_empty() {
            return Err(bad(format!("{k} has no value")));
        }
        if v.contains(['\r', '\n', '\0']) {
            return Err(bad(format!("{k}'s value is more than one line")));
        }
        out.insert(k.to_owned(), v.to_owned());
    }
    Ok(out)
}

fn header_name(k: &str) -> bool {
    !k.is_empty()
        && k.len() <= 64
        && k.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn env_name(k: &str) -> bool {
    !k.is_empty()
        && k.len() <= 64
        && k.chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

impl Integrations {
    fn save_custom(&self, providers: &[Provider]) -> Result<()> {
        let saved: Vec<Saved> = providers
            .iter()
            .filter(|p| p.custom)
            .map(to_saved)
            .collect();
        let text = serde_json::to_string_pretty(&saved).map_err(anyhow::Error::from)?;
        write_private(&self.dir().join(FILE), &text)?;
        Ok(())
    }

    /// Asks a remote server whether it wants a sign-in: an MCP
    /// `initialize` answered with 401 does.
    async fn probe(&self, url: &str) -> Result<&'static str> {
        let res = self
            .http
            .post(url)
            .header("Accept", "application/json, text/event-stream")
            .json(&json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-06-18",
                    "capabilities": {},
                    "clientInfo": { "name": "ttyl", "version": env!("CARGO_PKG_VERSION") },
                },
            }))
            .send()
            .await
            .map_err(|e| bad(format!("can't reach {}: {e}", host_of(url))))?;
        match res.status().as_u16() {
            401 => Ok("browser"),
            403 if res.headers().contains_key("www-authenticate") => Ok("browser"),
            404 => Err(bad(format!(
                "nothing answers at {url} (404). Check the address in the app's docs"
            ))),
            s if (200..300).contains(&s) => Ok("none"),
            s => Err(bad(format!(
                "{} answered {s}. If it wants a key, add it under Headers",
                host_of(url)
            ))),
        }
    }

    /// Adds an app that isn't in the catalog, for every profile or the ones
    /// picked. One that needs a browser sign-in is added but not connected:
    /// connecting it is the usual `connect`.
    pub async fn add_custom(&self, req: AddCustomApp) -> Result<IntegrationView> {
        let name = req.name.trim().to_owned();
        if name.is_empty() || name.chars().count() > 40 || name.chars().any(char::is_control) {
            return Err(bad("give it a name of up to 40 characters"));
        }
        let only = self.check_only(&req.profiles)?;
        let (url, command) = match (
            req.url.as_deref().map(str::trim).filter(|s| !s.is_empty()),
            req.command
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty()),
        ) {
            (Some(_), Some(_)) => return Err(bad("give an address or a command, not both")),
            (None, None) => {
                return Err(bad(
                    "give the server's address or the command that starts it",
                ))
            }
            (Some(u), None) => (Some(check_url(u)?), None),
            (None, Some(c)) => {
                if req.args.len() > MAX_ARGS {
                    return Err(bad(format!("up to {MAX_ARGS} arguments")));
                }
                let words: Vec<String> = std::iter::once(c.to_owned())
                    .chain(req.args.iter().cloned())
                    .collect();
                if words.iter().any(|w| w.contains('\0')) {
                    return Err(bad("the command has a NUL byte"));
                }
                (None, Some(words))
            }
        };
        let headers = check_keys("header", &req.headers, header_name)?;
        let env = check_keys("variable", &req.env, env_name)?;
        if url.is_some() && !env.is_empty() {
            return Err(bad("a server at an address takes headers, not variables"));
        }
        if command.is_some() && !headers.is_empty() {
            return Err(bad("a command takes variables, not headers"));
        }
        let sign_in = if !headers.is_empty() || !env.is_empty() {
            "key"
        } else if command.is_some() {
            "none"
        } else {
            match req.sign_in.as_deref() {
                Some("browser") => "browser",
                Some("none") => "none",
                Some("key") => return Err(bad("add the key under Headers")),
                Some(other) => return Err(bad(format!("`{other}` isn't a way to sign in"))),
                None => self.probe(url.as_deref().unwrap_or_default()).await?,
            }
        };

        let provider = {
            let mut providers = self.providers.lock().unwrap();
            if providers.iter().filter(|p| p.custom).count() >= MAX_CUSTOM {
                return Err(bad(format!("up to {MAX_CUSTOM} apps of your own")));
            }
            if let Some(same) = providers.iter().find(|p| {
                url.as_ref()
                    .is_some_and(|u| p.mcp_url.trim_end_matches('/') == u.trim_end_matches('/'))
                    || command.is_some() && p.command == command
            }) {
                return Err(CoreError::Conflict(if same.custom {
                    format!("you added this server already, as {}", same.name)
                } else {
                    format!("{} is in the list already; connect it there", same.name)
                }));
            }
            let base = slug(&name);
            let mut id = base.clone();
            let mut n = 2;
            while providers.iter().any(|p| p.id == id) {
                id = format!("{base}-{n}");
                n += 1;
            }
            let p = to_provider(&Saved {
                id,
                name,
                url,
                command,
                sign_in: sign_in.into(),
            });
            providers.push(p.clone());
            if let Err(e) = self.save_custom(&providers) {
                providers.pop();
                return Err(e);
            }
            p
        };
        if sign_in == "key" {
            let value =
                serde_json::to_string(&KeySecret { headers, env }).map_err(anyhow::Error::from)?;
            self.store
                .set(&token_account(SHARED, &provider.id), &value)?;
        }
        if sign_in != "browser" {
            self.save_entry(SHARED, &provider.id, only)?;
        }
        self.emit(&provider.id, SHARED);
        Ok(self.view(&provider, SHARED))
    }

    /// Forgets an app the owner added: its connections, keys and listing.
    pub fn remove_custom(&self, id: &str) -> Result<()> {
        let p = self.provider(id)?;
        if !p.custom {
            return Err(bad(format!(
                "{} is part of the list; disconnect it instead",
                p.name
            )));
        }
        {
            let mut pending = self.pending.lock().unwrap();
            if pending.as_ref().is_some_and(|x| x.provider == id) {
                if let Some(stop) = pending.take().and_then(|x| x.stop) {
                    let _ = stop.send(());
                }
            }
        }
        {
            let mut state = self.state.lock().unwrap();
            let scopes: Vec<String> = state
                .profiles
                .iter()
                .filter(|(_, m)| m.contains_key(id))
                .map(|(k, _)| k.clone())
                .collect();
            for scope in &scopes {
                self.store.delete(&token_account(scope, id))?;
                if let Some(m) = state.profiles.get_mut(scope) {
                    m.remove(id);
                    if m.is_empty() {
                        state.profiles.remove(scope);
                    }
                }
            }
            // A key saved before the app was ever connected.
            self.store.delete(&token_account(SHARED, id))?;
            self.save_state(&state)?;
            {
                let mut providers = self.providers.lock().unwrap();
                providers.retain(|q| q.id != id);
                self.save_custom(&providers)?;
            }
            self.write_fragment(&state, SHARED)?;
        }
        self.errors.lock().unwrap().retain(|(_, i), _| i != id);
        let _ = self
            .events
            .send(StreamEvent::IntegrationRemoved { id: id.to_owned() });
        Ok(())
    }

    /// The keys of an added app, for the scope `profile` uses.
    pub(super) fn key(&self, id: &str, profile: &str) -> Result<KeySecret> {
        let scope = {
            let state = self.state.lock().unwrap();
            Self::scope_for(&state, id, profile)
        }
        .ok_or_else(|| {
            CoreError::NotFound(format!("{id} isn't connected in the {profile} profile"))
        })?;
        let raw = self
            .store
            .get(&token_account(&scope, id))?
            .ok_or_else(|| CoreError::NotFound(format!("{id} has no key saved")))?;
        Ok(serde_json::from_str(&raw).map_err(anyhow::Error::from)?)
    }

    /// How `ttyld mcp` starts a local server the owner added with keys.
    pub fn launch(&self, id: &str, profile: &str) -> Result<McpLaunch> {
        let p = self.provider(id)?;
        self.check_profile(profile)?;
        let Some(words) = p.command.clone() else {
            return Err(bad(format!("{} isn't a command", p.name)));
        };
        let env = if p.registration == Registration::Key {
            self.key(id, profile)?.env
        } else {
            BTreeMap::new()
        };
        let (command, args) = words
            .split_first()
            .map(|(c, a)| (c.clone(), a.to_vec()))
            .unwrap_or_default();
        Ok(McpLaunch { command, args, env })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs() {
        assert_eq!(slug("My Notes!"), "my-notes");
        assert_eq!(slug("  --  "), "app");
        assert_eq!(slug("Ünïcode Server 2"), "n-code-server-2");
    }

    #[test]
    fn addresses() {
        assert!(check_url("https://mcp.example.com/mcp").is_ok());
        assert!(check_url("http://localhost:3000/mcp").is_ok());
        assert!(check_url("http://example.com/mcp").is_err());
        assert!(check_url("https://me:pw@example.com/mcp").is_err());
        assert!(check_url("ftp://example.com").is_err());
        assert!(check_url("example.com").is_err());
    }
}
