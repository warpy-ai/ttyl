//! Types shared by `ttyld`, `ttyl-channel` and the ttyl desktop app.
//!
//! Everything that crosses a process boundary lives here so the wire format
//! has one definition. The channel is written in TypeScript and mirrors the
//! [`channel`] module by hand in `channel/src/protocol.ts`, and the
//! end-to-end test in `channel/test` runs the two against each other.

pub mod api;
pub mod channel;
pub mod emoji;
pub mod i18n;
pub mod name;
pub mod status;

pub use emoji::sanitize_emoji;
pub use name::{validate_name, NameError};
pub use status::{ChannelState, Status};

/// Maximum number of mates open at once (the size of the dock).
pub const MAX_OPEN_MATES: u32 = 9;

/// Helpers one mate can have running at once.
pub const MAX_HELPERS: usize = 4;

/// Subagents ttyld remembers per mate, newest kept.
pub const MAX_SUBAGENTS: usize = 24;

/// Transcript lines ttyld keeps per subagent, newest kept.
pub const MAX_SUBAGENT_ENTRIES: usize = 400;
