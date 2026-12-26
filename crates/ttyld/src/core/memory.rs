//! Project and mate memory (docs/PROJECTS-PHASE-3.md, "The data shape"):
//! `projects/<workspace>/` and `mates/<id>/` in `Config.memory_dir`. Mates
//! write one file per subject in a folder's `memory/`; ttyld writes the
//! folder's `CLAUDE.md`, rebuilding its index from each file's first line at
//! every launch and wrap-up, so no two writers share a file. It also writes
//! the mate's `JOURNAL.md`, from its sessions.

use std::collections::BTreeMap;
use std::io::BufRead;
use std::path::{Path, PathBuf};

use super::Record;

/// An index entry's summary is cut to this many characters.
const SUMMARY_CHARS: usize = 120;
/// What the mate's `CLAUDE.md` imports when ttyld has written one.
const JOURNAL: &str = "JOURNAL.md";
/// An index's entries stay within this many bytes. Over it, the newest
/// subjects are listed and the wrap-up asks the mate to merge subjects.
pub(super) const INDEX_BYTES: usize = 4096;
/// The journal lists at most this many sessions, and its lines stay within
/// [`JOURNAL_BYTES`]: with 3.0's 20 subjects in each index, a Codex mate's
/// instructions then stay within 8 KB more than before the memory folders.
pub(super) const JOURNAL_SESSIONS: usize = 30;
const JOURNAL_BYTES: usize = 1024;

/// The memory folders a mate's session gets.
pub(super) struct Folders {
    pub project: PathBuf,
    /// `None` for a helper, which gets only the project's.
    pub mate: Option<PathBuf>,
    /// The folders whose index is over [`INDEX_BYTES`].
    pub over_cap: Vec<PathBuf>,
}

/// One wrapped-up session in the mate's journal.
pub(super) struct Entry {
    /// When it last changed (Unix ms).
    pub at: i64,
    pub title: String,
    pub state: String,
    pub outcome: Option<String>,
}

/// The mate's newest wrapped-up sessions, newest first, out of `total`.
#[derive(Default)]
pub(super) struct Journal {
    pub entries: Vec<Entry>,
    pub total: usize,
}

/// Makes `rec`'s folders for a session in `workspace`, writes the mate's
/// `JOURNAL.md` from `journal` while it has a session (and removes it when
/// the owner gave its last one to another mate), and rebuilds both
/// indexes. `see_also` adds a line under each of the mate's subjects it
/// names, like "See also: research knows memory/stripe.md".
pub(super) fn prepare(
    root: &Path,
    workspace: u32,
    rec: &Record,
    journal: &Journal,
    see_also: &BTreeMap<String, String>,
) -> std::io::Result<Folders> {
    let mut over_cap = Vec::new();
    let project = project(root, workspace, &mut over_cap)?;
    let mate = match rec.parent {
        Some(_) => None,
        None => {
            let who = match &rec.name {
                Some(name) => format!("{name} (#{})", rec.number),
                None => format!("#{}", rec.number),
            };
            let dir = root.join("mates").join(&rec.id);
            std::fs::create_dir_all(&dir)?;
            if !journal.entries.is_empty() {
                write(&dir.join(JOURNAL), &journal_text(journal))?;
            } else if let Err(e) = std::fs::remove_file(dir.join(JOURNAL)) {
                if e.kind() != std::io::ErrorKind::NotFound {
                    return Err(e);
                }
            }
            Some(folder(
                &dir,
                &format!(
                    "# Your memory\n\n\
                     You are {who}, a mate in the {} profile. This folder is yours alone and \
                     follows you to every project: lessons and conventions from your role. {RULES}",
                    rec.profile
                ),
                see_also,
                &mut over_cap,
            )?)
        }
    };
    Ok(Folders {
        project,
        mate,
        over_cap,
    })
}

/// Makes workspace `workspace`'s project folder and writes its
/// `CLAUDE.md`, as [`folder`] does. Returns its canonical path.
pub(super) fn project(
    root: &Path,
    workspace: u32,
    over_cap: &mut Vec<PathBuf>,
) -> std::io::Result<PathBuf> {
    folder(
        &root.join("projects").join(workspace.to_string()),
        &format!(
            "# Project memory\n\n\
             What every mate working in workspace {workspace} knows about this project: where \
             things live, how to run it, decisions and their reasons. {RULES}"
        ),
        &BTreeMap::new(),
        over_cap,
    )
}

