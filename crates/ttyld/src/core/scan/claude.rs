//! Claude Code's sessions: `<home>/projects/<slug>/<session id>.jsonl`. The
//! slug is lossy, so the folder is the first `cwd` a record carries.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::Value;

use super::{
    decode, each_line, entries, find, ms_of, read_top, said, text_of, Budget, Conversation, Keep,
    Read, Said, Skip,
};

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

/// A record [`conversation`] reads.
#[derive(Deserialize)]
struct Turn {
    #[serde(rename = "type")]
    kind: Option<String>,
    #[serde(rename = "isSidechain", default)]
    sidechain: bool,
    #[serde(rename = "isMeta", default)]
    meta: bool,
    #[serde(rename = "isCompactSummary", default)]
    compact: bool,
    /// An error from the API in the agent's place, not a reply.
    #[serde(rename = "isApiErrorMessage", default)]
    api_error: bool,
    timestamp: Option<String>,
    message: Option<Message>,
    #[serde(rename = "customTitle")]
    custom_title: Option<String>,
    #[serde(rename = "aiTitle")]
    ai_title: Option<String>,
    #[serde(rename = "relocatedCwd")]
    relocated: Option<String>,
    /// A `derived-from` record's older sessions.
    sessions: Option<Vec<Value>>,
}

#[derive(Deserialize)]
struct Message {
    id: Option<String>,
    content: Option<Value>,
}

/// The records [`conversation`] decodes. The rest it only searches for the
/// session ids they carry.
const KINDS: [&[u8]; 6] = [
    b"\"type\":\"user\"",
    b"\"type\":\"assistant\"",
    b"\"type\":\"custom-title\"",
    b"\"type\":\"ai-title\"",
    b"\"type\":\"relocated\"",
    b"\"type\":\"derived-from\"",
];

/// The whole transcript at `path` of a session that started in `first`:
/// the owner's messages and the agent's text replies, the latest custom
/// title else the AI one, where it resumes, and the older sessions it
/// resumed or forked.
pub(super) fn conversation(path: &Path, first: &Path) -> std::io::Result<Conversation> {
    let own = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    let mut carries = BTreeSet::new();
    let (mut custom, mut ai, mut relocated) = (None, None, None);
    let mut keep = Keep::default();
    let mut at = 0;
    // The agent's reply so far: Claude writes each part of one message,
    // with its id, in a record of its own.
    let mut reply: Option<(Option<String>, Said)> = None;
    let read = each_line(path, |line| {
        ids_in(line, &mut carries);
        if !KINDS.iter().any(|k| find(line, k).is_some()) {
            return;
        }
        let Some(r) = decode::<Turn>(line) else {
            return;
        };
        match r.kind.as_deref() {
            Some("custom-title") => custom = r.custom_title.or(custom.take()),
            Some("ai-title") => ai = r.ai_title.or(ai.take()),
            Some("relocated") => relocated = r.relocated.or(relocated.take()),
            Some("derived-from") => carries.extend(
                r.sessions
                    .unwrap_or_default()
                    .iter()
                    .filter_map(Value::as_str)
                    .filter(|s| is_uuid(s))
                    .map(str::to_owned),
            ),
            Some(kind @ ("user" | "assistant"))
                if !(r.sidechain || r.meta || r.compact || r.api_error) =>
            {
                let Some(m) = r.message else { return };
                at = ms_of(r.timestamp.as_deref()).unwrap_or(at);
                let owner = kind == "user";
                let Some(s) = said(owner, &text_of(m.content.as_ref()), at) else {
                    return;
                };
                match &mut reply {
                    Some((id, so_far)) if !owner && id.is_some() && *id == m.id => {
                        so_far.text.push('\n');
                        so_far.text.push_str(&s.text);
                    }
                    _ => {
                        if let Some((_, done)) = reply.take() {
                            keep.push(done);
                        }
                        match owner {
                            true => keep.push(s),
                            false => reply = Some((m.id, s)),
                        }
                    }
                }
            }
            _ => {}
        }
    })?;
    if let Some((_, done)) = reply {
        keep.push(done);
    }
    carries.remove(own);
    Ok(Conversation {
        folder: resume_folder(path, first, relocated.map(PathBuf::from)),
        carries: carries.into_iter().collect(),
        title: custom.or(ai),
        history: keep.done(),
        read,
    })
}

/// Every session id a record names (`"sessionId":"<uuid>"`), decoding
/// nothing.
fn ids_in(line: &[u8], ids: &mut BTreeSet<String>) {
    const KEY: &[u8] = b"\"sessionId\":\"";
    let mut from = 0;
    while let Some(i) = find(&line[from..], KEY) {
        let start = from + i + KEY.len();
        if let Some(id) = line
            .get(start..start + 36)
            .and_then(|b| std::str::from_utf8(b).ok())
            .filter(|s| is_uuid(s))
        {
            ids.insert(id.to_owned());
        }
        from = start;
    }
}

/// Where a session resumes: the folder it started in, unless its
/// transcript sits under the slug of the folder a `relocated` record moved
/// it to.
fn resume_folder(path: &Path, first: &Path, relocated: Option<PathBuf>) -> PathBuf {
    let under = path.parent().and_then(Path::file_name);
    match relocated {
        Some(moved) if under == Some(slug(&moved).as_ref()) && slug(&moved) != slug(first) => moved,
        _ => first.to_path_buf(),
    }
}

/// A folder's name under `projects/`: every character but a letter, a
/// digit or `-` turned to `-`.
fn slug(folder: &Path) -> String {
    folder
        .to_string_lossy()
        .chars()
        .map(|c| match c.is_ascii_alphanumeric() || c == '-' {
            true => c,
            false => '-',
        })
        .collect()
}

/// `8-4-4-4-12` hex digits: the only ids `--resume` takes.
fn is_uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}
