//! What a process costs: its memory footprint and open files, for the per-mate
//! numbers at `GET /v1/stats` (core/stats.rs). On macOS the footprint is the
//! kernel's `phys_footprint` (what Activity Monitor's "Memory" column shows);
//! on Linux the resident set. Reads fail soft: a process that exited between
//! listing and asking is just absent.

/// One process's cost.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Usage {
    /// Bytes.
    pub footprint: u64,
    pub open_files: u32,
}

impl std::ops::AddAssign for Usage {
    fn add_assign(&mut self, o: Usage) {
        self.footprint += o.footprint;
        self.open_files += o.open_files;
    }
}

/// `pid`'s cost, or `None` when it can't be read (gone, not ours, or an OS
/// with no reader).
pub fn usage(pid: u32) -> Option<Usage> {
    imp::usage(pid)
}

/// One row of the process table.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Proc {
    pub pid: u32,
    pub ppid: u32,
    pub command: String,
}

/// `root` and everything below it, as the process table says, leaving out
/// the `skip` ones and what hangs off them.
pub fn tree(root: u32, table: &[Proc], skip: &[u32]) -> Vec<u32> {
    let mut out = vec![root];
    let mut i = 0;
    while i < out.len() {
        let at = out[i];
        for p in table {
            if p.ppid == at && !out.contains(&p.pid) && !skip.contains(&p.pid) {
                out.push(p.pid);
            }
        }
        i += 1;
    }
    out
}

/// Every process. One `ps` call for the lot, so asking about many mates
/// costs one.
pub fn table() -> Vec<Proc> {
    imp::table()
}

/// A worker, its agent and whatever they started, added up.
pub fn tree_usage(root: u32, table: &[Proc], skip: &[u32]) -> Option<Usage> {
    let mut all = Usage::default();
    let mut any = false;
    for pid in tree(root, table, skip) {
        if let Some(u) = usage(pid) {
            all += u;
            any = true;
        }
    }
    any.then_some(all)
}

#[cfg(target_os = "macos")]
mod imp {
    use super::Usage;

    pub fn usage(pid: u32) -> Option<Usage> {
        let pid = pid as libc::c_int;
        // SAFETY: both calls write only into buffers we own and size.
        unsafe {
            let mut info: libc::rusage_info_v2 = std::mem::zeroed();
            let rc = libc::proc_pid_rusage(
                pid,
                libc::RUSAGE_INFO_V2,
                &mut info as *mut _ as *mut libc::rusage_info_t,
            );
            if rc != 0 {
                return None;
            }
            let open_files = open_files(pid);
            Some(Usage {
                footprint: info.ri_phys_footprint,
                open_files: open_files as u32,
            })
        }
    }

    /// With no buffer the call only estimates the list's size (it can be far
    /// above the real count), so ask for the size, fill a buffer, and count
    /// the bytes the second call really wrote.
    fn open_files(pid: libc::c_int) -> usize {
        let size = std::mem::size_of::<libc::proc_fdinfo>();
        // SAFETY: the buffer is ours and its length is passed.
        unsafe {
            let est = libc::proc_pidinfo(pid, libc::PROC_PIDLISTFDS, 0, std::ptr::null_mut(), 0);
            if est <= 0 {
                return 0;
            }
            // Room for a few fds opened between the two calls.
            let cap = est as usize / size + 16;
            let mut buf: Vec<libc::proc_fdinfo> = Vec::with_capacity(cap);
            let got = libc::proc_pidinfo(
                pid,
                libc::PROC_PIDLISTFDS,
                0,
                buf.as_mut_ptr() as *mut libc::c_void,
                (cap * size) as libc::c_int,
            );
            if got <= 0 {
                0
            } else {
                got as usize / size
            }
        }
    }

    pub fn table() -> Vec<super::Proc> {
        super::ps_table()
    }
}

#[cfg(target_os = "linux")]
mod imp {
    use super::Usage;

