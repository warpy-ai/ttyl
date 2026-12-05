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
        let mut tail = self.tail.lock().unwrap();
        tail.extend(chunk);
        let mut over = tail.len().saturating_sub(TAIL);
        // Cut on a character's first byte, so the tail stays valid UTF-8.
        while tail.get(over).is_some_and(|b| b & 0xC0 == 0x80) {
            over += 1;
        }
        tail.drain(..over);
        let _ = self.out.send(chunk.into());
    }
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
        if id.is_empty() || id.len() > MAX_ID {
            return Err("step id is missing or too long".into());
        }
        if chunk.is_empty() {
            return Ok(());
        }
        let step = {
            let mut mates = self.mates.lock().unwrap();
            let steps = mates.entry(mate_id.to_owned()).or_default();
            match steps.iter().find(|(s, _)| s == id) {
                Some((_, step)) => step.clone(),
                None => {
                    let step = Arc::new(StepOutput::new());
                    steps.push_back((id.to_owned(), step.clone()));
                    if steps.len() > STEPS_PER_MATE {
                        steps.pop_front();
                    }
                    step
                }
            }
        };
        step.append(chunk.as_bytes());
        Ok(())
    }

    /// A step's output, if ttyld still has it.
    pub fn get(&self, mate_id: &str, id: &str) -> Option<Arc<StepOutput>> {
        let mates = self.mates.lock().unwrap();
        mates
            .get(mate_id)?
            .iter()
            .find(|(s, _)| s == id)
            .map(|(_, step)| step.clone())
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
        let step = all.get("c_1", "toolu_1").unwrap();
        let (back, mut rx) = step.attach();
        assert_eq!(back, b"compiling\n");
        all.append("c_1", "toolu_1", "ok\n").unwrap();
        assert_eq!(&*rx.recv().await.unwrap(), b"ok\n");
        assert!(all.get("c_1", "toolu_2").is_none());
        assert!(all.get("c_2", "toolu_1").is_none());
    }

    #[test]
    fn the_tail_is_bounded_and_stays_valid_utf8() {
        let all = StepOutputs::default();
        all.append("c_1", "t", &"é".repeat(TAIL)).unwrap();
        let (back, _) = all.get("c_1", "t").unwrap().attach();
        assert!(back.len() <= TAIL);
        assert!(String::from_utf8(back).is_ok());
    }

    #[test]
    fn a_mate_keeps_its_newest_steps() {
        let all = StepOutputs::default();
        for i in 0..=STEPS_PER_MATE {
            all.append("c_1", &format!("t{i}"), "x").unwrap();
        }
        assert!(all.get("c_1", "t0").is_none());
        assert!(all.get("c_1", &format!("t{STEPS_PER_MATE}")).is_some());
        assert!(all.append("c_1", "", "x").is_err());
    }
}
