//! Plugins (docs/SPEC.md, "Plugins"): Claude Code plugins the owner adds to
//! ttyl once, which every mate in every workspace then loads. A plugin
//! brings slash commands, skills, subagents, hooks and MCP servers, in
//! Claude Code's own plugin layout, so plugins made for Claude Code work
//! as they are.
//!
//! Each plugin is copied into `<data>/plugins/<name>/`, so it keeps working
//! when the folder or download it came from goes away. `<data>/plugins.json`
//! lists them; the SDK worker reads that file before each turn and starts a
//! fresh session (resuming the conversation) when the list changed.

use std::process::Command;

use super::*;
use ttyl_api::api::{AddPlugin, PluginCommand, PluginCommandKind, PluginView};

/// Plugins ttyl holds at once.
pub const MAX_PLUGINS: usize = 32;
/// The largest plugin copied in, in bytes.
pub const MAX_PLUGIN_BYTES: u64 = 200 * 1024 * 1024;
const MAX_NAME: usize = 64;

/// One entry in `plugins.json`.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Entry {
    pub name: String,
    pub path: PathBuf,
    pub source: String,
    pub installed_at: i64,
    /// `false` when the owner switched it off: it stays in ttyl, but no
    /// session loads it. Lists from before the switch existed have none.
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
struct List {
    #[serde(default)]
    plugins: Vec<Entry>,
}

pub(crate) fn list_path(data_dir: &Path) -> PathBuf {
    data_dir.join("plugins.json")
}

fn store_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("plugins")
}

/// The plugins ttyl holds, switched on or off, in the order they were added.
pub(crate) fn load(data_dir: &Path) -> Vec<Entry> {
    std::fs::read_to_string(list_path(data_dir))
        .ok()
        .and_then(|t| serde_json::from_str::<List>(&t).ok())
        .map(|l| l.plugins)
        .unwrap_or_default()
        .into_iter()
        .filter(|e| e.path.is_dir())
        .collect()
}

fn save(data_dir: &Path, plugins: &[Entry]) -> std::io::Result<()> {
    let body = serde_json::to_string_pretty(&List {
        plugins: plugins.to_vec(),
    })
    .unwrap();
    write_private(&list_path(data_dir), &body)
}

/// `[a-z0-9]`, then letters, digits, `-`, `_` and `.`: safe as a folder
/// name and as a command prefix.
pub(crate) fn clean_name(raw: &str) -> Option<String> {
    let n = raw.trim().to_ascii_lowercase().replace(' ', "-");
    let ok = !n.is_empty()
        && n.len() <= MAX_NAME
        && n.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && n.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && !n.contains("..");
    ok.then_some(n)
}

/// Frontmatter fields of a Markdown file (`---` block), lowercased keys.
/// Handles `key: value`, quoted values and `>`/`|` blocks.
pub(crate) fn frontmatter(text: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let mut lines = text.lines();
    if lines.next().map(str::trim) != Some("---") {
        return out;
    }
    let mut block: Option<(String, Vec<String>)> = None;
    for line in lines {
        if line.trim() == "---" {
            break;
        }
        if let Some((key, parts)) = block.as_mut() {
            if line.starts_with(' ') || line.starts_with('\t') || line.trim().is_empty() {
                parts.push(line.trim().to_owned());
                continue;
            }
            let joined = parts.join(" ").trim().to_owned();
            out.insert(key.clone(), joined);
            block = None;
        }
        let Some((k, v)) = line.split_once(':') else {
            continue;
        };
        let key = k.trim().to_ascii_lowercase();
        let v = v.trim();
        if matches!(v, ">" | "|" | ">-" | "|-") {
            block = Some((key, Vec::new()));
            continue;
        }
        let v = v
            .strip_prefix('"')
            .and_then(|v| v.strip_suffix('"'))
            .or_else(|| v.strip_prefix('\'').and_then(|v| v.strip_suffix('\'')))
            .unwrap_or(v);
        out.insert(key, v.to_owned());
    }
    if let Some((key, parts)) = block {
        out.insert(key, parts.join(" ").trim().to_owned());
    }
    out
}

