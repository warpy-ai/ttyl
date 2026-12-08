//! Where startup time goes (issue #476): each step of ttyld's start is
//! timed, and one line at the end says how long each took. A step that
//! creeps up shows in every log, not only when someone profiles.

use std::time::Instant;

/// Times the steps of a start, in order. `step` names the work that is
/// about to begin; the time it took is known when the next step starts.
pub struct Laps {
    begin: Instant,
    last: Instant,
    open: Option<&'static str>,
    done: Vec<(&'static str, u128)>,
}

impl Laps {
    pub fn new() -> Self {
        let now = Instant::now();
        Laps {
            begin: now,
            last: now,
            open: None,
            done: Vec::new(),
        }
    }

    /// Ends the step in progress and starts `name`, also logged at debug.
    pub fn step(&mut self, name: &'static str) {
        self.close();
        tracing::debug!("{name}");
        self.open = Some(name);
    }

    fn close(&mut self) {
        let now = Instant::now();
        if let Some(name) = self.open.take() {
            self.done.push((name, (now - self.last).as_millis()));
        }
        self.last = now;
    }

    /// Ends the last step; the line to log: every step's milliseconds and
    /// the total since [`Laps::new`].
    pub fn finish(&mut self) -> String {
        self.close();
        let steps: Vec<String> = self
            .done
            .iter()
            .map(|(n, ms)| format!("{n} {ms} ms"))
            .collect();
        format!(
            "startup took {} ms: {}",
            self.begin.elapsed().as_millis(),
            steps.join(", ")
        )
    }
}

impl Default for Laps {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_line_lists_each_step_and_the_total() {
        let mut l = Laps::new();
        l.step("opening the database");
        std::thread::sleep(std::time::Duration::from_millis(20));
        l.step("loading the core");
        let line = l.finish();
        assert!(line.starts_with("startup took "), "{line}");
        assert!(line.contains("opening the database "), "{line}");
        assert!(line.contains("loading the core "), "{line}");
        let ms: u128 = line
            .split("opening the database ")
            .nth(1)
            .unwrap()
            .split(' ')
            .next()
            .unwrap()
            .parse()
            .unwrap();
        assert!(ms >= 20, "{line}");
    }
}
