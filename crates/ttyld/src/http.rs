//! An HTTP client built off the startup path (issue #476). On macOS,
//! building a `reqwest` client with native roots reads the trust settings of
//! every certificate in the keychain, which took about 5 s in a debug build
//! and a good part of one in a release build, all before ttyld answered on
//! its socket. [`Http::warming`] returns at once and builds on its own
//! thread; the first request waits for it only if it isn't done yet.

use std::ops::Deref;
use std::sync::{Arc, OnceLock};

/// A [`reqwest::Client`] that builds in the background. It derefs to the
/// client, so `http.get(url)` works as before.
pub struct Http {
    cell: Arc<OnceLock<reqwest::Client>>,
    make: fn() -> reqwest::Client,
}

impl Http {
    /// Starts building with `make` on a new thread and returns.
    pub fn warming(make: fn() -> reqwest::Client) -> Self {
        let cell = Arc::new(OnceLock::new());
        let warm = Arc::clone(&cell);
        std::thread::spawn(move || {
            warm.get_or_init(make);
        });
        Self { cell, make }
    }
}

impl Deref for Http {
    type Target = reqwest::Client;

    /// The client; built here if the background thread hasn't finished (a
    /// build in progress is waited for, never repeated).
    fn deref(&self) -> &reqwest::Client {
        self.cell.get_or_init(self.make)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static BUILT: AtomicUsize = AtomicUsize::new(0);

    fn slow() -> reqwest::Client {
        BUILT.fetch_add(1, Ordering::SeqCst);
        std::thread::sleep(std::time::Duration::from_millis(300));
        reqwest::Client::new()
    }

    #[test]
    fn it_returns_before_the_client_is_built_and_builds_it_once() {
        let start = std::time::Instant::now();
        let http = Http::warming(slow);
        assert!(
            start.elapsed() < std::time::Duration::from_millis(250),
            "the constructor must not wait for the build"
        );
        // Asking early waits for the build in progress rather than repeating it.
        let _ = http.get("http://127.0.0.1:1/");
        let _ = http.get("http://127.0.0.1:1/");
        assert_eq!(BUILT.load(Ordering::SeqCst), 1);
    }
}