/// Manifest folders other plugin hosts use for the same layout.
const MANIFEST_DIRS: [&str; 3] = [".claude-plugin", ".cursor-plugin", ".grok-plugin"];

pub(crate) fn manifest(dir: &Path) -> Option<serde_json::Value> {
    MANIFEST_DIRS
        .iter()
        .map(|d| format!("{d}/plugin.json"))
        .chain(["plugin.json".to_owned()])
        .find_map(|f| std::fs::read_to_string(dir.join(f)).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
}

/// The marketplace file, in whichever host's folder it sits.
fn marketplace_file(dir: &Path) -> Option<PathBuf> {
    MANIFEST_DIRS
        .iter()
        .map(|d| dir.join(d).join("marketplace.json"))
        .find(|p| p.is_file())
}

/// Whether a folder looks like a plugin (Claude Code, Cursor or Grok layout).
fn is_plugin(dir: &Path) -> bool {
    MANIFEST_DIRS
        .iter()
        .any(|d| dir.join(d).join("plugin.json").is_file())
        || ["commands", "skills", "agents"]
            .iter()
            .any(|d| dir.join(d).is_dir())
        || dir.join("hooks/hooks.json").is_file()
}

fn md_files(dir: &Path) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "md") && p.is_file())
        .collect();
    out.sort();
    out
}

fn short(s: &str) -> String {
    let s = s.trim();
    if s.chars().count() <= 200 {
        return s.to_owned();
    }
    let cut: String = s.chars().take(199).collect();
    format!("{cut}…")
}

