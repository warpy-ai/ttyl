//! This ttyld as a host that can run mates (docs/HOSTS.md): what
//! `GET /v1/host` reports, so a hub can tell how busy it is.
//!
//! Every number comes from the OS's own counters or commands. One that
//! the OS can't give (no battery, no idle time on a headless Linux box,
//! Windows for now) is `None`, never a guess.

use std::path::Path;
use std::process::Command;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use ttyl_api::api::{HostAgent, HostMode, HostView, LimitStatus, UsageView};
use ttyl_setup::{AgentCheck, State};

/// Where the mode and maximum live, in ttyld's data folder.
const FILE: &str = "host.json";
/// Mates a host runs at most, until its owner says otherwise.
pub const DEFAULT_MAX_MATES: u32 = 8;
/// "When idle" lends the machine after this long without input.
pub const IDLE_AFTER_SECS: u64 = 10 * 60;
/// How long an agent sign-in check is trusted: each runs the agent's own
/// status command, which takes seconds.
pub const AGENTS_TTL: Duration = Duration::from_secs(5 * 60);

/// The owner's choices for this host.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Settings {
    #[serde(default)]
    pub mode: HostMode,
    #[serde(default = "default_max")]
    pub max_mates: u32,
}

fn default_max() -> u32 {
    DEFAULT_MAX_MATES
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            mode: HostMode::default(),
            max_mates: DEFAULT_MAX_MATES,
        }
    }
}

impl Settings {
    /// `host.json` in `data_dir`, or the defaults.
    pub fn load(data_dir: &Path) -> Self {
        std::fs::read(data_dir.join(FILE))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    /// Writes `host.json` in `data_dir`.
    pub fn save(&self, data_dir: &Path) -> std::io::Result<()> {
        std::fs::create_dir_all(data_dir)?;
        let tmp = data_dir.join(format!("{FILE}.tmp"));
        std::fs::write(&tmp, serde_json::to_vec_pretty(self)?)?;
        std::fs::rename(tmp, data_dir.join(FILE))
    }
}

/// What the machine says about itself right now.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Sys {
    pub cpu_cores: u32,
    pub load_avg: Option<[f64; 3]>,
    pub mem_free: Option<u64>,
    pub mem_total: Option<u64>,
    pub mem_pressure: Option<Pressure>,
    pub on_battery: Option<bool>,
    pub idle_secs: Option<u64>,
}

/// Reads the counters. Runs a few short commands on macOS: call it off
/// the async threads.
pub fn sample() -> Sys {
    let cpu_cores = std::thread::available_parallelism()
        .map(|n| n.get() as u32)
        .unwrap_or(1);
    let mem = memory();
    let mut sys = Sys {
        cpu_cores,
        mem_free: mem.free,
        mem_total: mem.total,
        mem_pressure: mem.pressure,
        ..Sys::default()
    };
    if cfg!(target_os = "macos") {
        sys.load_avg =
            run("/usr/sbin/sysctl", &["-n", "vm.loadavg"]).and_then(|s| parse_loadavg(&s));
        sys.on_battery = run("/usr/bin/pmset", &["-g", "batt"]).and_then(|s| parse_pmset(&s));
        sys.idle_secs = run("/usr/sbin/ioreg", &["-c", "IOHIDSystem", "-d", "4"])
            .and_then(|s| parse_hid_idle(&s));
    } else if cfg!(target_os = "linux") {
        sys.load_avg = read("/proc/loadavg").and_then(|s| parse_loadavg(&s));
        sys.on_battery = linux_on_battery(Path::new("/sys/class/power_supply"));
        // With no user named, `show-user` describes logind itself.
        sys.idle_secs = std::env::var("USER").ok().and_then(|user| {
            run(
                "loginctl",
                &[
                    "show-user",
                    &user,
                    "--property=IdleHint",
                    "--property=IdleSinceHint",
                ],
            )
            .and_then(|s| parse_logind_idle(&s, crate::util::now_ms()))
        });
    }
    sys
}

