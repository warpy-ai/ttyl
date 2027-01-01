//! Studio (site/src/docs/content/studio.md): the games in a mate's or a workspace's folders,
//! each from a `studio.json` at its root that names its art, docs and
//! commands. Reading goes through the project tree's checked roots.
use std::fmt::Write as _;
use std::path::Path;

use serde::Deserialize;
use ttyl_api::api::{StreamEvent, StudioCommand, StudioGame, StudioItem, StudioView};

use super::{tree::TreeRoots, Core};

const FILE: &str = "studio.json";
const MAX_ITEMS: usize = 500;
const MAX_COMMANDS: usize = 50;
const MAX_NOTE: usize = 300;

/// What an agent without a `studio.json` is told to write.
const SHAPE: &str = r#"{"name": "My game", "items": [{"id": "hero", "name": "Hero", "kind": "art", "path": "art/hero.png", "note": "one line"}], "commands": [{"name": "Test", "run": "sh test.sh"}]}"#;

#[derive(Deserialize)]
struct File {
    name: Option<String>,
    #[serde(default)]
    items: Vec<Item>,
    #[serde(default)]
    commands: Vec<StudioCommand>,
}

#[derive(Deserialize)]
struct Item {
    id: Option<String>,
    name: Option<String>,
    kind: Option<String>,
    path: String,
    note: Option<String>,
}

/// The heading a file goes under when its item names none.
fn kind_of(path: &str) -> &'static str {
    match super::known_content_type(path) {
        Some(mime) if mime.starts_with("image/") => "art",
        Some(mime) if mime.starts_with("text/") => "doc",
        _ => "file",
    }
}

fn parse(base: &str, text: &str) -> std::result::Result<StudioGame, String> {
    let file: File = serde_json::from_str(text).map_err(|e| format!("{FILE}: {e}"))?;
    let folder = base.rsplit('/').next().unwrap_or(base);
    Ok(StudioGame {
        path: base.to_owned(),
        abs: None,
        name: file.name.unwrap_or_else(|| folder.to_owned()),
        items: file
            .items
            .into_iter()
            .take(MAX_ITEMS)
            .map(|item| {
                let stem = Path::new(&item.path)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or(&item.path)
                    .to_owned();
                StudioItem {
                    name: item.name.unwrap_or_else(|| stem.clone()),
                    id: item.id.unwrap_or(stem),
                    kind: item.kind.unwrap_or_else(|| kind_of(&item.path).to_owned()),
                    path: format!("{base}/{}", item.path.trim_start_matches("./")),
                    note: item.note,
                }
            })
            .collect(),
        commands: file.commands.into_iter().take(MAX_COMMANDS).collect(),
        problem: None,
    })
}

impl TreeRoots {
    /// The games at each root, and in the folders right under it: a
    /// workspace can be one game or the folder that holds them all.
    pub(crate) fn studio(&self) -> StudioView {
        let mut games = Vec::new();
        for root in self.names() {
            games.extend(self.game(root));
            let Ok(listing) = self.list(root.to_owned()) else {
                continue;
            };
            for entry in listing.entries {
                if entry.dir && !entry.link && !entry.name.starts_with('.') {
                    games.extend(self.game(&format!("{root}/{}", entry.name)));
                }
            }
        }
        StudioView { games }
    }

    fn game(&self, base: &str) -> Option<StudioGame> {
        let path = format!("{base}/{FILE}");
        if !self.is_file(&path) {
            return None;
        }
        let read = self.read(path).ok()?;
        let abs = read
            .abs
            .as_deref()
            .and_then(|p| Path::new(p).parent()?.to_str())
            .map(str::to_owned);
        let parsed = match read.text.as_deref() {
            Some(text) if !read.cut => parse(base, text),
            _ => Err(format!("{FILE} is not a text file under 2 MB")),
        };
        let mut game = parsed.unwrap_or_else(|problem| StudioGame {
            path: base.to_owned(),
            name: base.rsplit('/').next().unwrap_or(base).to_owned(),
            problem: Some(problem),
            ..Default::default()
        });
        game.abs = abs;
        Some(game)
    }

    /// The file `want` names: an item's id or name, or a path in the game,
    /// in the folders, or on disk.
    fn studio_file(&self, view: &StudioView, want: &str) -> Option<String> {
        let items = || view.games.iter().flat_map(|g| &g.items);
        let item = items()
            .find(|i| i.id == want)
            .or_else(|| items().find(|i| i.name.eq_ignore_ascii_case(want)));
        if let Some(item) = item {
            return Some(item.path.clone()).filter(|p| self.is_file(p));
        }
        if Path::new(want).is_absolute() {
            return self.relative(Path::new(want)).filter(|p| self.is_file(p));
        }
        let want = if cfg!(windows) {
            want.replace('\\', "/")
        } else {
            want.to_owned()
        };
        let want = want.trim_start_matches("./");
        let bases = view
            .games
            .iter()
            .map(|g| g.path.as_str())
            .chain(self.names());
        bases
            .map(|base| format!("{base}/{want}"))
            .chain([want.to_owned()])
            .find(|p| self.is_file(p))
    }
}

/// The list an agent reads.
fn describe(view: &StudioView) -> String {
    if view.games.is_empty() {
        return format!("No game here yet: none of your folders has a {FILE} at its root. To make one, write {FILE} in the game's folder with paths relative to it, like {SHAPE}");
    }
    let mut out = String::new();
    for game in &view.games {
        let _ = writeln!(out, "{} ({}/{FILE})", game.name, game.path);
        if let Some(problem) = &game.problem {
            let _ = writeln!(out, "  can't be read: {problem}");
        }
        for i in &game.items {
            let _ = writeln!(out, "- {} · {} · {} · {}", i.id, i.name, i.kind, i.path);
        }
        for c in &game.commands {
            let _ = writeln!(out, "- command {}: {}", c.name, c.run);
        }
    }
    out.trim_end().to_owned()
}

impl Core {
    /// A mate's `studio` tool: the list, or one thing opened in its Studio tab.
    pub(super) fn on_studio(
        &self,
        mate_id: &str,
        open: Option<&str>,
        note: Option<&str>,
    ) -> std::result::Result<String, String> {
        let roots = self.mate_tree_roots(mate_id).map_err(|e| e.to_string())?;
        let view = roots.studio();
        let Some(want) = open.map(str::trim).filter(|s| !s.is_empty()) else {
            return Ok(describe(&view));
        };
        let path = roots.studio_file(&view, want).ok_or_else(|| {
            format!(
                "no file here for \"{want}\". What there is:\n{}",
                describe(&view)
            )
        })?;
        let note = note
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(MAX_NOTE).collect::<String>());
        Self::audit(&self.lock(), "studio", Some(mate_id), &path);
        self.emit(StreamEvent::ShowBox {
            mate_id: mate_id.into(),
            by: mate_id.into(),
        });
        self.emit(StreamEvent::StudioOpen {
            mate_id: mate_id.into(),
            path: path.clone(),
            note,
        });
        Ok(format!("{path} is open in your Studio tab"))
    }
}
