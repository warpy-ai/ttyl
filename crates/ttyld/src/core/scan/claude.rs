//! Claude Code's sessions: `<home>/projects/<slug>/<session id>.jsonl`. The
//! slug is lossy, so the folder is the first `cwd` a record carries.

use std::path::{Path, PathBuf};

use serde::Deserialize;

use super::{decode, entries, read_top, Budget, Read, Skip};

pub(super) fn files(home: &Path) -> Vec<PathBuf> {
    entries(&home.join("projects"))
        .into_iter()
        .filter(|slug| slug.path().is_dir())
        .flat_map(|slug| entries(&slug.path()))
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "jsonl"))
        .collect()
}

#[derive(Deserialize)]
struct Record {
    cwd: Option<String>,
    entrypoint: Option<String>,
    #[serde(rename = "isSidechain")]
    sidechain: Option<bool>,
}

pub(super) fn read(path: &Path, budget: &mut Budget) -> Read {
    let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
        return Read::Skip(Skip::Unreadable);
    };
    if !is_uuid(id) {
        return Read::Skip(Skip::NotResumable);
    }
    read_top(path, budget, |line| {
        let r: Record = decode(line)?;
        let cwd = r.cwd.filter(|c| !c.is_empty())?;
        Some(if r.sidechain == Some(true) {
            Read::Skip(Skip::Sidechain)
        } else {
            Read::Session {
                id: id.to_owned(),
                cwd: Some(cwd),
                entrypoint: r.entrypoint,
            }
        })
    })
    .unwrap_or(Read::Skip(Skip::NoFolder))
}

/// `8-4-4-4-12` hex digits: the only ids `--resume` takes.
fn is_uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}
