//! Codex's sessions: `<home>/sessions/YYYY/MM/DD/rollout-*.jsonl`, each
//! opening with a `session_meta` record. The Codex app files a chat started
//! in `~/Documents/Codex` under a project without changing the rollout's
//! folder, so a chat takes its project's first root from a copy of
//! `state_5.sqlite`.

use std::collections::HashMap;
use std::io::{Read as _, Seek as _};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    decode, each_line, entries, find, ms_of, read_top, said, stamp_of, text_of, Agent, Budget,
    Conversation, Found, Keep, Read, ScanConfig, Skip,
};

/// How much of the end of `session_index.jsonl` is read for titles.
const INDEX_TAIL: u64 = 1 << 20;

pub(super) fn files(home: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut dirs = vec![home.join("sessions")];
    while let Some(dir) = dirs.pop() {
        for e in entries(&dir) {
            let Ok(kind) = e.file_type() else { continue };
            let name = e.file_name().to_string_lossy().into_owned();
            if kind.is_dir() {
                dirs.push(e.path());
            } else if kind.is_file()
                && name.starts_with("rollout-")
                && (name.ends_with(".jsonl") || name.ends_with(".jsonl.zst"))
            {
                out.push(e.path());
            }
        }
    }
    out
}

#[derive(Deserialize)]
struct Record {
    #[serde(rename = "type")]
    kind: Option<String>,
    payload: Option<Value>,
    timestamp: Option<String>,
}

/// The whole rollout at `path` of a thread that started in `first`: the
/// owner's messages and the agent's text replies, its title from
/// `titles`, and the thread it forked from.
pub(super) fn conversation(
    path: &Path,
    first: &Path,
    titles: &HashMap<String, String>,
) -> std::io::Result<Conversation> {
    let mut id = None;
    let mut carries = Vec::new();
    let mut keep = Keep::default();
    let mut at = 0;
    let read = each_line(path, |line| {
        let meta = find(line, b"session_meta").is_some();
        if !meta && find(line, b"response_item").is_none() {
            return;
        }
        let Some(r) = decode::<Record>(line) else {
            return;
        };
        let p = r.payload.unwrap_or_default();
        let text = |k: &str| p.get(k).and_then(Value::as_str).map(str::to_owned);
        match r.kind.as_deref() {
            Some("session_meta") if id.is_none() => {
                id = text("id");
                carries.extend(text("forked_from_id"));
            }
            Some("response_item") if text("type").as_deref() == Some("message") => {
                at = ms_of(r.timestamp.as_deref()).unwrap_or(at);
                let owner = match text("role").as_deref() {
                    Some("user") => true,
                    Some("assistant") => false,
                    _ => return,
                };
                keep.extend(said(owner, &text_of(p.get("content")), at));
            }
            _ => {}
        }
    })?;
    Ok(Conversation {
        folder: first.to_path_buf(),
        carries,
        title: id.and_then(|id| titles.get(&id).cloned()),
        history: keep.done(),
        read,
    })
}

