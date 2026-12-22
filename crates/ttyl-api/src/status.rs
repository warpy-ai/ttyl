use serde::{Deserialize, Serialize};

/// A mate's status as shown on its dock icon.
///
/// `ttyld` derives it from facts (see `ttyld::status`); the mate's own
/// `set_status` calls are only one of those facts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Running,
    Waiting,
    Ask,
    Stalled,
    Error,
    /// Its host is offline (docs/HOSTS.md): the hub can't see it, though
    /// it may still be working. Only a hub's peer mates have it.
    Unreachable,
}

impl Status {
    /// Urgency used by the menu bar icon: `ask` beats `error`, which beats
    /// everything else.
    pub const fn urgency(self) -> u8 {
        match self {
            Status::Ask => 4,
            Status::Error => 3,
            Status::Stalled => 2,
            Status::Running => 1,
            Status::Waiting | Status::Unreachable => 0,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Status::Running => "running",
            Status::Waiting => "waiting",
            Status::Ask => "ask",
            Status::Stalled => "stalled",
            Status::Error => "error",
            Status::Unreachable => "unreachable",
        }
    }
}

// Ask comes first and Error comes second for the complete Status domain.
const _: () = {
    assert!(Status::Ask.urgency() > Status::Error.urgency());
    assert!(Status::Error.urgency() > Status::Stalled.urgency());
    assert!(Status::Error.urgency() > Status::Running.urgency());
    assert!(Status::Error.urgency() > Status::Waiting.urgency());
    assert!(Status::Error.urgency() > Status::Unreachable.urgency());
};

/// The state a mate reports through the `set_status` channel tool.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChannelState {
    Working,
    Blocked,
    Done,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_lowercase() {
        assert_eq!(serde_json::to_string(&Status::Ask).unwrap(), "\"ask\"");
        assert_eq!(
            serde_json::from_str::<ChannelState>("\"blocked\"").unwrap(),
            ChannelState::Blocked
        );
    }
}