/// What both folders' `CLAUDE.md` say about who writes what. A Codex mate
/// reads it twice, within 3.0's 8 KB budget, so it stays short.
const RULES: &str =
    "ttyl writes this file, listing each `memory/` file by its first line: edit those, never this.";

/// Makes `dir` and its `memory/`, and writes its `CLAUDE.md`: `header`,
/// the index with `see_also`, and the journal import once there is a
/// journal. Returns the folder's canonical path, and adds it to `over_cap`
/// when its index is over [`INDEX_BYTES`].
fn folder(
    dir: &Path,
    header: &str,
    see_also: &BTreeMap<String, String>,
    over_cap: &mut Vec<PathBuf>,
) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(dir.join("memory"))?;
    let (index, over) = index(&dir.join("memory"), see_also);
    let mut text = format!("{header}\n\n## Index\n\n{index}");
    if dir.join(JOURNAL).is_file() {
        text.push_str(&format!("\n@{JOURNAL}\n"));
    }
    write(&dir.join("CLAUDE.md"), &text)?;
    let dir = dir.canonicalize()?;
    if over {
        over_cap.push(dir.clone());
    }
    Ok(dir)
}

/// Writes `text` to `file` when it holds something else, through a rename,
/// so a session starting now never reads half of it.
pub(super) fn write(file: &Path, text: &str) -> std::io::Result<()> {
    if std::fs::read_to_string(file).ok().as_deref() == Some(text) {
        return Ok(());
    }
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let tmp = file.with_file_name(format!(".{name}.tmp"));
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, file)
}

/// One line per `*.md` file in `dir`, by name, with its first line and
/// any "See also" under it, and whether they were over [`INDEX_BYTES`].
/// Over it, only the newest subjects are listed, and the index says how
/// many it left out.
fn index(dir: &Path, see_also: &BTreeMap<String, String>) -> (String, bool) {
    let mut lines = entries(dir, see_also);
    if lines.is_empty() {
        return ("- (empty)\n".into(), false);
    }
    let all = lines.len();
    let over = lines.iter().map(|(_, l)| l.len()).sum::<usize>() > INDEX_BYTES;
    let note = |left: usize| {
        format!("- ({left} older subjects not listed: this index is over its 4 KB cap)\n")
    };
    if over {
        let mut used = note(all).len();
        let kept = lines
            .iter()
            .take_while(|(_, l)| {
                used += l.len();
                used <= INDEX_BYTES
            })
            .count();
        lines.truncate(kept);
    }
    lines.sort();
    let mut text: String = lines.iter().map(|(_, l)| l.as_str()).collect();
    if over {
        text.push_str(&note(all - lines.len()));
    }
    (text, over)
}

/// Each subject's index line in a `memory/` folder, by name, newest first:
/// its first line and any "See also" under it.
fn entries(dir: &Path, see_also: &BTreeMap<String, String>) -> Vec<(String, String)> {
    let mut found = subjects(dir);
    // Newest first, to keep those when they don't all fit.
    found.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    found
        .into_iter()
        .map(|(name, _)| {
            let mut line = match summary(&dir.join(&name)) {
                s if s.is_empty() => format!("- memory/{name}\n"),
                s => format!("- memory/{name}: {s}\n"),
            };
            if let Some(other) = see_also.get(&name) {
                line.push_str(&format!("  See also: {other}\n"));
            }
            (name, line)
        })
        .collect()
}

/// How many bytes the index of a `memory/` folder takes with every
/// subject listed, to hold against [`INDEX_BYTES`].
pub(super) fn index_bytes(dir: &Path) -> usize {
    entries(dir, &BTreeMap::new())
        .iter()
        .map(|(_, l)| l.len())
        .sum()
}

/// The subject files in a `memory/` folder, `*.md` and not hidden, by name
/// with when each last changed.
pub(super) fn subjects(dir: &Path) -> Vec<(String, std::time::SystemTime)> {
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| {
            let modified = e.metadata().and_then(|m| m.modified()).ok()?;
            Some((e.file_name().into_string().ok()?, modified))
        })
        .filter(|(name, _)| name.ends_with(".md") && !name.starts_with('.'))
        .collect()
}