/// What a plugin folder holds, as the app shows it.
pub(crate) fn describe(e: &Entry) -> PluginView {
    let dir = &e.path;
    let m = manifest(dir);
    let field = |k: &str| {
        m.as_ref()
            .and_then(|m| m.get(k))
            .and_then(|v| v.as_str())
            .map(str::to_owned)
    };
    let mut commands = Vec::new();
    for f in md_files(&dir.join("commands")) {
        let stem = f.file_stem().unwrap().to_string_lossy().to_string();
        let fm = frontmatter(&std::fs::read_to_string(&f).unwrap_or_default());
        commands.push(PluginCommand {
            name: format!("{}:{stem}", e.name),
            description: short(fm.get("description").map(String::as_str).unwrap_or("")),
            kind: PluginCommandKind::Command,
            argument_hint: fm.get("argument-hint").cloned(),
        });
    }
    let mut skills: Vec<PathBuf> = std::fs::read_dir(dir.join("skills"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|d| d.path().join("SKILL.md"))
        .filter(|p| p.is_file())
        .collect();
    skills.sort();
    for f in skills {
        let folder = f
            .parent()
            .and_then(|p| p.file_name())
            .unwrap()
            .to_string_lossy()
            .to_string();
        let fm = frontmatter(&std::fs::read_to_string(&f).unwrap_or_default());
        let name = fm.get("name").cloned().unwrap_or(folder);
        commands.push(PluginCommand {
            name: format!("{}:{name}", e.name),
            description: short(fm.get("description").map(String::as_str).unwrap_or("")),
            kind: PluginCommandKind::Skill,
            argument_hint: fm.get("argument-hint").cloned(),
        });
    }
    let agents = md_files(&dir.join("agents"))
        .iter()
        .map(|f| {
            let fm = frontmatter(&std::fs::read_to_string(f).unwrap_or_default());
            fm.get("name")
                .cloned()
                .unwrap_or_else(|| f.file_stem().unwrap().to_string_lossy().to_string())
        })
        .collect();
    let mut mcp_servers: Vec<String> = std::fs::read_to_string(dir.join(".mcp.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .and_then(|v| {
            let servers = v.get("mcpServers").cloned().unwrap_or(v);
            servers.as_object().map(|o| o.keys().cloned().collect())
        })
        .unwrap_or_default();
    if let Some(serde_json::Value::Object(o)) = m.as_ref().and_then(|m| m.get("mcpServers")) {
        mcp_servers.extend(o.keys().cloned());
    }
    mcp_servers.sort();
    mcp_servers.dedup();
    let hooks = dir.join("hooks/hooks.json").is_file()
        || m.as_ref().is_some_and(|m| m.get("hooks").is_some());
    PluginView {
        name: e.name.clone(),
        version: field("version"),
        description: field("description").map(|d| short(&d)),
        source: e.source.clone(),
        path: dir.display().to_string(),
        installed_at: e.installed_at,
        commands,
        agents,
        mcp_servers,
        hooks,
        enabled: e.enabled,
    }
}

/// Where a source points once it is on disk.
#[derive(Debug, PartialEq)]
pub(crate) enum Source {
    Dir(PathBuf),
    Zip(PathBuf),
    /// A git URL, a ref to check out, and a folder inside the repository.
    Git {
        url: String,
        rev: Option<String>,
        sub: Option<String>,
    },
}

pub(crate) fn parse_source(raw: &str) -> Result<Source> {
    let s = raw.trim();
    if s.is_empty() {
        return Err(CoreError::BadRequest("say where the plugin is".into()));
    }
    let home = crate::paths::home();
    let local = if let Some(rest) = s.strip_prefix("~/") {
        Some(home.join(rest))
    } else if Path::new(s).has_root() {
        Some(PathBuf::from(s))
    } else {
        None
    };
    if let Some(p) = local {
        if p.is_dir() {
            return Ok(Source::Dir(p));
        }
        if p.is_file() && p.extension().is_some_and(|x| x.eq_ignore_ascii_case("zip")) {
            return Ok(Source::Zip(p));
        }
        return Err(CoreError::BadRequest(format!(
            "{} is not a folder or a .zip",
            p.display()
        )));
    }
    // https://github.com/<owner>/<repo>/tree/<ref>/<path>
    if let Some(rest) = s
        .strip_prefix("https://github.com/")
        .or_else(|| s.strip_prefix("github.com/"))
    {
        let parts: Vec<&str> = rest.trim_end_matches('/').split('/').collect();
        if parts.len() >= 2 {
            let repo = parts[1].trim_end_matches(".git");
            let url = format!("https://github.com/{}/{repo}.git", parts[0]);
            if parts.len() >= 4 && parts[2] == "tree" {
                let sub = (parts.len() > 4).then(|| parts[4..].join("/"));
                return Ok(Source::Git {
                    url,
                    rev: Some(parts[3].to_owned()),
                    sub,
                });
            }
            if parts.len() == 2 {
                return Ok(Source::Git {
                    url,
                    rev: None,
                    sub: None,
                });
            }
        }
    }
    if s.starts_with("https://") || s.starts_with("git@") || s.starts_with("ssh://") {
        return Ok(Source::Git {
            url: s.to_owned(),
            rev: None,
            sub: None,
        });
    }
    // GitHub shorthand: owner/repo
    let parts: Vec<&str> = s.split('/').collect();
    let part_ok = |p: &str| {
        !p.is_empty()
            && p.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    };
    if parts.len() == 2 && parts.iter().all(|p| part_ok(p)) {
        return Ok(Source::Git {
            url: format!("https://github.com/{}/{}.git", parts[0], parts[1]),
            rev: None,
            sub: None,
        });
    }
    Err(CoreError::BadRequest(format!(
        "`{s}` isn't a folder, a .zip, a git URL or a GitHub owner/repo"
    )))
}

fn run(cmd: &mut Command, what: &str) -> Result<()> {
    let out = cmd
        .output()
        .map_err(|e| CoreError::BadRequest(format!("couldn't run {what}: {e}")))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        let line = err.lines().rfind(|l| !l.trim().is_empty()).unwrap_or("");
        return Err(CoreError::BadRequest(format!(
            "{what} failed: {}",
            line.trim()
        )));
    }
    Ok(())
}