/// Whether the machine can spare an idle worker (issue #491): not on
/// battery, not under memory pressure, and at least the [`reserve`] left
/// for the kernel to hand out. What the OS can't say counts as fine.
pub fn spare_ok(sys: &Sys) -> bool {
    if sys.on_battery == Some(true) || !react(sys.mem_pressure).warm {
        return false;
    }
    sys.mem_free
        .is_none_or(|free| free >= reserve(sys.mem_total))
}

/// What the machine keeps for itself before ttyl adds a worker: a tenth
/// of its memory, and at least 1 GiB.
pub fn reserve(total: Option<u64>) -> u64 {
    (1 << 30).max(total.unwrap_or(0) / 10)
}

/// How hard the OS says memory is pressed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Pressure {
    Normal,
    Warning,
    Critical,
}

/// What ttyld does about memory at each level of pressure (issue #493):
/// one table that the running cap (core/cap.rs), the watchdog's sleep
/// (core/sleep.rs) and the spare workers' check ([`spare_ok`]) all read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Reaction {
    /// How many sessions may start beyond those running.
    pub room: Room,
    /// Under pressure, which idle mates sleep however recently used.
    /// `None` leaves sleep to the idle timer.
    pub sleep: Option<Sweep>,
    /// Whether workers may start before they're needed: the spare worker,
    /// the router's warm workers, a mate's session when its box opens.
    pub warm: bool,
}

/// Idle mates put to sleep under pressure, least recently used first.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Sweep {
    /// How many may be on their way to sleep at once.
    pub at_once: usize,
    /// Whether the most recently used ones the owner keeps loaded
    /// (`TTYL_KEEP_LOADED`, core/sleep.rs) stay loaded. A Mac can sit at
    /// warning through a long build; sleeping those would make every
    /// message a cold wake until it ends.
    pub keep_recent: bool,
}

/// How many sessions may start beyond those running.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Room {
    /// As many as fit in free memory, and up to the cap's floor anyway.
    Free,
    /// Up to the floor only.
    Floor,
    /// Up to one: you can always reach a mate, and nothing more starts.
    One,
}

/// The [`Reaction`] to `pressure`. An OS that can't say gets the normal one.
pub fn react(pressure: Option<Pressure>) -> Reaction {
    match pressure {
        None | Some(Pressure::Normal) => Reaction {
            room: Room::Free,
            sleep: None,
            warm: true,
        },
        Some(Pressure::Warning) => Reaction {
            room: Room::Floor,
            sleep: Some(Sweep {
                at_once: 1,
                keep_recent: true,
            }),
            warm: false,
        },
        Some(Pressure::Critical) => Reaction {
            room: Room::One,
            sleep: Some(Sweep {
                at_once: 2,
                keep_recent: false,
            }),
            warm: false,
        },
    }
}

/// The machine's memory right now. What the OS can't say is `None`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Memory {
    /// Bytes the kernel hands out before it swaps: free, inactive,
    /// speculative and purgeable pages on macOS, `MemAvailable` on Linux.
    pub free: Option<u64>,
    pub total: Option<u64>,
    /// macOS's own verdict (`kern.memorystatus_vm_pressure_level`).
    /// Linux's (PSI) isn't read yet.
    pub pressure: Option<Pressure>,
}

/// Reads [`Memory`] from the kernel's counters, with no command run, so
/// it is cheap enough to ask before every session start.
pub fn memory() -> Memory {
    mem::read()
}

/// `kern.memorystatus_vm_pressure_level`: 1, 2 or 4.
pub fn parse_pressure(level: i32) -> Option<Pressure> {
    match level {
        1 => Some(Pressure::Normal),
        2 => Some(Pressure::Warning),
        4 => Some(Pressure::Critical),
        _ => None,
    }
}

#[cfg(target_os = "macos")]
mod mem {
    use super::Memory;

    pub fn read() -> Memory {
        Memory {
            free: free(),
            total: sysctl::<u64>(c"hw.memsize"),
            pressure: sysctl::<i32>(c"kern.memorystatus_vm_pressure_level")
                .and_then(super::parse_pressure),
        }
    }

