//! Skills (docs/SPEC.md, "Skills"): single `SKILL.md` folders the owner adds
//! once and gives to every profile or to the ones they pick. ttyld keeps a
//! copy in `<data>/skills/<name>/`, lists them in `<data>/skills.json`, and
//! copies each into the `.claude/skills/` of its profiles, where Claude Code
//! loads it as `/<name>`. A copy ttyld made carries a `.ttyl-skill` marker,
//! so a skill the owner wrote by hand in a profile is never touched.
//!
//! The Skills tab also takes plugins: a source that holds a Claude Code
//! plugin is added through `add_plugin`, for every mate.

use super::plugins::{
    clean_name, copy_tree, describe, fetch, find_root, frontmatter, manifest, parse_source,
    plugin_name, Entry as PluginEntry,
};
use super::*;
use ttyl_api::api::{AddSkills, SkillFound, SkillListing, SkillPreview, SkillView};

/// Skills ttyl holds at once.
pub const MAX_SKILLS: usize = 200;
/// The largest skill folder copied in, in bytes.
pub const MAX_SKILL_BYTES: u64 = 20 * 1024 * 1024;
/// How deep a source is searched for `SKILL.md` files.
const MAX_DEPTH: usize = 4;
/// The file that marks a profile's copy as ttyld's.
const MARKER: &str = ".ttyl-skill";

/// Skills ttyl ships: `ttyl:<id>` sources.
const STARTERS: &[(&str, &str, &str)] = &[
    (
        "change-review",
        "coding",
        include_str!("../skills/change-review/SKILL.md"),
    ),
    (
        "release-notes",
        "coding",
        include_str!("../skills/release-notes/SKILL.md"),
    ),
    (
        "standup",
        "work",
        include_str!("../skills/standup/SKILL.md"),
    ),
    (
        "plain-edit",
        "writing",
        include_str!("../skills/plain-edit/SKILL.md"),
    ),
];

/// One entry in `skills.json`.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Entry {
    pub name: String,
    pub source: String,
    #[serde(default)]
    pub only: Option<Vec<String>>,
    pub installed_at: i64,
}

#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
struct List {
    #[serde(default)]
    skills: Vec<Entry>,
}

fn list_path(data_dir: &Path) -> PathBuf {
    data_dir.join("skills.json")
}

fn store_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("skills")
}

pub(crate) fn load(data_dir: &Path) -> Vec<Entry> {
    std::fs::read_to_string(list_path(data_dir))
        .ok()
        .and_then(|t| serde_json::from_str::<List>(&t).ok())
        .map(|l| l.skills)
        .unwrap_or_default()
        .into_iter()
        .filter(|e| store_dir(data_dir).join(&e.name).join("SKILL.md").is_file())
        .collect()
}

fn save(data_dir: &Path, skills: &[Entry]) -> std::io::Result<()> {
    let body = serde_json::to_string_pretty(&List {
        skills: skills.to_vec(),
    })
    .unwrap();
    write_private(&list_path(data_dir), &body)
}

/// A skill folder's name and description, from its `SKILL.md`.
fn read_skill(dir: &Path) -> Option<SkillFound> {
    let text = std::fs::read_to_string(dir.join("SKILL.md")).ok()?;
    let fm = frontmatter(&text);
    let raw = fm
        .get("name")
        .cloned()
        .or_else(|| dir.file_name().map(|n| n.to_string_lossy().to_string()))?;
    Some(SkillFound {
        name: clean_name(&raw)?,
        description: fm.get("description").cloned().unwrap_or_default(),
    })
}

/// Every skill folder under `dir`: `dir` itself when it holds a `SKILL.md`,
/// else the folders below it that do, without looking inside a skill.
pub(crate) fn find_skills(dir: &Path) -> Vec<(PathBuf, SkillFound)> {
    fn walk(dir: &Path, depth: usize, out: &mut Vec<(PathBuf, SkillFound)>) {
        if dir.join("SKILL.md").is_file() {
            if let Some(found) = read_skill(dir) {
                out.push((dir.to_path_buf(), found));
            }
            return;
        }
        if depth == MAX_DEPTH {
            return;
        }
        let mut subs: Vec<PathBuf> = std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| !n.starts_with('.') && n != "node_modules" && n != "__MACOSX")
            })
            .collect();
        subs.sort();
        for s in subs {
            walk(&s, depth + 1, out);
        }
    }
    let mut out = Vec::new();
    walk(dir, 0, &mut out);
    // One skill per name: the first found wins.
    let mut seen = std::collections::HashSet::new();
    out.retain(|(_, f)| seen.insert(f.name.clone()));
    out
}

