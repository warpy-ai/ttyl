//! The parts of the desktop shell that don't need macOS: turning replies
//! into speech, choosing voices, and deciding which notifications to show.
//! The shell (app/src-tauri) does the talking to the system; this crate is
//! plain functions so it builds and tests on Linux CI.

pub mod alerts;
pub mod speech;
