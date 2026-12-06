//! Windows ends ttyld's whole process tree with it. Windows has no process
//! groups, and `kill_on_drop` runs only when ttyld exits through its
//! destructors: the installer and the app end it with `TerminateProcess`,
//! which left its agents, shells and browsers running beside the new one.

use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::GetCurrentProcess;

/// Puts this process in a Job Object that ends every process in it when
/// this one ends. Children join it as they start. The job's handle is
/// never closed, so the OS closes it as the process exits.
pub fn take_children_along() {
    // SAFETY: the job handle is checked before use, and the limits struct
    // outlives the call that reads it.
    let joined = unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            false
        } else {
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                std::mem::size_of_val(&limits) as u32,
            ) != 0
                && AssignProcessToJobObject(job, GetCurrentProcess()) != 0
        }
    };
    if !joined {
        tracing::warn!(
            "no job object ({}): ttyld's children may outlive it",
            std::io::Error::last_os_error()
        );
    }
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
    };

    const PARENT: &str = "TTYL_JOB_TEST_PARENT";

    /// Run by `a_killed_parent_takes_its_children` in a copy of this test
    /// binary: joins the job, starts a long child, says its pid, waits.
    #[test]
    fn job_parent() {
        if std::env::var_os(PARENT).is_none() {
            return;
        }
        super::take_children_along();
        let mut child = Command::new("ping")
            .args(["-n", "120", "127.0.0.1"])
            .stdout(Stdio::null())
            .spawn()
            .expect("ping starts");
        println!("child {}", child.id());
        let _ = child.wait();
    }

    /// Whether process `pid` ends within `limit`. A pid nobody has counts
    /// as ended.
    fn ends_within(pid: u32, limit: Duration) -> bool {
        // SAFETY: the handle is checked before use and closed after.
        unsafe {
            let process = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
            if process.is_null() {
                return true;
            }
            let ended = WaitForSingleObject(process, limit.as_millis() as u32) == WAIT_OBJECT_0;
            CloseHandle(process);
            ended
        }
    }

    #[test]
    fn a_killed_parent_takes_its_children() {
        let mut parent = Command::new(std::env::current_exe().unwrap())
            .args(["job::tests::job_parent", "--exact", "--nocapture"])
            .env(PARENT, "1")
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let stdout = BufReader::new(parent.stdout.take().unwrap());
        let started = Instant::now();
        let pid: u32 = stdout
            .lines()
            .map_while(Result::ok)
            .find_map(|l| l.strip_prefix("child ").and_then(|p| p.parse().ok()))
            .expect("the parent says its child's pid");
        assert!(started.elapsed() < Duration::from_secs(60));
        assert!(!ends_within(pid, Duration::ZERO), "the child runs");

        parent.kill().unwrap(); // TerminateProcess: no destructors run.
        parent.wait().unwrap();
        assert!(
            ends_within(pid, Duration::from_secs(10)),
            "the child ended with its parent"
        );
    }
}
