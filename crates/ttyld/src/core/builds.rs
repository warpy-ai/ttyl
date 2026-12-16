//! A machine-wide limit on heavy builds (#825). Ten mates each running
//! `cargo test` or `xcodebuild` throttled a 16 GB Mac, so a worker asks for
//! a slot before it runs one (the Bash hook in `channel/src/sdk.ts`) and
//! gives it back after. At most [`most`] run at once; a worker told to wait
//! asks again. A slot whose holder is gone (asleep, closed, crashed) or that
//! was never given back goes after [`STALE_MS`], so a lost release can't
//! hold the machine up.

use ttyl_api::channel::DaemonFrame;

use super::{now_ms, Core};

/// Builds that may run at once unless `TTYL_MAX_BUILDS` says otherwise.
pub(super) const DEFAULT_MOST: usize = 2;
/// A build slot older than this is taken for lost.
pub(super) const STALE_MS: i64 = 90 * 60_000;

pub(super) fn most() -> usize {
    std::env::var("TTYL_MAX_BUILDS")
        .ok()
        .and_then(|v| v.trim().parse().ok())
        .filter(|n| *n > 0)
        .unwrap_or(DEFAULT_MOST)
}

#[derive(Debug, Clone)]
struct Slot {
    token: String,
    mate_id: String,
    since: i64,
}

#[derive(Debug, Default)]
pub(super) struct Builds {
    slots: Vec<Slot>,
    next: u64,
}

impl Builds {
    /// Takes a slot for `mate_id` unless `most` are held by mates in `awake`
    /// (a holder not in it, or past [`STALE_MS`], is dropped first). `Err` is
    /// how many run.
    pub(super) fn acquire(
        &mut self,
        mate_id: &str,
        most: usize,
        awake: impl Fn(&str) -> bool,
        now: i64,
    ) -> Result<String, usize> {
        self.slots
            .retain(|s| now - s.since < STALE_MS && awake(&s.mate_id));
        if self.slots.len() >= most {
            return Err(self.slots.len());
        }
        self.next += 1;
        let token = format!("b{}", self.next);
        self.slots.push(Slot {
            token: token.clone(),
            mate_id: mate_id.into(),
            since: now,
        });
        Ok(token)
    }

    /// Gives a slot back. Only its holder may.
    pub(super) fn release(&mut self, mate_id: &str, token: &str) -> bool {
        let before = self.slots.len();
        self.slots
            .retain(|s| !(s.token == token && s.mate_id == mate_id));
        self.slots.len() != before
    }
}

impl Core {
    /// The `BuildSlot` frame from a worker's channel.
    pub fn on_build_slot(
        &self,
        id: &str,
        conn: u64,
        req: u64,
        action: &str,
        command: Option<&str>,
        token: Option<&str>,
    ) -> DaemonFrame {
        let fail = |e: &str| DaemonFrame::Ack {
            req,
            ok: false,
            error: Some(e.into()),
            artifact: None,
        };
        let mut inner = self.lock();
        let current = inner
            .live
            .get(id)
            .and_then(|l| l.channel.as_ref())
            .map(|c| c.0);
        if current != Some(conn) {
            return fail("this session was replaced");
        }
        let now = now_ms();
        match action {
            "acquire" => {
                let most = most();
                let awake: std::collections::HashSet<String> = inner
                    .live
                    .values()
                    .filter(|l| !l.closing && l.asleep.is_none())
                    .map(|l| l.rec.id.clone())
                    .collect();
                let r = inner.builds.acquire(id, most, |m| awake.contains(m), now);
                tracing::debug!(
                    "build slot for {id} ({}): {r:?}",
                    command.unwrap_or("").chars().take(80).collect::<String>()
                );
                DaemonFrame::Answer {
                    req,
                    text: match r {
                        Ok(t) => format!("granted:{t}"),
                        Err(n) => format!("wait:{n}/{most}"),
                    },
                }
            }
            "release" => {
                inner.builds.release(id, token.unwrap_or(""));
                DaemonFrame::Answer {
                    req,
                    text: "ok".into(),
                }
            }
            _ => fail("action is `acquire` or `release`"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all(_: &str) -> bool {
        true
    }

    #[test]
    fn at_most_n_run_and_a_release_makes_room() {
        let mut b = Builds::default();
        let a = b.acquire("m1", 2, all, 0).unwrap();
        b.acquire("m2", 2, all, 0).unwrap();
        assert_eq!(b.acquire("m3", 2, all, 0), Err(2));
        // Only the holder can give a slot back.
        assert!(!b.release("m3", &a));
        assert!(b.release("m1", &a));
        assert!(b.acquire("m3", 2, all, 0).is_ok());
    }

    #[test]
    fn a_holder_that_slept_or_a_slot_never_returned_frees_its_place() {
        let mut b = Builds::default();
        b.acquire("m1", 1, all, 0).unwrap();
        assert!(b.acquire("m2", 1, |m| m != "m1", 1).is_ok());
        let mut b = Builds::default();
        b.acquire("m1", 1, all, 0).unwrap();
        assert_eq!(b.acquire("m2", 1, all, STALE_MS - 1), Err(1));
        assert!(b.acquire("m2", 1, all, STALE_MS).is_ok());
    }
}