    pub fn usage(pid: u32) -> Option<Usage> {
        let status = std::fs::read_to_string(format!("/proc/{pid}/status")).ok()?;
        let kb: u64 = status
            .lines()
            .find_map(|l| l.strip_prefix("VmRSS:"))?
            .split_whitespace()
            .next()?
            .parse()
            .ok()?;
        let open_files = std::fs::read_dir(format!("/proc/{pid}/fd"))
            .map(|d| d.count() as u32)
            .unwrap_or(0);
        Some(Usage {
            footprint: kb * 1024,
            open_files,
        })
    }

    pub fn table() -> Vec<super::Proc> {
        super::ps_table()
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
mod imp {
    use super::Usage;

    pub fn usage(_pid: u32) -> Option<Usage> {
        None
    }

    pub fn table() -> Vec<super::Proc> {
        Vec::new()
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn ps_table() -> Vec<Proc> {
    let Ok(out) = std::process::Command::new("ps")
        .args(["-A", "-o", "pid=,ppid=,command="])
        .output()
    else {
        return Vec::new();
    };
    parse_table(&String::from_utf8_lossy(&out.stdout))
}

#[cfg(any(target_os = "macos", target_os = "linux", test))]
fn parse_table(text: &str) -> Vec<Proc> {
    text.lines()
        .filter_map(|l| {
            let (pid, rest) = l.trim_start().split_once(char::is_whitespace)?;
            let (ppid, command) = match rest.trim_start().split_once(char::is_whitespace) {
                Some((ppid, command)) => (ppid, command.trim()),
                None => (rest.trim(), ""),
            };
            Some(Proc {
                pid: pid.parse().ok()?,
                ppid: ppid.parse().ok()?,
                command: command.to_string(),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn proc(pid: u32, ppid: u32) -> Proc {
        Proc {
            pid,
            ppid,
            command: String::new(),
        }
    }

    #[test]
    fn a_tree_holds_the_root_and_every_descendant_once() {
        let table = [
            proc(2, 1),
            proc(3, 2),
            proc(4, 2),
            proc(5, 3),
            proc(9, 8),
            proc(1, 1),
        ];
        let mut t = tree(2, &table, &[]);
        t.sort();
        assert_eq!(t, vec![2, 3, 4, 5]);
    }

    #[test]
    fn a_skipped_process_and_what_hangs_off_it_are_left_out() {
        let table = [proc(3, 2), proc(4, 2), proc(5, 3)];
        let mut t = tree(2, &table, &[3]);
        t.sort();
        assert_eq!(t, vec![2, 4]);
    }

    #[test]
    fn the_process_table_reads_ps_output() {
        let t = parse_table("  1     0 /sbin/launchd\n 42     1 bun x --flag\nbad\n");
        assert_eq!(t.len(), 2);
        assert_eq!(
            (t[1].pid, t[1].ppid, t[1].command.as_str()),
            (42, 1, "bun x --flag")
        );
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn open_files_counts_the_real_descriptors_not_an_estimate() {
        // Other tests open and close files in this process meanwhile, so
        // try a few times; an estimate is off by tens every time.
        let mut seen = Vec::new();
        for _ in 0..10 {
            let before = usage(std::process::id()).unwrap().open_files as i64;
            let held: Vec<_> = (0..20)
                .map(|_| std::fs::File::open("/dev/null").unwrap())
                .collect();
            let after = usage(std::process::id()).unwrap().open_files as i64;
            drop(held);
            if (after - before - 20).abs() <= 2 {
                return;
            }
            seen.push((before, after));
        }
        panic!("never saw +20: {seen:?}");
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn this_process_has_a_footprint_and_open_files() {
        let u = usage(std::process::id()).expect("our own usage");
        assert!(u.footprint > 1_000_000, "{u:?}");
        assert!(u.open_files >= 3, "{u:?}");
    }
}
