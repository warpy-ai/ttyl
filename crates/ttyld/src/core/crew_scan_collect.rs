//! Reads a workspace into a [`ScanInput`] and runs the scanner (#782).
//!
//! Collected today: the workspace's open mates (name, profile, role, memory
//! index), its repos' top folders, languages and CI workflows, their
//! CLAUDE.md and AGENTS.md, and the map in use. Merged PRs and the crew log
//! are part of the input but not read here yet; the scanner treats empty as
//! "no signal" and still drafts from the rest.

use std::path::Path;

use super::crew_scan::{self, Scan, ScanInput, ScanLog, ScanMate, ScanRepo};
use super::{crew, workspaces, Core, Result};

/// Most memory index lines read per mate.
const MEMORY_LINES: usize = 60;
/// Longest doc read, in bytes.
const MAX_DOC: u64 = 64 * 1024;

fn read_small(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if meta.len() > MAX_DOC {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

fn repo_of(path: &Path) -> ScanRepo {
    let mut folders: Vec<String> = std::fs::read_dir(path)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| !n.starts_with('.') && n != "node_modules" && n != "target")
        .collect();
    folders.sort();
    let mut languages = vec![];
    for (marker, lang) in [
        ("Cargo.toml", "rust"),
        ("package.json", "typescript"),
        ("Package.swift", "swift"),
        ("go.mod", "go"),
        ("pyproject.toml", "python"),
    ] {
        if path.join(marker).exists() {
            languages.push(lang.to_string());
        }
    }
    let mut workflows: Vec<String> = std::fs::read_dir(path.join(".github/workflows"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();
    workflows.sort();
    ScanRepo {
        name: path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        folders,
        languages,
        workflows,
    }
}

impl Core {
    /// Scans workspace `n` and drafts a crew map for it (`scan` of #782).
    /// Reads only; applying the draft is #783's job.
    pub fn scan_crew_map(&self, n: u32) -> Result<Scan> {
        self.scan_crew_map_with(n, Vec::new())
    }

    /// [`Self::scan_crew_map`] with `extra` mates counted as if they were
    /// open: the mates an import proposes and the owner hasn't taken yet.
    pub(super) fn scan_crew_map_with(&self, n: u32, extra: Vec<ScanMate>) -> Result<Scan> {
        workspaces::check_n(n)?;
        let inner = self.lock();
        let settings = workspaces::load(&inner.db, n);
        let (found, _) = settings.resolved();
        let mut repos = vec![];
        let mut docs = vec![];
        for r in &found {
            let path = Path::new(&r.path);
            repos.push(repo_of(path));
            for f in ["CLAUDE.md", "AGENTS.md"] {
                docs.extend(read_small(&path.join(f)));
            }
        }
        let mut mates = vec![];
        if let Ok(mut stmt) = inner.db.prepare(
            "SELECT id, name, profile, role FROM mates
             WHERE workspace = ?1 AND closed_at IS NULL AND parent_id IS NULL
             ORDER BY number",
        ) {
            let rows = stmt.query_map([n], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<String>>(3)?,
                ))
            });
            for (id, name, profile, role) in rows.into_iter().flatten().flatten() {
                // The mate's own index; its CLAUDE.md lists the same subjects
                // when MEMORY.md has not been written yet.
                let dir = self.cfg.memory_dir.join("mates").join(&id);
                let memory = read_small(&dir.join("memory").join("MEMORY.md"))
                    .or_else(|| read_small(&dir.join("CLAUDE.md")))
                    .map(|t| t.lines().take(MEMORY_LINES).map(String::from).collect())
                    .unwrap_or_default();
                mates.push(ScanMate {
                    name: name.unwrap_or_else(|| profile.clone()),
                    profile,
                    role,
                    memory,
                });
            }
        }
        mates.extend(extra);
        let current = std::fs::read_to_string(crew::map_path(&inner.data_dir, n))
            .unwrap_or_else(|_| crew::DEFAULT_MAP.to_string());
        let input = ScanInput {
            mates,
            repos,
            prs: vec![],
            log: ScanLog::default(),
            docs,
            current,
        };
        drop(inner);
        Ok(crew_scan::scan(&input))
    }
}
