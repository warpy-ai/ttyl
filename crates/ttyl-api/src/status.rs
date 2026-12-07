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
    pub fn urgency(self) -> u8 {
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

    #[test]
    fn ask_is_most_urgent() {
        let mut all = [
            Status::Waiting,
            Status::Error,
            Status::Running,
            Status::Ask,
            Status::Stalled,
        ];
        all.sort_by_key(|s| std::cmp::Reverse(s.urgency()));
        assert_eq!(all[0], Status::Ask);
        assert_eq!(all[1], Status::Error);
    }
}