/// Whether a fetched folder is a plugin rather than a set of skills: it has
/// a plugin manifest, or commands, agents or hooks of its own.
fn plugin_shaped(dir: &Path) -> bool {
    !dir.join("SKILL.md").is_file()
        && (dir.join(".claude-plugin/plugin.json").is_file()
            || dir.join("commands").is_dir()
            || dir.join("agents").is_dir()
            || dir.join("hooks/hooks.json").is_file())
}

/// A starter skill's id from a `ttyl:<id>` source.
fn starter(source: &str) -> Option<(&'static str, &'static str)> {
    let id = source.trim().strip_prefix("ttyl:")?;
    STARTERS
        .iter()
        .find(|(i, _, _)| *i == id)
        .map(|(i, _, body)| (*i, *body))
}

impl Core {
    pub fn skills(&self) -> Vec<SkillView> {
        let dir = store_dir(&self.cfg.data_dir);
        load(&self.cfg.data_dir)
            .into_iter()
            .map(|e| SkillView {
                description: read_skill(&dir.join(&e.name))
                    .map(|f| f.description)
                    .unwrap_or_default(),
                name: e.name,
                source: e.source,
                profiles: e.only,
                installed_at: e.installed_at,
            })
            .collect()
    }

    pub fn skill_catalog(&self) -> Vec<SkillListing> {
        let added: Vec<String> = load(&self.cfg.data_dir)
            .into_iter()
            .map(|e| e.source)
            .collect();
        STARTERS
            .iter()
            .map(|(id, category, body)| {
                let fm = frontmatter(body);
                SkillListing {
                    id: (*id).to_owned(),
                    name: fm.get("name").cloned().unwrap_or_else(|| (*id).to_owned()),
                    description: fm.get("description").cloned().unwrap_or_default(),
                    category: (*category).to_owned(),
                    added: added.iter().any(|s| s == &format!("ttyl:{id}")),
                }
            })
            .collect()
    }

    /// Runs `f` on a source put on disk, then cleans up. Runs git or unzip:
    /// never call with the core locked.
    fn with_source<T>(&self, raw: &str, f: impl FnOnce(&Path) -> Result<T>) -> Result<T> {
        let store = store_dir(&self.cfg.data_dir);
        std::fs::create_dir_all(&store)?;
        let tmp = store.join(format!(".fetch-{}", new_id("s")));
        let result = (|| {
            if let Some((id, body)) = starter(raw) {
                let dir = tmp.join(id);
                std::fs::create_dir_all(&dir)?;
                std::fs::write(dir.join("SKILL.md"), body)?;
                return f(&dir);
            }
            if raw.trim().starts_with("ttyl:") {
                return Err(CoreError::NotFound(format!(
                    "ttyl has no skill `{}`",
                    raw.trim()
                )));
            }
            let source = parse_source(raw)?;
            let dir = fetch(&source, &tmp)?;
            f(&dir)
        })();
        let _ = std::fs::remove_dir_all(&tmp);
        result
    }

    /// What a source holds, before anything is saved.
    pub fn preview_skills(&self, raw: &str) -> Result<SkillPreview> {
        self.with_source(raw, |dir| {
            if plugin_shaped(dir) {
                let root = find_root(dir, None)?;
                let name = plugin_name(&root, None)?;
                let view = describe(&PluginEntry {
                    name,
                    path: root,
                    source: raw.trim().to_owned(),
                    installed_at: 0,
                    enabled: true,
                });
                return Ok(SkillPreview {
                    kind: "plugin".into(),
                    plugin: Some(view),
                    skills: Vec::new(),
                });
            }
            let skills: Vec<SkillFound> = find_skills(dir).into_iter().map(|(_, f)| f).collect();
            if skills.is_empty() {
                // A plugin with only a skills folder still adds as a plugin.
                if manifest(dir).is_some() || find_root(dir, None).is_ok() {
                    let root = find_root(dir, None)?;
                    let view = describe(&PluginEntry {
                        name: plugin_name(&root, None)?,
                        path: root,
                        source: raw.trim().to_owned(),
                        installed_at: 0,
                        enabled: true,
                    });
                    return Ok(SkillPreview {
                        kind: "plugin".into(),
                        plugin: Some(view),
                        skills: Vec::new(),
                    });
                }
                return Err(CoreError::BadRequest(
                    "found no SKILL.md there, and it isn't a Claude Code plugin".into(),
                ));
            }
            Ok(SkillPreview {
                kind: "skills".into(),
                plugin: None,
                skills,
            })
        })
    }

