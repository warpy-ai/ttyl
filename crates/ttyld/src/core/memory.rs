//! Project and mate memory (docs/PROJECTS-PHASE-3.md, "The data shape"):
//! `projects/<workspace>/` and `mates/<id>/` in `Config.memory_dir`. Mates
//! write one file per subject in a folder's `memory/`; ttyld writes the
//! folder's `CLAUDE.md`, rebuilding its index from each file's first line at
//! every launch, so no two writers share a file.

use std::io::BufRead;
use std::path::{Path, PathBuf};

use super::Record;

/// An index entry's summary is cut to this many characters.
const SUMMARY_CHARS: usize = 120;
/// What the mate's `CLAUDE.md` imports when ttyld has written one.
const JOURNAL: &str = "JOURNAL.md";

/// The memory folders a mate's session gets.
pub(super) struct Folders {
    pub project: PathBuf,
    /// `None` for a helper, which gets only the project's.
    pub mate: Option<PathBuf>,
}

/// Makes `rec`'s folders for a session in `workspace` and rebuilds their
/// indexes.
pub(super) fn prepare(root: &Path, workspace: u32, rec: &Record) -> std::io::Result<Folders> {
    let project = folder(
        &root.join("projects").join(workspace.to_string()),
        &format!(
            "# Project memory\n\n\
             What every mate working in workspace {workspace} knows about this project: where \
             things live, how to run it, decisions and their reasons. {RULES}"
        ),
    )?;
    let mate = match rec.parent {
        Some(_) => None,
        None => {
            let who = match &rec.name {
                Some(name) => format!("{name} (#{})", rec.number),
                None => format!("#{}", rec.number),
            };
            Some(folder(
                &root.join("mates").join(&rec.id),
                &format!(
                    "# Your memory\n\n\
                     You are {who}, a mate in the {} profile. This folder is yours alone and \
                     follows you to every project: lessons and conventions from your role. {RULES}",
                    rec.profile
                ),
            )?)
        }
    };
    Ok(Folders { project, mate })
}

const RULES: &str = "Each subject is one file in `memory/` whose first line sums it up. ttyl \
writes this file and rebuilds the index below from those first lines: add or edit a subject \
file, never this one.";

/// Makes `dir` and its `memory/`, and writes its `CLAUDE.md`: `header`,
/// the index, and the journal import once there is a journal. Returns the
/// folder's canonical path.
fn folder(dir: &Path, header: &str) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(dir.join("memory"))?;
    let mut text = format!("{header}\n\n## Index\n\n{}", index(&dir.join("memory")));
    if dir.join(JOURNAL).is_file() {
        text.push_str(&format!("\n@{JOURNAL}\n"));
    }
    let file = dir.join("CLAUDE.md");
    if std::fs::read_to_string(&file).ok().as_deref() != Some(text.as_str()) {
        // Through a rename, so a session starting now never reads half of it.
        let tmp = dir.join(".CLAUDE.md.tmp");
        std::fs::write(&tmp, &text)?;
        std::fs::rename(&tmp, &file)?;
    }
    dir.canonicalize()
}

/// One line per `*.md` file in `dir`, by name, with its first line.
fn index(dir: &Path) -> String {
    let mut entries: Vec<String> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|name| name.ends_with(".md") && !name.starts_with('.'))
        .collect();
    if entries.is_empty() {
        return "- (empty)\n".into();
    }
    entries.sort();
    entries
        .iter()
        .map(|name| match summary(&dir.join(name)) {
            s if s.is_empty() => format!("- memory/{name}\n"),
            s => format!("- memory/{name}: {s}\n"),
        })
        .collect()
}

/// The file's first non-blank line, without heading marks, cut to
/// [`SUMMARY_CHARS`].
fn summary(path: &Path) -> String {
    let Ok(file) = std::fs::File::open(path) else {
        return String::new();
    };
    let line = std::io::BufReader::new(file)
        .lines()
        .map_while(Result::ok)
        .map(|l| l.trim_start_matches('#').trim().to_owned())
        .find(|l| !l.is_empty())
        .unwrap_or_default();
    if line.chars().count() <= SUMMARY_CHARS {
        return line;
    }
    let cut: String = line.chars().take(SUMMARY_CHARS - 1).collect();
    format!("{cut}…")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(id: &str, parent: Option<&str>) -> Record {
        Record {
            id: id.into(),
            number: 4,
            name: Some("research".into()),
            profile: "eng".into(),
            slot: 4,
            secret: String::new(),
            window: None,
            suggested_name: None,
            suggested_once: false,
            created_at: 0,
            workspace: 2,
            model: None,
            effort: None,
            permission_mode: Default::default(),
            parent: parent.map(Into::into),
            agent_type: None,
        }
    }

    fn read(path: &Path) -> String {
        std::fs::read_to_string(path).unwrap()
    }

    #[test]
    fn the_index_lists_each_subject_by_its_first_line() {
        let root = tempfile::tempdir().unwrap();
        let memory = root.path().join("projects/2/memory");
        std::fs::create_dir_all(&memory).unwrap();
        std::fs::write(
            memory.join("deploys.md"),
            "Deploys run `make ship`.\nOn Fridays.\n",
        )
        .unwrap();
        std::fs::write(memory.join("api.md"), "\n# The API lives in `crates/api`\n").unwrap();
        std::fs::write(memory.join("long.md"), "x".repeat(200)).unwrap();
        std::fs::write(memory.join("notes.txt"), "not a subject").unwrap();
        std::fs::write(memory.join("._deploys.md"), "macOS sidecar").unwrap();

        let folders = prepare(root.path(), 2, &rec("c_1", None)).unwrap();
        let text = read(&folders.project.join("CLAUDE.md"));
        let index = text.split("## Index\n\n").nth(1).unwrap();
        assert_eq!(
            index,
            format!(
                "- memory/api.md: The API lives in `crates/api`\n\
                 - memory/deploys.md: Deploys run `make ship`.\n\
                 - memory/long.md: {}…\n",
                "x".repeat(119)
            )
        );
        assert!(text.starts_with("# Project memory\n\nWhat every mate working in workspace 2"));

        // Running it again changes nothing.
        let again = prepare(root.path(), 2, &rec("c_1", None)).unwrap();
        assert_eq!(read(&again.project.join("CLAUDE.md")), text);
        let names: Vec<_> = std::fs::read_dir(&again.project)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(names.len(), 2, "{names:?}");
    }

    #[test]
    fn a_mate_gets_its_own_folder_and_a_helper_none() {
        let root = tempfile::tempdir().unwrap();
        let mate = prepare(root.path(), 2, &rec("c_1", None)).unwrap();
        let own = mate.mate.unwrap();
        assert_eq!(own, root.path().join("mates/c_1").canonicalize().unwrap());
        assert!(own.join("memory").is_dir());
        let text = read(&own.join("CLAUDE.md"));
        assert!(text.contains("You are research (#4), a mate in the eng profile."));
        assert!(text.ends_with("## Index\n\n- (empty)\n"));

        // Once there is a journal, Claude Code imports it.
        std::fs::write(own.join("JOURNAL.md"), "- 2026-12-01 · login fix\n").unwrap();
        prepare(root.path(), 2, &rec("c_1", None)).unwrap();
        assert!(read(&own.join("CLAUDE.md")).ends_with("- (empty)\n\n@JOURNAL.md\n"));

        let helper = prepare(root.path(), 2, &rec("c_2", Some("c_1"))).unwrap();
        assert!(helper.mate.is_none());
        assert!(!root.path().join("mates/c_2").exists());
        assert_eq!(helper.project, mate.project);
    }
}
