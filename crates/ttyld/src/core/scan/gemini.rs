//! Gemini CLI's sessions: `<home>/tmp/<name>/chats/*`. `projects.json` maps
//! each folder to its `<name>`; older ones are named by the sha256 of the
//! folder's path. The scan never starts Gemini CLI: starting it registers
//! a project and writes a chat.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::{
    decode, each_line, entries, ms_of, read_top, said, text_of, Budget, Conversation, Keep, Read,
    Skip,
};

pub(super) fn files(home: &Path) -> Vec<PathBuf> {
    entries(&home.join("tmp"))
        .into_iter()
        .flat_map(|project| entries(&project.path().join("chats")))
        .map(|e| e.path())
        .collect()
}

/// Each `tmp/<name>` folder's project folder.
pub(super) fn folders(home: &Path) -> HashMap<String, PathBuf> {
    #[derive(Deserialize)]
    struct Projects {
        #[serde(default)]
        projects: HashMap<String, String>,
    }
    let projects = std::fs::read(home.join("projects.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<Projects>(&b).ok())
        .map(|p| p.projects)
        .unwrap_or_default();
    let mut out = HashMap::new();
    for (folder, name) in projects {
        let hash: String = Sha256::digest(folder.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        out.insert(name, PathBuf::from(&folder));
        out.insert(hash, PathBuf::from(folder));
    }
    out
}

/// The project folder of a chat at `tmp/<name>/chats/<file>`.
pub(super) fn folder(chat: &Path, folders: &HashMap<String, PathBuf>) -> Option<PathBuf> {
    let name = chat.parent()?.parent()?.file_name()?.to_str()?;
    folders.get(name).cloned()
}

#[derive(Deserialize)]
struct Record {
    #[serde(rename = "sessionId")]
    session_id: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    content: Option<Value>,
    timestamp: Option<String>,
}

/// The whole chat at `path` of a session in `folder`: the owner's messages
/// and Gemini's text replies.
pub(super) fn conversation(path: &Path, folder: &Path) -> std::io::Result<Conversation> {
    let mut keep = Keep::default();
    let mut at = 0;
    let read = each_line(path, |line| {
        let Some(r) = decode::<Record>(line) else {
            return;
        };
        let owner = match r.kind.as_deref() {
            Some("user") => true,
            Some("gemini") => false,
            _ => return,
        };
        at = ms_of(r.timestamp.as_deref()).unwrap_or(at);
        keep.extend(said(owner, &text_of(r.content.as_ref()), at));
    })?;
    Ok(Conversation {
        folder: folder.to_path_buf(),
        carries: Vec::new(),
        title: None,
        history: keep.done(),
        read,
    })
}

/// The session id from the chat's first record, once an owner message
/// follows it.
pub(super) fn read(path: &Path, budget: &mut Budget) -> Read {
    let mut id: Option<String> = None;
    let out = read_top(path, budget, |line| {
        let r: Record = decode(line)?;
        if id.is_none() {
            id = r.session_id;
        }
        let owner = r.kind.as_deref() == Some("user") && has_text(r.content.as_ref());
        owner.then(|| id.clone()).flatten().map(|id| Read::Session {
            id,
            cwd: None,
            entrypoint: None,
        })
    });
    out.unwrap_or(match id {
        Some(_) => Read::Skip(Skip::Empty),
        None => Read::Skip(Skip::Unreadable),
    })
}

fn has_text(content: Option<&Value>) -> bool {
    match content {
        Some(Value::String(s)) => !s.trim().is_empty(),
        Some(Value::Array(parts)) => parts.iter().any(|p| {
            p.get("text")
                .and_then(Value::as_str)
                .is_some_and(|t| !t.trim().is_empty())
        }),
        _ => false,
    }
}
