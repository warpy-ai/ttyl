//! The open-file limit (issue #486). launchd starts ttyld with a soft limit
//! of 256 and every worker inherits it, so a busy turn (shell tools, MCP
//! servers, file reads) can run out; a shell launch gets a million, so
//! development never showed it. ttyld raises its own soft limit at startup.

/// What ttyld asks for: enough for a roomy turn, far under any hard cap.
pub const WANTED: u64 = 65536;

/// The soft limit to set given the current `soft` and `hard` ones, or `None`
/// when it is already enough. Never lowers, never passes `hard`.
pub fn raised(soft: u64, hard: u64, wanted: u64) -> Option<u64> {
    let target = wanted.min(hard);
    (target > soft).then_some(target)
}

/// Raises the soft open-file limit to [`WANTED`] (or the hard limit, if
/// lower). Returns `(before, after)` when it changed. Fails open: a limit
/// that can't be read or set leaves things as they were.
#[cfg(unix)]
pub fn raise_open_files() -> Option<(u64, u64)> {
    let (soft, hard) = get()?;
    let target = raised(soft, hard, WANTED)?;
    // macOS refuses a soft limit past `OPEN_MAX` when the hard one is
    // unlimited on some versions: fall back to that.
    for want in [target, target.min(10_240)] {
        if want > soft && set(want, hard) {
            // What the kernel now says, not what was asked: it may clamp.
            let now = get().map_or(want, |(s, _)| s);
            return Some((soft, now));
        }
    }
    None
}

#[cfg(not(unix))]
pub fn raise_open_files() -> Option<(u64, u64)> {
    None
}

// `rlim_t` is `u64` on 64-bit targets and narrower elsewhere.
#[cfg(unix)]
#[allow(clippy::unnecessary_cast)]
fn get() -> Option<(u64, u64)> {
    let mut r = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    // SAFETY: `r` is a valid out-pointer for the call.
    (unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut r) } == 0)
        .then_some((r.rlim_cur as u64, r.rlim_max as u64))
}

#[cfg(unix)]
#[allow(clippy::unnecessary_cast)]
fn set(soft: u64, hard: u64) -> bool {
    let r = libc::rlimit {
        rlim_cur: soft as libc::rlim_t,
        rlim_max: hard as libc::rlim_t,
    };
    // SAFETY: `r` is a valid in-pointer for the call.
    unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &r) == 0 }
}

/// How many files ttyld has open, where the OS lists them.
pub fn open_files() -> Option<usize> {
    ["/proc/self/fd", "/dev/fd"]
        .iter()
        .find_map(|d| std::fs::read_dir(d).ok())
        // The listing itself holds one open.
        .map(|d| d.count().saturating_sub(1))
}

/// For a log line: "N files open, limit S", when it can say.
pub fn describe() -> String {
    #[cfg(unix)]
    let limit = get().map(|(s, h)| format!("limit {s} (hard {h})"));
    #[cfg(not(unix))]
    let limit: Option<String> = None;
    match (open_files(), limit) {
        (Some(n), Some(l)) => format!("ttyld has {n} files open, {l}"),
        (Some(n), None) => format!("ttyld has {n} files open"),
        (None, Some(l)) => format!("ttyld {l}"),
        (None, None) => "no open-file numbers here".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_raises_to_what_is_wanted_but_never_past_the_hard_limit() {
        assert_eq!(raised(256, u64::MAX, 65536), Some(65536));
        assert_eq!(raised(256, 10_000, 65536), Some(10_000));
    }

    #[test]
    fn it_never_lowers_a_limit_that_is_already_enough() {
        assert_eq!(raised(1_048_576, u64::MAX, 65536), None);
        assert_eq!(raised(65536, u64::MAX, 65536), None);
        assert_eq!(raised(500, 500, 65536), None);
    }

    #[cfg(unix)]
    #[test]
    fn raising_leaves_the_limit_no_lower_than_it_was() {
        let (before, _) = get().unwrap();
        raise_open_files();
        assert!(get().unwrap().0 >= before);
    }

    #[cfg(unix)]
    #[test]
    fn it_counts_its_own_open_files() {
        assert!(open_files().unwrap() >= 3);
        assert!(describe().contains("files open"));
    }
}