/// Each thread's newest `thread_name` in the last megabyte of
/// `session_index.jsonl`.
pub(super) fn titles(home: &Path) -> HashMap<String, String> {
    #[derive(Deserialize)]
    struct Named {
        id: Option<String>,
        thread_name: Option<String>,
    }
    let mut out = HashMap::new();
    let Ok(mut file) = std::fs::File::open(home.join("session_index.jsonl")) else {
        return out;
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let mut text = Vec::new();
    if file
        .seek(std::io::SeekFrom::Start(len.saturating_sub(INDEX_TAIL)))
        .and_then(|_| file.take(INDEX_TAIL).read_to_end(&mut text))
        .is_err()
    {
        return out;
    }
    for line in text.split(|b| *b == b'\n') {
        if let Some(Named {
            id: Some(id),
            thread_name: Some(name),
        }) = decode::<Named>(line)
        {
            out.insert(id, name);
        }
    }
    out
}

pub(super) fn read(path: &Path, budget: &mut Budget) -> Read {
    if path.extension().is_some_and(|x| x == "zst") {
        return Read::Skip(Skip::Compressed);
    }
    read_top(path, budget, |line| {
        find(line, b"session_meta")?;
        let r: Record = decode(line)?;
        if r.kind.as_deref() != Some("session_meta") {
            return None;
        }
        let p = r.payload.unwrap_or_default();
        let text = |k: &str| p.get(k).and_then(Value::as_str).map(str::to_owned);
        let subagent = p
            .get("source")
            .and_then(|s| s.get("subagent"))
            .is_some_and(|v| !matches!(v, Value::Null | Value::Bool(false)));
        Some(if text("originator").as_deref() == Some("ttyl") {
            Read::Own
        } else if subagent {
            Read::Skip(Skip::Subagent)
        } else {
            match text("id") {
                Some(id) => Read::Session {
                    id,
                    cwd: text("cwd"),
                    entrypoint: None,
                },
                None => Read::Skip(Skip::Unreadable),
            }
        })
    })
    .unwrap_or(Read::Skip(Skip::NoFolder))
}

/// Each thread's project root, as a copy of `state_5.sqlite` had them, and
/// the stamp of the files that copy was taken from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(super) struct Roots {
    stamp: String,
    by_thread: HashMap<String, String>,
}

/// Moves each chat in `~/Documents/Codex` to its project's first root, and
/// returns the roots to keep for the next scan.
pub(super) fn place_chats(
    found: &mut [Found],
    cfg: &ScanConfig,
    kept: Option<&Roots>,
) -> Option<Roots> {
    let chats = cfg.home.join("Documents/Codex");
    let is_chat = |f: &Found| {
        f.agent == Agent::Codex && f.folder.as_ref().is_some_and(|p| p.starts_with(&chats))
    };
    if !found.iter().any(is_chat) {
        return kept.cloned();
    }
    let roots = roots(&cfg.codex_home, &cfg.data_dir.join("scan/codex"), kept)?;
    for f in found.iter_mut().filter(|f| is_chat(f)) {
        if let Some(root) = roots.by_thread.get(&f.native_id) {
            f.folder = Some(PathBuf::from(root));
        }
    }
    Some(roots)
}

fn roots(home: &Path, copy_dir: &Path, kept: Option<&Roots>) -> Option<Roots> {
    let db = home.join("state_5.sqlite");
    let wal = home.join("state_5.sqlite-wal");
    let stamp = [&db, &wal]
        .map(|p| {
            std::fs::metadata(p)
                .map(|m| stamp_of(&m))
                .unwrap_or_default()
        })
        .join("|");
    std::fs::metadata(&db).ok()?;
    if let Some(k) = kept.filter(|k| k.stamp == stamp) {
        return Some(k.clone());
    }
    std::fs::create_dir_all(copy_dir).ok()?;
    let copy = copy_dir.join("state_5.sqlite");
    for suffix in ["-wal", "-shm"] {
        let _ = std::fs::remove_file(copy_dir.join(format!("state_5.sqlite{suffix}")));
    }
    std::fs::copy(&db, &copy).ok()?;
    if wal.exists() {
        std::fs::copy(&wal, copy_dir.join("state_5.sqlite-wal")).ok()?;
    }
    let conn = rusqlite::Connection::open(&copy).ok()?;
    let mut stmt = conn
        .prepare(
            "SELECT t.id, (SELECT r.path FROM project_roots r WHERE r.project_id = t.project_id
                           ORDER BY r.position LIMIT 1)
             FROM threads t",
        )
        .ok()?;
    let by_thread = stmt
        .query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })
        .ok()?
        .flatten()
        .filter_map(|(id, root)| Some((id, root?)))
        .collect();
    Some(Roots { stamp, by_thread })
}