    fn sysctl<T: Default + Copy>(name: &std::ffi::CStr) -> Option<T> {
        let mut out = T::default();
        let mut len = std::mem::size_of::<T>();
        // SAFETY: the kernel writes at most `len` bytes into `out`.
        let rc = unsafe {
            libc::sysctlbyname(
                name.as_ptr(),
                &mut out as *mut T as *mut libc::c_void,
                &mut len,
                std::ptr::null_mut(),
                0,
            )
        };
        (rc == 0 && len == std::mem::size_of::<T>()).then_some(out)
    }

    /// What `vm_stat` adds up: pages free, inactive, speculative and
    /// purgeable, times the page size. The kernel's free count already
    /// holds the speculative pages (`vm_stat` takes them out to show them
    /// apart), so they aren't added again.
    fn free() -> Option<u64> {
        // One send right to the host port, kept: asking for it again on
        // every call would add a reference each time.
        static HOST: std::sync::OnceLock<libc::mach_port_t> = std::sync::OnceLock::new();
        #[allow(deprecated)] // libc points at the mach2 crate; this one call is all we need.
        let host = *HOST.get_or_init(|| unsafe { libc::mach_host_self() });
        // SAFETY: the kernel fills at most `count` integers of `stats`.
        unsafe {
            let mut stats: libc::vm_statistics64 = std::mem::zeroed();
            let mut count = libc::HOST_VM_INFO64_COUNT;
            let rc = libc::host_statistics64(
                host,
                libc::HOST_VM_INFO64,
                &mut stats as *mut _ as libc::host_info64_t,
                &mut count,
            );
            if rc != libc::KERN_SUCCESS {
                return None;
            }
            let page = libc::sysconf(libc::_SC_PAGESIZE);
            if page <= 0 {
                return None;
            }
            let pages = stats.free_count as u64
                + stats.inactive_count as u64
                + stats.purgeable_count as u64;
            Some(pages * page as u64)
        }
    }
}

#[cfg(target_os = "linux")]
mod mem {
    use super::Memory;

