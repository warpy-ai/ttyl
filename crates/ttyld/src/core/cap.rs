//! How many mates' sessions run at once (issue #489): as many as the
//! memory the machine can still hand out holds, between a floor and a
//! ceiling, the same for Claude, Codex and ACP mates. Under memory
//! pressure it stops growing, and at critical pressure nothing starts past
//! what runs (`react`, host.rs). A start past it settles the idle mate
//! quiet longest (`room`, core/attention.rs); with every running mate busy,
//! a sleeping mate's message waits until one finishes (`wake_due`,
//! core/sleep.rs).

use crate::host::{react, Memory, Room};

/// What one more running session is taken to cost, whatever its agent: a
/// loaded Claude mate measured 263–296 MB, and a Codex or ACP agent grows
/// the shared pool by about 300 MB after its first turn (#485).
pub const MATE_BYTES: u64 = 300 << 20;
/// Sessions that may run however little memory is free, until the OS calls
/// its pressure critical; then one.
pub const FLOOR: u32 = 3;
/// Sessions that never run at once however much is free: a guard against
/// a wrong reading, not a memory limit.
pub const CEILING: u32 = 32;
/// The cap where the OS can't say how much is free: the fixed nine there
/// was before memory decided it.
pub const BLIND: u32 = 9;
/// A session started this recently may not have loaded its agent yet, so
/// the memory it is about to take still reads as free.
pub const LOADING_MS: i64 = 30_000;

/// What holds the cap where it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Limit {
    /// What's free holds no more.
    Memory,
    /// The OS says memory is pressed: no more than run now, past the floor
    /// unless it is critical (host.rs, `react`).
    Pressure,
    Ceiling,
    /// The owner's `TTYL_MAX_RUNNING`.
    Setting,
    /// The OS can't say.
    Blind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cap {
    pub n: u32,
    pub limit: Limit,
}

impl Cap {
    /// Why no more start, as the owner reads it in a wait message.
    pub fn why(self) -> String {
        match self.limit {
            Limit::Memory => "memory is tight".into(),
            Limit::Pressure => "memory is under pressure".into(),
            Limit::Ceiling | Limit::Blind => format!("{} running is the most", self.n),
            Limit::Setting => format!("TTYL_MAX_RUNNING is {}", self.n),
        }
    }
}

/// The cap with `running` sessions up, `loading` of them started within
/// [`LOADING_MS`]: those running, plus as many more as fit in what's
/// free past the machine's own reserve.
pub fn cap(mem: &Memory, running: u32, loading: u32, setting: Option<u32>) -> Cap {
    if let Some(n) = setting {
        return Cap {
            n,
            limit: Limit::Setting,
        };
    }
    let Some(free) = mem.free else {
        return Cap {
            n: BLIND,
            limit: Limit::Blind,
        };
    };
    let room = react(mem.pressure).room;
    let (more, floor) = match room {
        Room::Free => {
            let owed = u64::from(loading) * MATE_BYTES;
            let fit = free.saturating_sub(crate::host::reserve(mem.total) + owed) / MATE_BYTES;
            (fit, FLOOR)
        }
        Room::Floor => (0, FLOOR),
        Room::One => (0, 1),
    };
    if u64::from(running) + more >= u64::from(CEILING) {
        return Cap {
            n: CEILING,
            limit: Limit::Ceiling,
        };
    }
    Cap {
        n: (running + more as u32).max(floor),
        limit: match room {
            Room::Free => Limit::Memory,
            Room::Floor | Room::One => Limit::Pressure,
        },
    }
}

/// `TTYL_MAX_RUNNING`: the owner's own cap, in place of memory's.
pub fn setting() -> Option<u32> {
    std::env::var("TTYL_MAX_RUNNING")
        .ok()?
        .trim()
        .parse()
        .ok()
        .filter(|n| *n > 0)
}

/// This machine's memory. Tests run on machines of every size, so they
/// read none and get [`BLIND`], unless they simulate a reading.
fn reading() -> Memory {
    if cfg!(test) {
        Memory::default()
    } else {
        crate::host::memory()
    }
}

impl super::Core {
    /// The machine's memory now, or what a test said it is
    /// ([`super::Core::simulate_memory`]).
    pub(super) fn memory(&self) -> Memory {
        #[cfg(test)]
        if let Some(m) = *self.simulated_memory.lock().unwrap() {
            return m;
        }
        reading()
    }