    /// Copies the skills picked from a source into ttyl and gives them to
    /// the profiles picked. A skill already added under the same name is
    /// replaced (an update) and keeps its profiles unless new ones are given.
    pub fn add_skills(&self, req: AddSkills) -> Result<Vec<SkillView>> {
        let only = self.check_skill_profiles(&req.profiles)?;
        let store = store_dir(&self.cfg.data_dir);
        let raw = req.source.trim().to_owned();
        let added = self.with_source(&raw, |dir| {
            let mut found = find_skills(dir);
            if !req.skills.is_empty() {
                found.retain(|(_, f)| req.skills.contains(&f.name));
                if let Some(missing) = req
                    .skills
                    .iter()
                    .find(|n| !found.iter().any(|(_, f)| &f.name == *n))
                {
                    return Err(CoreError::BadRequest(format!("no skill `{missing}` there")));
                }
            }
            if found.is_empty() {
                return Err(CoreError::BadRequest("found no SKILL.md there".into()));
            }
            let mut list = load(&self.cfg.data_dir);
            let new = found
                .iter()
                .filter(|(_, f)| !list.iter().any(|e| e.name == f.name))
                .count();
            if list.len() + new > MAX_SKILLS {
                return Err(CoreError::BadRequest(format!(
                    "ttyl holds up to {MAX_SKILLS} skills; remove some first"
                )));
            }
            let mut names = Vec::new();
            for (path, f) in &found {
                let staged = store.join(format!(".new-{}", f.name));
                let _ = std::fs::remove_dir_all(&staged);
                let mut budget = MAX_SKILL_BYTES;
                if let Err(e) = copy_tree(path, &staged, &mut budget) {
                    let _ = std::fs::remove_dir_all(&staged);
                    return Err(e);
                }
                let dest = store.join(&f.name);
                let _ = std::fs::remove_dir_all(&dest);
                std::fs::rename(&staged, &dest)?;
                let keep = list
                    .iter()
                    .find(|e| e.name == f.name)
                    .and_then(|e| e.only.clone());
                list.retain(|e| e.name != f.name);
                list.push(Entry {
                    name: f.name.clone(),
                    source: raw.clone(),
                    only: if req.profiles.is_some() {
                        only.clone()
                    } else {
                        keep
                    },
                    installed_at: now_ms(),
                });
                names.push(f.name.clone());
            }
            save(&self.cfg.data_dir, &list)?;
            Ok(names)
        })?;
        self.sync_skills()?;
        Self::audit(&self.lock(), "skills_added", None, &added.join(" "));
        let all = self.skills();
        self.emit(StreamEvent::Skills {
            skills: all.clone(),
        });
        Ok(all
            .into_iter()
            .filter(|s| added.contains(&s.name))
            .collect())
    }

    /// Changes which profiles have a skill.
    pub fn set_skill_profiles(&self, name: &str, only: Option<Vec<String>>) -> Result<SkillView> {
        let only = self.check_skill_profiles(&only)?;
        let mut list = load(&self.cfg.data_dir);
        let Some(e) = list.iter_mut().find(|e| e.name == name) else {
            return Err(CoreError::NotFound(format!("no skill named `{name}`")));
        };
        e.only = only;
        save(&self.cfg.data_dir, &list)?;
        self.sync_skills()?;
        let all = self.skills();
        self.emit(StreamEvent::Skills {
            skills: all.clone(),
        });
        all.into_iter()
            .find(|s| s.name == name)
            .ok_or_else(|| CoreError::Internal(anyhow::anyhow!("skill vanished")))
    }

