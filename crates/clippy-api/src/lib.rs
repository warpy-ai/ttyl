//! Types shared by `clippyd`, `clippy-channel` and the Clippy desktop app.
//!
//! Everything that crosses a process boundary lives here so the wire format
//! has one definition. The channel is written in TypeScript and mirrors the
//! [`channel`] module by hand in `channel/src/protocol.ts`, and the
//! end-to-end test in `channel/test` runs the two against each other.

pub mod api;
pub mod channel;
pub mod emoji;
pub mod name;
pub mod status;

pub use emoji::sanitize_emoji;
pub use name::{validate_name, NameError};
pub use status::{ChannelState, Status};

/// Maximum number of clippys open at once (the size of the dock).
pub const MAX_OPEN_CLIPPYS: u32 = 9;
