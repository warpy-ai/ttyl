//! Frames exchanged between `clippyd` and a `clippy-channel` over the local
//! WebSocket. JSON, internally tagged by `type`.
//!
//! The channel must send [`ChannelFrame::Hello`] first. `clippyd` answers
//! with [`DaemonFrame::Welcome`] or closes the socket. Frames that carry a
//! `req` number get exactly one [`DaemonFrame::Ack`] with the same number.

use serde::{Deserialize, Serialize};

use crate::ChannelState;

pub const PROTOCOL_VERSION: u32 = 1;

/// Channel to daemon.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ChannelFrame {
    Hello {
        clippy_id: String,
        secret: String,
        version: u32,
    },
    Reply {
        req: u64,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        msg_id: Option<String>,
        /// Up to three short suggested answers when the reply is a question.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        options: Vec<String>,
        /// What to say out loud when the owner has spoken replies on: plain
        /// sentences, no markdown. The app falls back to a cleaned `text`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        speak: Option<String>,
    },
    SetStatus {
        req: u64,
        state: ChannelState,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        note: Option<String>,
    },
    Pass {
        req: u64,
        msg_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    SuggestName {
        req: u64,
        name: String,
    },
    SendFile {
        req: u64,
        name: String,
        /// File contents, base64 (standard alphabet, padded).
        data_b64: String,
    },
    /// Asks for a desktop notification outside a reply. Rate limited by
    /// `clippyd`; the ack says why when one is refused.
    Notify {
        req: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        body: String,
    },
    /// Claude Code asked for permission to run a tool. Every field is
    /// untrusted text and is shown as plain text only.
    PermissionRequest {
        request_id: String,
        tool_name: String,
        description: String,
        input_preview: String,
    },
}

/// Daemon to channel.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DaemonFrame {
    Welcome {
        clippy_id: String,
    },
    /// A message for the session, emitted as `notifications/claude/channel`.
    Event {
        content: String,
        meta: EventMeta,
    },
    PermissionVerdict {
        request_id: String,
        behavior: Behavior,
    },
    Ack {
        req: u64,
        ok: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
}

/// Channel event meta. Claude Code only accepts string values and keys made
/// of letters, digits and underscores.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EventMeta {
    pub clippy_id: String,
    pub msg_id: String,
    pub kind: EventKind,
    pub sender: String,
    /// Set when one message went to several clippys.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    /// Human-readable list of every recipient, e.g. `#1 research, #2 code`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recipients: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EventKind {
    Chat,
    Routine,
    /// Sent by `clippyd` itself: the stalled nudge or the closing turn.
    System,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Behavior {
    Allow,
    Deny,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn channel_frames_match_wire_format() {
        let f: ChannelFrame = serde_json::from_value(json!({
            "type": "set_status", "req": 3, "state": "working", "note": "reading 4 files"
        }))
        .unwrap();
        assert_eq!(
            f,
            ChannelFrame::SetStatus {
                req: 3,
                state: ChannelState::Working,
                note: Some("reading 4 files".into())
            }
        );
        let f: ChannelFrame =
            serde_json::from_value(json!({"type": "reply", "req": 1, "text": "hi"})).unwrap();
        assert!(matches!(
            f,
            ChannelFrame::Reply {
                msg_id: None,
                speak: None,
                ..
            }
        ));
        let f: ChannelFrame =
            serde_json::from_value(json!({"type": "notify", "req": 2, "body": "deploy is live"}))
                .unwrap();
        assert_eq!(
            f,
            ChannelFrame::Notify {
                req: 2,
                title: None,
                body: "deploy is live".into()
            }
        );
    }

    #[test]
    fn daemon_frames_match_wire_format() {
        let f = DaemonFrame::Event {
            content: "hello".into(),
            meta: EventMeta {
                clippy_id: "c1".into(),
                msg_id: "m1".into(),
                kind: EventKind::Chat,
                sender: "owner".into(),
                group: None,
                recipients: None,
            },
        };
        assert_eq!(
            serde_json::to_value(&f).unwrap(),
            json!({
                "type": "event",
                "content": "hello",
                "meta": {"clippy_id": "c1", "msg_id": "m1", "kind": "chat", "sender": "owner"}
            })
        );
        let v = DaemonFrame::PermissionVerdict {
            request_id: "abcde".into(),
            behavior: Behavior::Deny,
        };
        assert_eq!(
            serde_json::to_value(&v).unwrap(),
            json!({"type": "permission_verdict", "request_id": "abcde", "behavior": "deny"})
        );
    }
}