/// `JOURNAL.md`: one line per session, newest first, as
/// `- 2026-12-01 · login fix · done · fixed the redirect loop, #57`, within
/// [`JOURNAL_BYTES`], then how many older ones it leaves out.
fn journal_text(journal: &Journal) -> String {
    let mut lines = String::new();
    let mut shown = 0;
    for e in journal.entries.iter().take(JOURNAL_SESSIONS) {
        let date = chrono::DateTime::from_timestamp_millis(e.at)
            .map(|d| {
                d.with_timezone(&chrono::Local)
                    .format("%Y-%m-%d")
                    .to_string()
            })
            .unwrap_or_default();
        let mut line = format!("- {date} · {} · {}", e.title, e.state);
        if let Some(o) = &e.outcome {
            line.push_str(&format!(" · {o}"));
        }
        line.push('\n');
        if shown > 0 && lines.len() + line.len() > JOURNAL_BYTES {
            break;
        }
        lines.push_str(&line);
        shown += 1;
    }
    let mut text = format!(
        "## Journal\n\nYour sessions, newest first: date · title · state · what it did.\n\n{lines}"
    );
    if journal.total > shown {
        text.push_str(&format!(
            "- ({} older sessions not listed)\n",
            journal.total - shown
        ));
    }
    text
}

impl super::Core {
    /// A mate's own memory folder, as its next launch leaves it, for the
    /// app's "Open memory" (`GET /v1/mates/{id}/memory`). A helper has none.
    pub fn mate_memory(&self, id: &str) -> super::Result<ttyl_api::api::MemoryFolder> {
        let inner = self.lock();
        let rec = &super::open_live(&inner, id)?.rec;
        let folders = self.memory_of(&inner, rec, rec.workspace)?;
        let path = folders.mate.ok_or_else(|| {
            super::CoreError::BadRequest("a helper has no memory of its own".into())
        })?;
        Ok(ttyl_api::api::MemoryFolder {
            path: path.display().to_string(),
        })
    }

    /// Workspace `n`'s project memory folder, made with its index if no
    /// mate has worked there yet (`GET /v1/workspaces/{n}/memory`).
    pub fn project_memory(&self, n: u32) -> super::Result<ttyl_api::api::MemoryFolder> {
        super::workspaces::check_n(n)?;
        let path = project(&self.cfg.memory_dir, n, &mut Vec::new())?;
        Ok(ttyl_api::api::MemoryFolder {
            path: path.display().to_string(),
        })
    }
}