    /// Removes a skill from ttyl and from every profile that had it.
    pub fn remove_skill(&self, name: &str) -> Result<()> {
        let mut list = load(&self.cfg.data_dir);
        let Some(i) = list.iter().position(|e| e.name == name) else {
            return Err(CoreError::NotFound(format!("no skill named `{name}`")));
        };
        list.remove(i);
        save(&self.cfg.data_dir, &list)?;
        self.sync_skills()?;
        if clean_name(name).as_deref() == Some(name) {
            let _ = std::fs::remove_dir_all(store_dir(&self.cfg.data_dir).join(name));
        }
        Self::audit(&self.lock(), "skill_removed", None, name);
        self.emit(StreamEvent::Skills {
            skills: self.skills(),
        });
        Ok(())
    }

    fn check_skill_profiles(&self, only: &Option<Vec<String>>) -> Result<Option<Vec<String>>> {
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
            self.profile_dir(p)?;
        }
        Ok(Some(list))
    }

    /// Makes every profile's `.claude/skills/` match the list: copies in the
    /// skills it should have and removes ttyld's copies it shouldn't. Skills
    /// the owner put there by hand stay as they are, and win a name clash.
    pub(crate) fn sync_skills(&self) -> Result<()> {
        let list = load(&self.cfg.data_dir);
        let store = store_dir(&self.cfg.data_dir);
        for profile in self.profiles()? {
            let dir = self.cfg.profiles_dir.join(&profile).join(".claude/skills");
            let want: Vec<&Entry> = list
                .iter()
                .filter(|e| e.only.as_ref().is_none_or(|o| o.contains(&profile)))
                .collect();
            // Remove ttyld's copies that are no longer wanted.
            for d in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
                let path = d.path();
                let name = d.file_name().to_string_lossy().to_string();
                if path.join(MARKER).is_file() && !want.iter().any(|e| e.name == name) {
                    let _ = std::fs::remove_dir_all(&path);
                }
            }
            for e in want {
                let dest = dir.join(&e.name);
                let stamp = e.installed_at.to_string();
                if dest.exists() {
                    match std::fs::read_to_string(dest.join(MARKER)) {
                        Ok(s) if s.trim() == stamp => continue,
                        Ok(_) => {
                            let _ = std::fs::remove_dir_all(&dest);
                        }
                        // The owner's own skill of the same name.
                        Err(_) => continue,
                    }
                }
                let mut budget = MAX_SKILL_BYTES;
                copy_tree(&store.join(&e.name), &dest, &mut budget)?;
                std::fs::write(dest.join(MARKER), &stamp)?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(p: &Path, text: &str) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }

    #[test]
    fn finds_skills_in_a_folder_tree() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path();
        write(
            &root.join("skills/pdf/SKILL.md"),
            "---\nname: PDF Forms\ndescription: Fill forms\n---\n",
        );
        write(
            &root.join("skills/pdf/inner/SKILL.md"),
            "---\nname: hidden\n---\n",
        );
        write(&root.join("docs/x/SKILL.md"), "no frontmatter");
        write(&root.join(".git/y/SKILL.md"), "---\nname: git\n---\n");
        let found: Vec<String> = find_skills(root).into_iter().map(|(_, f)| f.name).collect();
        assert_eq!(found, vec!["x", "pdf-forms"]);
        let one = find_skills(&root.join("skills/pdf"));
        assert_eq!(one.len(), 1);
        assert_eq!(one[0].1.description, "Fill forms");
    }

    #[test]
    fn starters_parse() {
        for (id, _, body) in STARTERS {
            let fm = frontmatter(body);
            assert_eq!(fm.get("name").map(String::as_str), Some(*id));
            assert!(!fm
                .get("description")
                .cloned()
                .unwrap_or_default()
                .is_empty());
        }
        assert!(starter("ttyl:change-review").is_some());
        assert!(starter("ttyl:nope").is_none());
    }

    #[test]
    fn plugins_and_skills_tell_apart() {
        let t = tempfile::tempdir().unwrap();
        write(
            &t.path().join("p/.claude-plugin/plugin.json"),
            "{\"name\":\"p\"}",
        );
        write(&t.path().join("p/skills/a/SKILL.md"), "---\nname: a\n---\n");
        write(&t.path().join("s/skills/a/SKILL.md"), "---\nname: a\n---\n");
        assert!(plugin_shaped(&t.path().join("p")));
        assert!(!plugin_shaped(&t.path().join("s")));
    }
}