/// Copies a folder, leaving out `.git` and symbolic links.
pub(crate) fn copy_tree(from: &Path, to: &Path, budget: &mut u64) -> Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        if name == ".git" {
            continue;
        }
        let kind = entry.file_type()?;
        let dest = to.join(&name);
        if kind.is_dir() {
            copy_tree(&entry.path(), &dest, budget)?;
        } else if kind.is_file() {
            let size = entry.metadata()?.len();
            if size > *budget {
                return Err(CoreError::BadRequest(format!(
                    "plugins are up to {} MB",
                    MAX_PLUGIN_BYTES / 1024 / 1024
                )));
            }
            *budget -= size;
            std::fs::copy(entry.path(), &dest)?;
        }
    }
    Ok(())
}

/// The plugin folder inside what was fetched: the folder itself, the one
/// folder a zip wraps, a `plugin` picked from a marketplace, or the only
/// plugin a marketplace lists.
pub(crate) fn find_root(dir: &Path, plugin: Option<&str>) -> Result<PathBuf> {
    let market = marketplace_file(dir).unwrap_or_default();
    if market.is_file() && (plugin.is_some() || !is_plugin(dir)) {
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&market)?)
            .map_err(|e| CoreError::BadRequest(format!("its marketplace.json is broken: {e}")))?;
        let root = v
            .pointer("/metadata/pluginRoot")
            .and_then(|r| r.as_str())
            .unwrap_or(".");
        let listed: Vec<(String, Option<String>)> = v
            .get("plugins")
            .and_then(|p| p.as_array())
            .into_iter()
            .flatten()
            .filter_map(|p| {
                let name = p.get("name")?.as_str()?.to_owned();
                let src = p.get("source").and_then(|s| s.as_str()).map(str::to_owned);
                Some((name, src))
            })
            .collect();
        let pick = match plugin {
            Some(want) => listed.iter().find(|(n, _)| n.eq_ignore_ascii_case(want)),
            None if listed.len() == 1 => listed.first(),
            None => None,
        };
        let Some((name, src)) = pick else {
            let names: Vec<&str> = listed.iter().map(|(n, _)| n.as_str()).collect();
            return Err(CoreError::BadRequest(match plugin {
                Some(want) => format!(
                    "this marketplace has no plugin `{want}`; it has: {}",
                    names.join(", ")
                ),
                None => format!(
                    "this is a marketplace with {} plugins; pick one: {}",
                    names.len(),
                    names.join(", ")
                ),
            }));
        };
        let Some(src) = src else {
            return Err(CoreError::BadRequest(format!(
                "`{name}` lives in another repository; add that one instead"
            )));
        };
        let rel = Path::new(root).join(src);
        if rel.components().any(|c| {
            matches!(
                c,
                std::path::Component::ParentDir | std::path::Component::RootDir
            )
        }) {
            return Err(CoreError::BadRequest(format!(
                "`{name}` has an unsafe path"
            )));
        }
        let p = dir.join(rel);
        if !p.is_dir() {
            return Err(CoreError::BadRequest(format!(
                "`{name}`'s folder is missing"
            )));
        }
        return Ok(p);
    }
    if is_plugin(dir) {
        return Ok(dir.to_path_buf());
    }
    // A zip that wraps everything in one folder.
    let inner: Vec<PathBuf> = std::fs::read_dir(dir)?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir() && p.file_name().is_some_and(|n| n != "__MACOSX"))
        .collect();
    if inner.len() == 1 && is_plugin(&inner[0]) {
        return Ok(inner[0].clone());
    }
    Err(CoreError::BadRequest(
        "that isn't a plugin: it has no .claude-plugin/plugin.json (or .cursor-plugin), \
         commands, skills or agents"
            .into(),
    ))
}

