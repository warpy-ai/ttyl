//! What a mate's running commands print, live. The worker sends a step's
//! output as `step_output` frames; ttyld keeps a bounded tail per step and
//! passes new output to whoever has that step open. None of it goes on the
//! event stream, so a chatty build never pushes events out of the resume
//! ring (stream.rs), and nobody pays for output they aren't looking at.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

use tokio::sync::broadcast;

/// Output kept per step for whoever opens it later.
pub const TAIL: usize = 64 * 1024;
/// Steps kept per mate, newest kept.
pub const STEPS_PER_MATE: usize = 32;
/// Step ids are tool call ids: short.
pub const MAX_ID: usize = 128;

/// One step's output.
pub struct StepOutput {
    tail: Mutex<VecDeque<u8>>,
    out: broadcast::Sender<Arc<[u8]>>,
}

impl StepOutput {
    fn new() -> Self {
        Self {
            tail: Mutex::new(VecDeque::new()),
            out: broadcast::channel(256).0,
        }
    }

    /// What it printed so far (up to [`TAIL`]) and a receiver for what
    /// comes next, taken together so nothing falls between them.
    pub fn attach(&self) -> (Vec<u8>, broadcast::Receiver<Arc<[u8]>>) {
        let tail = self.tail.lock().unwrap();
        let rx = self.out.subscribe();
        (tail.iter().copied().collect(), rx)
    }

    fn append(&self, chunk: &[u8]) {
        // A chunk bigger than the tail is cut to its end first, so neither
        // the tail nor a lagging viewer's queue ever holds more than that.
        let chunk = &chunk[utf8_cut(chunk, chunk.len().saturating_sub(TAIL))..];
        let mut tail = self.tail.lock().unwrap();
        tail.extend(chunk);
        let over = tail.len().saturating_sub(TAIL);
        let over = utf8_cut(tail.make_contiguous(), over);
        tail.drain(..over);
        let _ = self.out.send(chunk.into());
    }
}

/// `at`, moved forward to a character's first byte, so what follows stays
/// valid UTF-8.
fn utf8_cut(bytes: &[u8], mut at: usize) -> usize {
    while bytes.get(at).is_some_and(|b| b & 0xC0 == 0x80) {
        at += 1;
    }
    at
}

/// One mate's steps, oldest first, by step id.
type Steps = VecDeque<(String, Arc<StepOutput>)>;

/// Every mate's step output, by mate then step id.
#[derive(Default)]
pub struct StepOutputs {
    mates: Mutex<HashMap<String, Steps>>,
}

impl StepOutputs {
    /// Adds to a step's output, starting it on its first chunk.
    pub fn append(&self, mate_id: &str, id: &str, chunk: &str) -> Result<(), String> {
        if chunk.is_empty() {
            return Ok(());
        }
        self.open(mate_id, id)?.append(chunk.as_bytes());
        Ok(())
    }

    /// A step's output, started empty when none came yet, so a row opened
    /// before its command prints anything still gets the first line.
    pub fn open(&self, mate_id: &str, id: &str) -> Result<Arc<StepOutput>, String> {
        if id.is_empty() || id.len() > MAX_ID {
            return Err("step id is missing or too long".into());
        }
        let mut mates = self.mates.lock().unwrap();
        let steps = mates.entry(mate_id.to_owned()).or_default();
        if let Some((_, step)) = steps.iter().find(|(s, _)| s == id) {
            return Ok(step.clone());
        }
        let step = Arc::new(StepOutput::new());
        steps.push_back((id.to_owned(), step.clone()));
        if steps.len() > STEPS_PER_MATE {
            steps.pop_front();
        }
        Ok(step)
    }

    /// Whether ttyld has output for the step (tests).
    #[cfg(test)]
    pub fn has(&self, mate_id: &str, id: &str) -> bool {
        let mates = self.mates.lock().unwrap();
        mates
            .get(mate_id)
            .is_some_and(|s| s.iter().any(|(s, _)| s == id))
    }

    /// Drops a mate's output: it was closed.
    pub fn forget(&self, mate_id: &str) {
        self.mates.lock().unwrap().remove(mate_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn output_is_kept_as_a_tail_and_sent_to_whoever_attached() {
        let all = StepOutputs::default();
        all.append("c_1", "toolu_1", "compiling\n").unwrap();
        let (back, mut rx) = all.open("c_1", "toolu_1").unwrap().attach();
        assert_eq!(back, b"compiling\n");
        all.append("c_1", "toolu_1", "ok\n").unwrap();
        assert_eq!(&*rx.recv().await.unwrap(), b"ok\n");
        assert!(!all.has("c_2", "toolu_1"));
    }

    #[tokio::test]
    async fn a_step_opened_before_it_prints_gets_its_first_output() {
        let all = StepOutputs::default();
        let (back, mut rx) = all.open("c_1", "toolu_1").unwrap().attach();
        assert!(back.is_empty());
        all.append("c_1", "toolu_1", "first\n").unwrap();
        assert_eq!(&*rx.recv().await.unwrap(), b"first\n");
    }

    #[tokio::test]
    async fn a_huge_chunk_is_cut_to_the_tail_before_it_is_kept_or_sent() {
        let all = StepOutputs::default();
        let step = all.open("c_1", "t").unwrap();
        let (_, mut rx) = step.attach();
        let chunk = format!("a{}", "é".repeat(TAIL));
        all.append("c_1", "t", &chunk).unwrap();
        let sent = rx.recv().await.unwrap();
        assert!(sent.len() <= TAIL);
        assert!(std::str::from_utf8(&sent).is_ok());
        let (back, _) = step.attach();
        assert!(back.len() <= TAIL);
        assert!(String::from_utf8(back).is_ok());
        assert!(step.tail.lock().unwrap().capacity() < 4 * TAIL);
    }

    #[test]
    fn the_tail_stays_valid_utf8_across_many_chunks() {
        let all = StepOutputs::default();
        all.append("c_1", "t", "a").unwrap();
        for _ in 0..TAIL / 2 {
            all.append("c_1", "t", "é").unwrap();
        }
        all.append("c_1", "t", "é").unwrap();
        let (back, _) = all.open("c_1", "t").unwrap().attach();
        assert!(back.len() <= TAIL);
        assert!(String::from_utf8(back).is_ok());
    }

    #[test]
    fn a_mate_keeps_its_newest_steps() {
        let all = StepOutputs::default();
        for i in 0..=STEPS_PER_MATE {
            all.append("c_1", &format!("t{i}"), "x").unwrap();
        }
        assert!(!all.has("c_1", "t0"));
        assert!(all.has("c_1", &format!("t{STEPS_PER_MATE}")));
        assert!(all.append("c_1", "", "x").is_err());
    }
}
