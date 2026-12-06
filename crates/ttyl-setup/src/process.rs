//! Starting and stopping processes, where the OSes differ. Unix signals a
//! process and asks `ps` about it. Windows has no signals: it ends a
//! process through a handle to it, and opens a console window for a
//! console program that the app starts unless told not to.

use std::process::Command;

/// Keeps a console program started by the app off the screen. Windows
/// opens a console window for one started by a windowed app, which has no
/// console to share. `CREATE_NO_WINDOW` gives it a hidden one instead, and
/// its own children share that.
pub fn windowless(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    }
    cmd
}

#[cfg(not(windows))]
pub(crate) use unix::{alive, kill};
#[cfg(windows)]
pub(crate) use win32::{alive, kill};

#[cfg(not(windows))]
mod unix {
    use std::path::Path;
    use std::time::Duration;

    use crate::Env;

    /// Asks process `pid` to end (SIGTERM).
    pub(crate) fn kill(env: &Env, pid: u32) {
        let _ = env.run(
            Path::new("/bin/kill"),
            &[&pid.to_string()],
            Duration::from_secs(5),
        );
    }

    /// Whether process `pid` still runs. A zombie (the app's own child, not
    /// reaped yet) has let go of its socket, so it doesn't count.
    pub(crate) fn alive(env: &Env, pid: u32) -> bool {
        env.run(
            Path::new("/bin/ps"),
            &["-o", "stat=", "-p", &pid.to_string()],
            Duration::from_secs(2),
        )
        .is_some_and(|o| {
            o.success && !o.stdout.trim().is_empty() && !o.stdout.trim().starts_with('Z')
        })
    }
}

#[cfg(windows)]
mod win32 {
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_INVALID_PARAMETER, WAIT_TIMEOUT,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, TerminateProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
    };

    use crate::Env;

    /// Ends process `pid`. Its pipe closes once it has exited.
    pub(crate) fn kill(_env: &Env, pid: u32) {
        // SAFETY: the handle is checked before use and closed after.
        unsafe {
            let process = OpenProcess(PROCESS_TERMINATE, 0, pid);
            if !process.is_null() {
                TerminateProcess(process, 1);
                CloseHandle(process);
            }
        }
    }

    /// Whether process `pid` still runs: its handle isn't signalled yet.
    /// Only `ERROR_INVALID_PARAMETER` says no process has that pid. Any
    /// other refusal, such as access denied for one started elevated, means
    /// it is still there.
    pub(crate) fn alive(_env: &Env, pid: u32) -> bool {
        // SAFETY: the handle is checked before use and closed after.
        unsafe {
            let process = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
            if process.is_null() {
                return GetLastError() != ERROR_INVALID_PARAMETER;
            }
            let running = WaitForSingleObject(process, 0) == WAIT_TIMEOUT;
            CloseHandle(process);
            running
        }
    }
}