/// Puts a source on disk: a folder as it is, a zip or a git repository
/// unpacked into `tmp`. Runs git or unzip: never call with the core locked.
pub(crate) fn fetch(source: &Source, tmp: &Path) -> Result<PathBuf> {
    let fetched = match source {
        Source::Dir(p) => p.clone(),
        Source::Zip(z) => {
            std::fs::create_dir_all(tmp)?;
            run(
                Command::new("unzip")
                    .arg("-qq")
                    .arg("-o")
                    .arg(z)
                    .arg("-d")
                    .arg(tmp),
                "unzip",
            )?;
            tmp.to_path_buf()
        }
        Source::Git { url, rev, sub } => {
            let mut cmd = Command::new("git");
            cmd.args(["clone", "--depth", "1", "--quiet"])
                .env("GIT_TERMINAL_PROMPT", "0");
            if let Some(r) = rev {
                cmd.args(["--branch", r]);
            }
            cmd.arg(url).arg(tmp);
            run(&mut cmd, "git clone")?;
            match sub {
                Some(s) if !s.split('/').any(|c| c == "..") => tmp.join(s),
                Some(_) => return Err(CoreError::BadRequest("unsafe path in the URL".into())),
                None => tmp.to_path_buf(),
            }
        }
    };
    if !fetched.is_dir() {
        return Err(CoreError::BadRequest(match source {
            Source::Git { sub: Some(sub), .. } => {
                format!("that repository has no folder `{sub}`")
            }
            _ => "nothing to add there".into(),
        }));
    }
    Ok(fetched)
}

/// The name a plugin goes by: its manifest's, the marketplace pick, or its folder's.
pub(crate) fn plugin_name(root: &Path, plugin: Option<&str>) -> Result<String> {
    manifest(root)
        .and_then(|m| m.get("name").and_then(|n| n.as_str()).map(str::to_owned))
        .or_else(|| plugin.map(str::to_owned))
        .or_else(|| root.file_name().map(|n| n.to_string_lossy().to_string()))
        .and_then(|n| clean_name(&n))
        .ok_or_else(|| CoreError::BadRequest("the plugin has no usable name".into()))
}

impl Core {
    pub fn plugins(&self) -> Vec<PluginView> {
        load(&self.cfg.data_dir).iter().map(describe).collect()
    }

    /// Fetches a plugin, copies it into ttyl and adds it for every mate. A
    /// plugin already added under the same name is replaced (an update).
    /// Runs git or unzip: never call with the core locked.
    pub fn add_plugin(&self, req: AddPlugin) -> Result<PluginView> {
        let source = parse_source(&req.source)?;
        let store = store_dir(&self.cfg.data_dir);
        std::fs::create_dir_all(&store)?;
        let tmp = store.join(format!(".fetch-{}", new_id("p")));
        let result = self.fetch_into(&source, &tmp, &store, req.plugin.as_deref(), &req.source);
        let _ = std::fs::remove_dir_all(&tmp);
        let view = result?;
        Self::audit(&self.lock(), "plugin_added", None, &view.name);
        self.emit(StreamEvent::Plugins {
            plugins: self.plugins(),
        });
        Ok(view)
    }

    fn fetch_into(
        &self,
        source: &Source,
        tmp: &Path,
        store: &Path,
        plugin: Option<&str>,
        raw: &str,
    ) -> Result<PluginView> {
        let fetched = fetch(source, tmp)?;
        let root = find_root(&fetched, plugin)?;
        let name = plugin_name(&root, plugin)?;
        let mut list = load(&self.cfg.data_dir);
        let existing = list.iter().find(|e| e.name == name);
        let replacing = existing.is_some();
        // An update keeps the owner's switch.
        let enabled = existing.is_none_or(|e| e.enabled);
        if !replacing && list.len() >= MAX_PLUGINS {
            return Err(CoreError::BadRequest(format!(
                "ttyl holds up to {MAX_PLUGINS} plugins; remove one first"
            )));
        }
        // Copy beside the final folder, then swap, so a failed copy leaves
        // the old version in place.
        let staged = store.join(format!(".new-{name}"));
        let _ = std::fs::remove_dir_all(&staged);
        let mut budget = MAX_PLUGIN_BYTES;
        if let Err(e) = copy_tree(&root, &staged, &mut budget) {
            let _ = std::fs::remove_dir_all(&staged);
            return Err(e);
        }
        let dest = store.join(&name);
        let _ = std::fs::remove_dir_all(&dest);
        std::fs::rename(&staged, &dest)?;
        let entry = Entry {
            name: name.clone(),
            path: dest,
            source: raw.trim().to_owned(),
            installed_at: now_ms(),
            enabled,
        };
        list.retain(|e| e.name != name);
        list.push(entry.clone());
        save(&self.cfg.data_dir, &list)?;
        Ok(describe(&entry))
    }