/// The file's first non-blank line, without heading marks, cut to
/// [`SUMMARY_CHARS`].
pub(super) fn summary(path: &Path) -> String {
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
            second: false,
            agent_type: None,
            global: false,
            invited: Default::default(),
            role: None,
            steer: Default::default(),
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

        let folders = prepare(
            root.path(),
            2,
            &rec("c_1", None),
            &Journal::default(),
            &BTreeMap::new(),
        )
        .unwrap();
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
        let again = prepare(
            root.path(),
            2,
            &rec("c_1", None),
            &Journal::default(),
            &BTreeMap::new(),
        )
        .unwrap();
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
        let mate = prepare(
            root.path(),
            2,
            &rec("c_1", None),
            &Journal::default(),
            &BTreeMap::new(),
        )
        .unwrap();
        let own = mate.mate.unwrap();
        assert_eq!(own, root.path().join("mates/c_1").canonicalize().unwrap());
        assert!(own.join("memory").is_dir());
        let text = read(&own.join("CLAUDE.md"));
        assert!(text.contains("You are research (#4), a mate in the eng profile."));
        assert!(text.ends_with("## Index\n\n- (empty)\n"));

        // Once there is a journal, Claude Code imports it.
        let one = Journal {
            entries: vec![Entry {
                at: 0,
                title: "login fix".into(),
                state: "done".into(),
                outcome: None,
            }],
            total: 1,
        };
        prepare(root.path(), 2, &rec("c_1", None), &one, &BTreeMap::new()).unwrap();
        assert!(read(&own.join("CLAUDE.md")).ends_with("- (empty)\n\n@JOURNAL.md\n"));
        // And when its sessions went to another mate, it goes.
        prepare(
            root.path(),
            2,
            &rec("c_1", None),
            &Journal::default(),
            &BTreeMap::new(),
        )
        .unwrap();
        assert!(!own.join("JOURNAL.md").exists());
        assert!(read(&own.join("CLAUDE.md")).ends_with("- (empty)\n"));

        let helper = prepare(
            root.path(),
            2,
            &rec("c_2", Some("c_1")),
            &Journal::default(),
            &BTreeMap::new(),
        )
        .unwrap();
        assert!(helper.mate.is_none());
        assert!(!root.path().join("mates/c_2").exists());
        assert_eq!(helper.project, mate.project);
    }

    #[test]
    fn an_index_over_its_cap_lists_the_newest_subjects_and_how_many_it_left_out() {
        let root = tempfile::tempdir().unwrap();
        let memory = root.path().join("projects/2/memory");
        std::fs::create_dir_all(&memory).unwrap();
        // 40 subjects of about 150 bytes each, oldest first.
        let start = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
        for i in 0..40 {
            let path = memory.join(format!("subject-{i:02}.md"));
            std::fs::write(&path, format!("{i:02} {}", "fact ".repeat(30))).unwrap();
            std::fs::File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(start + std::time::Duration::from_secs(i))
                .unwrap();
        }

        let folders = prepare(
            root.path(),
            2,
            &rec("c_1", None),
            &Journal::default(),
            &BTreeMap::new(),
        )
        .unwrap();
        assert_eq!(folders.over_cap, std::slice::from_ref(&folders.project));
        let text = read(&folders.project.join("CLAUDE.md"));
        let index = text.split("## Index\n\n").nth(1).unwrap();
        assert!(index.len() <= INDEX_BYTES, "{} bytes", index.len());
        let listed: Vec<&str> = index
            .lines()
            .filter_map(|l| l.strip_prefix("- memory/subject-"))
            .map(|l| &l[..2])
            .collect();
        let left = 40 - listed.len();
        assert!(left > 0);
        assert!(
            listed.contains(&"39") && !listed.contains(&"00"),
            "{listed:?}"
        );
        assert!(
            index.ends_with(&format!(
                "- ({left} older subjects not listed: this index is over its 4 KB cap)\n"
            )),
            "{index}"
        );

        // Under the cap again, nothing is left out.
        for i in 0..30 {
            std::fs::remove_file(memory.join(format!("subject-{i:02}.md"))).unwrap();
        }
        let folders = prepare(
            root.path(),
            2,
            &rec("c_1", None),
            &Journal::default(),
            &BTreeMap::new(),
        )
        .unwrap();
        assert!(folders.over_cap.is_empty());
        assert!(!read(&folders.project.join("CLAUDE.md")).contains("not listed"));
    }

    fn entry(n: usize, outcome: Option<&str>) -> Entry {
        Entry {
            at: 1_764_590_400_000 - n as i64 * 86_400_000,
            title: format!("session {n}"),
            state: "waiting".into(),
            outcome: outcome.map(Into::into),
        }
    }

    #[test]
    fn the_journal_has_a_line_per_session_newest_first_within_its_cap() {
        let root = tempfile::tempdir().unwrap();
        let journal = Journal {
            entries: vec![
                entry(0, Some("fixed the redirect loop, #57")),
                entry(1, None),
            ],
            total: 2,
        };
        let folders = prepare(
            root.path(),
            2,
            &rec("c_1", None),
            &journal,
            &BTreeMap::new(),
        )
        .unwrap();
        let own = folders.mate.unwrap();
        let text = read(&own.join("JOURNAL.md"));
        let lines: Vec<&str> = text.lines().filter(|l| l.starts_with("- ")).collect();
        let date = |n: usize| {
            chrono::DateTime::from_timestamp_millis(entry(n, None).at)
                .unwrap()
                .with_timezone(&chrono::Local)
                .format("%Y-%m-%d")
                .to_string()
        };
        assert_eq!(
            lines,
            [
                format!(
                    "- {} · session 0 · waiting · fixed the redirect loop, #57",
                    date(0)
                ),
                format!("- {} · session 1 · waiting", date(1)),
            ]
        );
        assert!(read(&own.join("CLAUDE.md")).ends_with("\n@JOURNAL.md\n"));

        // Long lines stop at the byte cap, and it says how many it left out.
        let long = "x".repeat(120);
        let journal = Journal {
            entries: (0..JOURNAL_SESSIONS)
                .map(|n| entry(n, Some(&long)))
                .collect(),
            total: 45,
        };
        prepare(
            root.path(),
            2,
            &rec("c_1", None),
            &journal,
            &BTreeMap::new(),
        )
        .unwrap();
        let text = read(&own.join("JOURNAL.md"));
        let shown: Vec<&str> = text.lines().filter(|l| l.contains(" · session ")).collect();
        let bytes: usize = shown.iter().map(|l| l.len() + 1).sum();
        assert!(bytes <= JOURNAL_BYTES, "{bytes}");
        assert!(shown[0].contains("session 0 ·"));
        assert!(text.ends_with(&format!(
            "- ({} older sessions not listed)\n",
            45 - shown.len()
        )));
    }
}
