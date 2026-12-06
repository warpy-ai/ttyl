//! Types shared by `ttyld`, `ttyl-channel` and the ttyl desktop app.
//!
//! Everything that crosses a process boundary lives here so the wire format
//! has one definition. The channel is written in TypeScript and mirrors the
//! [`channel`] module by hand in `channel/src/protocol.ts`, and the
//! end-to-end test in `channel/test` runs the two against each other.

pub mod api;
pub mod channel;
pub mod emoji;
pub mod frame;
pub mod i18n;
pub mod name;
pub mod status;

pub use emoji::sanitize_emoji;
pub use name::{validate_name, NameError};
pub use status::{ChannelState, Status};

/// Sessions running at once: mates whose worker is up, helpers aside
/// (docs/BEHAVIOR.md, "How many mates"). A mate that starts or wakes past
/// it puts the oldest idle one to sleep. Mates themselves aren't capped.
pub const MAX_RUNNING: u32 = 9;

/// What ttyld's API offers, as a number the app checks at
/// `GET /v1/version`: a ttyld below the app's level is an older build
/// (still running from before an update), which the app restarts. Bump it
/// whenever the app starts calling an endpoint older ttylds lack.
///
/// 2: the coding team per workspace (`/v1/workspaces/{n}/team`).
/// 3: live turns (`activity` channel frames, `/v1/mates/{id}/turns`).
/// 4: session terminals (`/v1/mates/{id}/terms`, `/v1/terms/{id}/io`).
/// 5: archiving mates (`/v1/mates/{id}/archive`, `/v1/archived`) and
///    settled sessions (`/v1/sessions/settled`).
pub const API_LEVEL: u32 = 5;

/// The lowest client API level this ttyld still supports over `/v1/stream`.
/// Sent in `hello` so an older phone app can tell the owner to update.
pub const MIN_CLIENT_LEVEL: u32 = 1;

/// A fingerprint of the wire types (api.rs, channel.rs, status.rs), from
/// build.rs. A ttyld whose fingerprint differs from the app's was built from
/// other sources: an older install still running after an update, whose
/// channel would refuse frames it doesn't know (as `activity` was). The app
/// restarts it, as it does a lower `API_LEVEL`.
pub const API_SCHEMA: &str = env!("TTYL_API_SCHEMA");

/// Helpers one mate can have running at once.
pub const MAX_HELPERS: usize = 4;

/// Subagents ttyld remembers per mate, newest kept.
pub const MAX_SUBAGENTS: usize = 24;

/// Transcript lines ttyld keeps per subagent, newest kept.
pub const MAX_SUBAGENT_ENTRIES: usize = 400;