    /// Switches a plugin off for every mate, or back on. Its files stay;
    /// sessions pick the change up on their next turn.
    pub fn set_plugin_enabled(&self, name: &str, enabled: bool) -> Result<PluginView> {
        let mut list = load(&self.cfg.data_dir);
        let Some(e) = list.iter_mut().find(|e| e.name == name) else {
            return Err(CoreError::NotFound(format!("no plugin named `{name}`")));
        };
        if e.enabled != enabled {
            e.enabled = enabled;
            save(&self.cfg.data_dir, &list)?;
            let what = if enabled {
                "plugin_enabled"
            } else {
                "plugin_disabled"
            };
            Self::audit(&self.lock(), what, None, name);
            self.emit(StreamEvent::Plugins {
                plugins: self.plugins(),
            });
        }
        let e = list.iter().find(|e| e.name == name).unwrap();
        Ok(describe(e))
    }

    /// Removes a plugin from every mate. Sessions drop it on their next turn.
    pub fn remove_plugin(&self, name: &str) -> Result<()> {
        let mut list = load(&self.cfg.data_dir);
        let Some(i) = list.iter().position(|e| e.name == name) else {
            return Err(CoreError::NotFound(format!("no plugin named `{name}`")));
        };
        let e = list.remove(i);
        save(&self.cfg.data_dir, &list)?;
        // Only ever inside ttyl's own plugin folder.
        if e.path.starts_with(store_dir(&self.cfg.data_dir)) {
            let _ = std::fs::remove_dir_all(&e.path);
        }
        Self::audit(&self.lock(), "plugin_removed", None, name);
        self.emit(StreamEvent::Plugins {
            plugins: self.plugins(),
        });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sources() {
        assert_eq!(
            parse_source("cursor/plugins").unwrap(),
            Source::Git {
                url: "https://github.com/cursor/plugins.git".into(),
                rev: None,
                sub: None
            }
        );
        assert_eq!(
            parse_source("https://github.com/acme/plugins/tree/main/review").unwrap(),
            Source::Git {
                url: "https://github.com/acme/plugins.git".into(),
                rev: Some("main".into()),
                sub: Some("review".into())
            }
        );
        assert!(matches!(
            parse_source("https://gitlab.com/a/b.git").unwrap(),
            Source::Git { .. }
        ));
        assert!(parse_source("/definitely/not/here").is_err());
        assert!(parse_source("hello world").is_err());
    }

    #[test]
    fn names() {
        assert_eq!(clean_name("Huddle").as_deref(), Some("huddle"));
        assert_eq!(clean_name("my plugin").as_deref(), Some("my-plugin"));
        assert!(clean_name("../etc").is_none());
        assert!(clean_name("-x").is_none());
        assert!(clean_name("").is_none());
    }

    #[test]
    fn frontmatter_fields() {
        let fm = frontmatter(
            "---\nname: unslop\ndescription: \"Strip AI slop\"\nargument-hint: <file>\n---\nbody",
        );
        assert_eq!(fm["name"], "unslop");
        assert_eq!(fm["description"], "Strip AI slop");
        assert_eq!(fm["argument-hint"], "<file>");
        let fm = frontmatter("---\ndescription: >\n  one\n  two\nname: x\n---\n");
        assert_eq!(fm["description"], "one two");
        assert_eq!(fm["name"], "x");
        assert!(frontmatter("no frontmatter").is_empty());
    }

    #[test]
    fn other_hosts_manifests() {
        let d = std::env::temp_dir().join(format!("ttyl-cursor-plugin-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join(".cursor-plugin")).unwrap();
        std::fs::write(d.join(".cursor-plugin/plugin.json"), r#"{"name":"x"}"#).unwrap();
        assert_eq!(find_root(&d, None).unwrap(), d);
        assert_eq!(manifest(&d).unwrap()["name"], "x");
        std::fs::remove_dir_all(&d).unwrap();
    }
}