    /// Has the cap and the watchdog read `mem` in place of the machine's.
    #[cfg(test)]
    pub(crate) fn simulate_memory(&self, mem: Memory) {
        *self.simulated_memory.lock().unwrap() = Some(mem);
    }
}

/// The cap when ttyld starts, with nothing running yet. Logged with what
/// it came from.
pub fn at_start() -> Cap {
    let mem = reading();
    let cap = cap(&mem, 0, 0, setting());
    let gib = |b: Option<u64>| {
        b.map_or("?".into(), |b| {
            format!("{:.1} GiB", b as f64 / f64::from(1 << 30))
        })
    };
    tracing::info!(
        "running cap: {} sessions ({:?}; {} free of {}, pressure {:?}; TTYL_MAX_RUNNING sets it)",
        cap.n,
        cap.limit,
        gib(mem.free),
        gib(mem.total),
        mem.pressure,
    );
    cap
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::Pressure;

    const GIB: u64 = 1 << 30;

    fn mem(free: u64, total: u64, pressure: Pressure) -> Memory {
        Memory {
            free: Some(free * GIB),
            total: Some(total * GIB),
            pressure: Some(pressure),
        }
    }

    fn n(m: &Memory, running: u32, loading: u32) -> (u32, Limit) {
        let c = cap(m, running, loading, None);
        (c.n, c.limit)
    }

    #[test]
    fn a_small_machine_running_a_build_gets_the_floor() {
        // 8 GB, a build has eaten most of it: 1.5 GiB free, 1 GiB kept.
        let m = Memory {
            free: Some(3 * GIB / 2),
            ..mem(0, 8, Pressure::Normal)
        };
        assert_eq!(n(&m, 0, 0), (FLOOR, Limit::Memory));
        // Two running already, one more fits.
        assert_eq!(n(&m, 2, 0), (3, Limit::Memory));
        assert_eq!(n(&m, 4, 0), (5, Limit::Memory));
    }

    #[test]
    fn a_large_machine_gets_more_than_nine_up_to_the_ceiling() {
        // 16 GB with 6 GiB free: 1.6 GiB kept, 4.4 GiB is 15 mates.
        assert_eq!(n(&mem(6, 16, Pressure::Normal), 0, 0), (15, Limit::Memory));
        // 64 GB with 40 GiB free would be well past 100.
        assert_eq!(
            n(&mem(40, 64, Pressure::Normal), 5, 0),
            (CEILING, Limit::Ceiling)
        );
    }

    #[test]
    fn sessions_still_loading_count_as_taken() {
        // 16 GB, 6 GiB free, 4 mates just started: their 1.2 GiB isn't
        // gone from free yet.
        assert_eq!(
            n(&mem(6, 16, Pressure::Normal), 4, 4),
            (4 + 11, Limit::Memory)
        );
    }

    #[test]
    fn pressure_stops_growth_but_keeps_the_floor() {
        let m = mem(6, 16, Pressure::Warning);
        assert_eq!(n(&m, 7, 0), (7, Limit::Pressure));
        assert_eq!(n(&m, 1, 0), (FLOOR, Limit::Pressure));
    }

    #[test]
    fn critical_pressure_starts_none_beyond_those_running_or_one() {
        let m = mem(6, 16, Pressure::Critical);
        assert_eq!(n(&m, 5, 0), (5, Limit::Pressure));
        assert_eq!(n(&m, 1, 0), (1, Limit::Pressure));
        // With nothing running, one may start, so a message is answered.
        assert_eq!(n(&m, 0, 0), (1, Limit::Pressure));
    }

    #[test]
    fn an_os_that_cant_say_keeps_nine() {
        assert_eq!(n(&Memory::default(), 20, 0), (BLIND, Limit::Blind));
    }

    #[test]
    fn the_owners_setting_wins() {
        let c = cap(&mem(1, 8, Pressure::Critical), 0, 0, Some(12));
        assert_eq!((c.n, c.limit), (12, Limit::Setting));
    }

    #[test]
    fn says_why_no_more_start() {
        let why = |n, limit| Cap { n, limit }.why();
        assert_eq!(why(3, Limit::Memory), "memory is tight");
        assert_eq!(why(32, Limit::Ceiling), "32 running is the most");
        assert_eq!(why(5, Limit::Setting), "TTYL_MAX_RUNNING is 5");
    }
}