    pub fn read() -> Memory {
        let (free, total) = std::fs::read_to_string("/proc/meminfo")
            .map(|m| super::parse_meminfo(&m))
            .unwrap_or_default();
        Memory {
            free,
            total,
            pressure: None,
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
mod mem {
    pub fn read() -> super::Memory {
        super::Memory::default()
    }
}

fn run(cmd: &str, args: &[&str]) -> Option<String> {
    let out = Command::new(cmd).args(args).output().ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

fn read(path: &str) -> Option<String> {
    std::fs::read_to_string(path).ok()
}

/// `/proc/loadavg` (`0.52 0.58 0.59 1/389 12345`) or macOS's
/// `vm.loadavg` (`{ 1.92 2.07 2.23 }`).
pub fn parse_loadavg(s: &str) -> Option<[f64; 3]> {
    let mut nums = s
        .split_whitespace()
        .filter(|w| *w != "{" && *w != "}")
        .map(|w| w.parse::<f64>().ok());
    Some([nums.next()??, nums.next()??, nums.next()??])
}

/// `/proc/meminfo`: `MemAvailable` and `MemTotal`, in bytes.
pub fn parse_meminfo(s: &str) -> (Option<u64>, Option<u64>) {
    let kb = |name: &str| -> Option<u64> {
        s.lines()
            .find(|l| l.starts_with(name))?
            .split_whitespace()
            .nth(1)?
            .parse::<u64>()
            .ok()
            .map(|k| k * 1024)
    };
    (kb("MemAvailable:"), kb("MemTotal:"))
}

/// `pmset -g batt`'s first line: `Now drawing from 'Battery Power'` or
/// `'AC Power'`. A Mac without a battery says AC.
pub fn parse_pmset(s: &str) -> Option<bool> {
    let first = s.lines().next()?;
    if first.contains("'Battery Power'") {
        Some(true)
    } else if first.contains("'AC Power'") || first.contains("'UPS Power'") {
        Some(false)
    } else {
        None
    }
}

/// `ioreg -c IOHIDSystem`: `"HIDIdleTime" = 1234567890`, in nanoseconds.
pub fn parse_hid_idle(s: &str) -> Option<u64> {
    let line = s.lines().find(|l| l.contains("\"HIDIdleTime\""))?;
    let ns: u64 = line.rsplit('=').next()?.trim().parse().ok()?;
    Some(ns / 1_000_000_000)
}

/// `loginctl show-user`: `IdleHint=yes` and `IdleSinceHint` in
/// microseconds since the epoch. Not idle is zero seconds.
pub fn parse_logind_idle(s: &str, now_ms: i64) -> Option<u64> {
    let get = |k: &str| {
        s.lines()
            .find_map(|l| l.strip_prefix(k)?.strip_prefix('='))
            .map(str::trim)
    };
    match get("IdleHint")? {
        "no" => Some(0),
        "yes" => {
            let since_us: i64 = get("IdleSinceHint")?.parse().ok()?;
            if since_us <= 0 {
                return None;
            }
            Some(((now_ms - since_us / 1000).max(0) / 1000) as u64)
        }
        _ => None,
    }
}

/// On battery when a battery is discharging and no mains supply is online.
/// `None` without a battery.
pub fn linux_on_battery(dir: &Path) -> Option<bool> {
    let mut battery = None;
    let mut mains = false;
    for e in std::fs::read_dir(dir).ok()?.flatten() {
        let p = e.path();
        let get = |f: &str| {
            std::fs::read_to_string(p.join(f))
                .map(|s| s.trim().to_owned())
                .unwrap_or_default()
        };
        match get("type").as_str() {
            "Battery" => {
                let discharging = get("status") == "Discharging";
                battery = Some(battery.unwrap_or(false) || discharging);
            }
            "Mains" | "USB" if get("online") == "1" => mains = true,
            _ => {}
        }
    }
    battery.map(|b| b && !mains)
}

/// Whether a host in `mode` takes new work now.
pub fn lending(mode: HostMode, idle_secs: Option<u64>) -> bool {
    match mode {
        HostMode::Always => true,
        // An OS that can't tell idle time never lends by idleness.
        HostMode::WhenIdle => idle_secs.is_some_and(|s| s >= IDLE_AFTER_SECS),
        HostMode::Manual => false,
    }
}

fn known(s: &State) -> Option<bool> {
    match s {
        State::Ok => Some(true),
        State::Missing => Some(false),
        State::Problem | State::Unknown => None,
    }
}

/// The agents as a host shows them. Only Claude Code reports a plan's
/// limits (core/usage.rs); the others have none to show.
pub fn agents(checks: &[AgentCheck], usage: &UsageView) -> Vec<HostAgent> {
    let claude_limit = usage
        .windows
        .iter()
        .map(|w| w.status)
        .max_by_key(|s| match s {
            LimitStatus::Allowed => 0,
            LimitStatus::Warning => 1,
            LimitStatus::Limited => 2,
        });
    checks
        .iter()
        .map(|c| {
            let installed = c.installed == State::Ok;
            let claude = c.id == "claude";
            HostAgent {
                id: c.id.clone(),
                label: c.label.clone(),
                installed,
                signed_in: if installed {
                    known(&c.signed_in)
                } else {
                    Some(false)
                },
                limit: if claude { claude_limit } else { None },
                limited_until: if claude { usage.limited_until } else { None },
            }
        })
        .collect()
}

/// Everything `GET /v1/host` answers, from what was gathered.
pub struct Parts {
    pub name: String,
    pub sys: Sys,
    pub agents: Vec<HostAgent>,
    pub mates: u32,
    pub mates_working: u32,
    pub settings: Settings,
}

pub fn view(p: Parts) -> HostView {
    HostView {
        name: p.name,
        os: std::env::consts::OS.into(),
        arch: std::env::consts::ARCH.into(),
        version: env!("CARGO_PKG_VERSION").into(),
        cpu_cores: p.sys.cpu_cores,
        load_avg: p.sys.load_avg,
        mem_free: p.sys.mem_free,
        mem_total: p.sys.mem_total,
        on_battery: p.sys.on_battery,
        idle_secs: p.sys.idle_secs,
        agents: p.agents,
        mates: p.mates,
        mates_working: p.mates_working,
        max_mates: p.settings.max_mates,
        mode: p.settings.mode,
        lending: lending(p.settings.mode, p.sys.idle_secs),
    }
}

#[cfg(test)]
mod tests;
