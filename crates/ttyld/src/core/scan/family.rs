//! Cursor and Grok Build sessions. `meta.json` names the folder.
//! Cursor's transcript is `store.db`. Grok Build's, under
//! `agent-host-daemon/sessions`, is `session.sqlite`. `initialize` often
//! offers no session list, so the import reads the files. Each home is a
//! row of [`crate::agents::CURSOR_FAMILY`], and that row names its
//! directories.

use std::path::{Path, PathBuf};

use rusqlite::OpenFlags;
use serde::Deserialize;
use serde_json::Value;

use crate::core::backlog::{History, HistoryState};

use super::{said, text_of, Budget, Conversation, Read, Said, Skip};

/// Every `meta.json` under the session directories of family row `id`.
pub(super) fn files(root: &Path, id: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let Some(source) = crate::agents::family_source(id) else {
        return out;
    };
    for dir in source.session_roots {
        collect(&root.join(dir), &mut out);
    }
    out
}

/// `acp-sessions/<id>/meta.json`, or `chats/<hash>/<id>/meta.json`.
fn collect(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in super::entries(dir) {
        let path = entry.path();
        let meta = path.join("meta.json");
        if meta.is_file() {
            out.push(meta);
            continue;
        }
        if !path.is_dir() {
            continue;
        }
        for child in super::entries(&path) {
            let meta = child.path().join("meta.json");
            if meta.is_file() {
                out.push(meta);
            }
        }
    }
}

#[derive(Deserialize)]
struct Meta {
    cwd: Option<String>,
    /// Grok Build names the workspace here. The first path is the folder.
    #[serde(rename = "workspacePaths")]
    workspace_paths: Option<Vec<String>>,
    title: Option<String>,
    #[serde(rename = "hasConversation")]
    has_conversation: Option<bool>,
}

fn folder_of(meta: &Meta) -> Option<String> {
    meta.cwd
        .iter()
        .chain(meta.workspace_paths.iter().flatten())
        .find(|path| !path.is_empty())
        .cloned()
}

pub(super) fn read(path: &Path, budget: &mut Budget) -> Read {
    let Ok(bytes) = std::fs::read(path) else {
        return Read::Skip(Skip::Unreadable);
    };
    budget.spent += bytes.len() as u64;
    if bytes.len() as u64 > super::MAX_RECORD {
        return Read::Skip(Skip::TooLong);
    }
    let Ok(meta) = serde_json::from_slice::<Meta>(&bytes) else {
        return Read::Skip(Skip::Unreadable);
    };
    if meta.has_conversation == Some(false) {
        return Read::Skip(Skip::Empty);
    }
    let Some(id) = path
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|s| s.to_str())
        .filter(|id| is_uuid(id))
    else {
        return Read::Skip(Skip::NotResumable);
    };
    let Some(cwd) = folder_of(&meta) else {
        return Read::Skip(Skip::NoFolder);
    };
    Read::Session {
        id: id.to_owned(),
        cwd: Some(cwd),
        entrypoint: None,
    }
}

pub(super) fn conversation(path: &Path, folder: &Path) -> std::io::Result<Conversation> {
    let bytes = std::fs::read(path)?;
    let meta: Meta = serde_json::from_slice(&bytes).unwrap_or(Meta {
        cwd: None,
        workspace_paths: None,
        title: None,
        has_conversation: None,
    });
    let title = meta.title.filter(|t| !t.trim().is_empty());
    let (messages, from_db) = transcript(path).unwrap_or((Vec::new(), 0));
    let history = if messages.iter().any(|m| m.owner) {
        History {
            messages,
            state: HistoryState::Full,
        }
    } else {
        History {
            messages: Vec::new(),
            state: HistoryState::Pending,
        }
    };
    Ok(Conversation {
        folder: folder.to_path_buf(),
        carries: Vec::new(),
        title,
        history,
        read: bytes.len() as u64 + from_db,
    })
}

/// Cursor's `store.db`, then Grok Build's `session.sqlite`. `None` only when
/// neither file can be read. Encrypted and non-JSON blobs are skipped.
fn transcript(meta: &Path) -> Option<(Vec<Said>, u64)> {
    let store = meta.with_file_name("store.db");
    if let Some(read) = blobs(&store, "SELECT data FROM blobs ORDER BY rowid") {
        return Some(read);
    }
    let session = meta.with_file_name("session.sqlite");
    blobs(
        &session,
        "SELECT value FROM cursorDiskKV WHERE key LIKE 'agentKv:blob:%' ORDER BY rowid",
    )
}

/// User and assistant text in blob order.
fn blobs(path: &Path, sql: &str) -> Option<(Vec<Said>, u64)> {
    let conn =
        rusqlite::Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    let mut stmt = conn.prepare(sql).ok()?;
    let rows = stmt.query_map([], |row| row.get::<_, Vec<u8>>(0)).ok()?;
    let mut messages = Vec::new();
    let mut read = 0u64;
    for data in rows.flatten() {
        read += data.len() as u64;
        let Ok(value) = serde_json::from_slice::<Value>(&data) else {
            continue;
        };
        let Some(role) = value.get("role").and_then(Value::as_str) else {
            continue;
        };
        let owner = match role {
            "user" => true,
            "assistant" => false,
            _ => continue,
        };
        if let Some(message) = said(owner, &text_of(value.get("content")), 0) {
            messages.push(message);
        }
    }
    Some((messages, read))
}

fn is_uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}
