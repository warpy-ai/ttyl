//! The app API's listener on Windows: a named pipe (see
//! [`ttyl_client::local`]) that only the user running ttyld can open.

use std::ffi::c_void;
use std::io;
use std::path::Path;
use std::ptr::null_mut;

use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
use windows_sys::Win32::Foundation::{CloseHandle, LocalFree, HANDLE};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows_sys::Win32::Security::{
    GetTokenInformation, TokenUser, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY,
    TOKEN_USER,
};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

/// Accepts clients on the pipe. One instance always waits for the next
/// client; accepting one creates its successor.
pub struct PipeListener {
    name: String,
    next: NamedPipeServer,
    owner_only: OwnerOnly,
}

impl PipeListener {
    /// Creates the pipe for `socket`. Fails if the pipe already exists:
    /// another ttyld is serving it, or another program took the name.
    pub fn bind(socket: &Path) -> io::Result<Self> {
        let name = ttyl_client::local::pipe_name(socket);
        let owner_only = OwnerOnly::new()?;
        let next = owner_only.create(&name, true)?;
        Ok(Self {
            name,
            next,
            owner_only,
        })
    }

    /// A fresh instance, retried until Windows grants one.
    async fn instance(&self) -> NamedPipeServer {
        loop {
            match self.owner_only.create(&self.name, false) {
                Ok(pipe) => return pipe,
                Err(e) => {
                    tracing::error!("can't create another instance of {}: {e}", self.name);
                    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                }
            }
        }
    }
}

impl axum::serve::Listener for PipeListener {
    type Io = NamedPipeServer;
    type Addr = String;

    async fn accept(&mut self) -> (Self::Io, Self::Addr) {
        loop {
            let connected = self.next.connect().await;
            let fresh = self.instance().await;
            let pipe = std::mem::replace(&mut self.next, fresh);
            match connected {
                Ok(()) => return (pipe, self.name.clone()),
                Err(e) => tracing::warn!("a client failed to connect to {}: {e}", self.name),
            }
        }
    }

    fn local_addr(&self) -> io::Result<Self::Addr> {
        Ok(self.name.clone())
    }
}

/// A security descriptor whose only entry gives the current user full
/// access, so other users on the machine can't open the pipe.
struct OwnerOnly(PSECURITY_DESCRIPTOR);

// The descriptor is only read, by `CreateNamedPipeW`, and freed once.
unsafe impl Send for OwnerOnly {}
unsafe impl Sync for OwnerOnly {}

impl OwnerOnly {
    fn new() -> io::Result<Self> {
        let sddl: Vec<u16> = format!("D:P(A;;GA;;;{})", user_sid()?)
            .encode_utf16()
            .chain([0])
            .collect();
        let mut sd: PSECURITY_DESCRIPTOR = null_mut();
        // SAFETY: `sddl` is NUL-terminated; on success `sd` is a descriptor
        // allocated with LocalAlloc, freed in `drop`.
        let ok = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut sd,
                null_mut(),
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(sd))
    }

    fn create(&self, name: &str, first: bool) -> io::Result<NamedPipeServer> {
        let mut attrs = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: self.0,
            bInheritHandle: 0,
        };
        // SAFETY: `attrs` and the descriptor it points to outlive the call,
        // which copies them into the pipe.
        unsafe {
            ServerOptions::new()
                .first_pipe_instance(first)
                .reject_remote_clients(true)
                .create_with_security_attributes_raw(name, &mut attrs as *mut _ as *mut c_void)
        }
    }
}

impl Drop for OwnerOnly {
    fn drop(&mut self) {
        // SAFETY: allocated by ConvertStringSecurityDescriptorToSecurityDescriptorW.
        unsafe { LocalFree(self.0) };
    }
}

/// The SID of the user running ttyld, as `S-1-5-21-…`.
fn user_sid() -> io::Result<String> {
    // SAFETY: each out-pointer is valid for its call; the token and the
    // string are released before returning.
    unsafe {
        let mut token: HANDLE = null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut len = 0u32;
        GetTokenInformation(token, TokenUser, null_mut(), 0, &mut len);
        // u64s keep TOKEN_USER's pointer aligned.
        let mut buf = vec![0u64; (len as usize).div_ceil(8)];
        let ok = GetTokenInformation(token, TokenUser, buf.as_mut_ptr().cast(), len, &mut len);
        let err = io::Error::last_os_error();
        CloseHandle(token);
        if ok == 0 {
            return Err(err);
        }
        if (len as usize) < std::mem::size_of::<TOKEN_USER>() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!("the token's user is {len} bytes, too short for TOKEN_USER"),
            ));
        }
        let user = &*buf.as_ptr().cast::<TOKEN_USER>();
        let mut s = null_mut();
        if ConvertSidToStringSidW(user.User.Sid, &mut s) == 0 {
            return Err(io::Error::last_os_error());
        }
        let n = (0..).take_while(|&i| *s.add(i) != 0).count();
        let sid = String::from_utf16_lossy(std::slice::from_raw_parts(s, n));
        LocalFree(s.cast());
        Ok(sid)
    }
}
