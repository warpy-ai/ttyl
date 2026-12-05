//! Where ttyld keeps third-party OAuth tokens and app credentials: the
//! macOS Keychain on a Mac, owner-only files elsewhere (Linux, and Windows
//! until ttyld uses its Credential Manager). Never in a profile folder, so tokens can't reach git, a
//! profile copy or a backup of `~/ttyl`.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

/// Keychain service name for every item ttyld stores.
pub const SERVICE: &str = "ai.warpy.ttyl";

pub trait SecretStore: Send + Sync {
    fn get(&self, account: &str) -> anyhow::Result<Option<String>>;
    fn set(&self, account: &str, value: &str) -> anyhow::Result<()>;
    /// Deleting something that isn't there is not an error.
    fn delete(&self, account: &str) -> anyhow::Result<()>;
}

/// The platform's store: the login Keychain on macOS, files elsewhere.
/// `TTYL_SECRETS=file` picks the files on a Mac too, for a throwaway
/// ttyld: each new build is a new binary to the Keychain, which asks for
/// the login password again.
pub fn platform_store(data_dir: &std::path::Path) -> Box<dyn SecretStore> {
    #[cfg(target_os = "macos")]
    {
        if std::env::var_os("TTYL_SECRETS").is_some_and(|v| v == "file") {
            return Box::new(FileStore::new(data_dir.join("secrets")));
        }
        Box::new(KeychainStore)
    }
    #[cfg(not(target_os = "macos"))]
    {
        Box::new(FileStore::new(data_dir.join("secrets")))
    }
}

/// Generic passwords in the login Keychain, service [`SERVICE`].
#[cfg(target_os = "macos")]
pub struct KeychainStore;

#[cfg(target_os = "macos")]
impl SecretStore for KeychainStore {
    fn get(&self, account: &str) -> anyhow::Result<Option<String>> {
        match keyring::Entry::new(SERVICE, account)?.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    fn set(&self, account: &str, value: &str) -> anyhow::Result<()> {
        Ok(keyring::Entry::new(SERVICE, account)?.set_password(value)?)
    }

    fn delete(&self, account: &str) -> anyhow::Result<()> {
        match keyring::Entry::new(SERVICE, account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.into()),
        }
    }
}

/// One `0600` file per item in a `0700` folder.
pub struct FileStore {
    dir: PathBuf,
}

impl FileStore {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    fn path(&self, account: &str) -> PathBuf {
        let safe: String = account
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c
                } else {
                    '.'
                }
            })
            .collect();
        self.dir.join(safe)
    }
}

impl SecretStore for FileStore {
    fn get(&self, account: &str) -> anyhow::Result<Option<String>> {
        match std::fs::read_to_string(self.path(account)) {
            Ok(v) => Ok(Some(v)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    fn set(&self, account: &str, value: &str) -> anyhow::Result<()> {
        std::fs::create_dir_all(&self.dir)?;
        crate::util::restrict_to_owner(&self.dir, 0o700)?;
        Ok(crate::util::write_private(&self.path(account), value)?)
    }

    fn delete(&self, account: &str) -> anyhow::Result<()> {
        match std::fs::remove_file(self.path(account)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }
}

/// For tests.
#[derive(Default)]
pub struct MemoryStore(Mutex<HashMap<String, String>>);

impl SecretStore for MemoryStore {
    fn get(&self, account: &str) -> anyhow::Result<Option<String>> {
        Ok(self.0.lock().unwrap().get(account).cloned())
    }

    fn set(&self, account: &str, value: &str) -> anyhow::Result<()> {
        self.0
            .lock()
            .unwrap()
            .insert(account.to_owned(), value.to_owned());
        Ok(())
    }

    fn delete(&self, account: &str) -> anyhow::Result<()> {
        self.0.lock().unwrap().remove(account);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_store_round_trip_is_private() {
        let dir = tempfile::tempdir().unwrap();
        let store = FileStore::new(dir.path().join("secrets"));
        assert_eq!(store.get("token:default:linear").unwrap(), None);
        store.set("token:default:linear", "abc").unwrap();
        assert_eq!(
            store.get("token:default:linear").unwrap().as_deref(),
            Some("abc")
        );
        let path = store.path("token:default:linear");
        assert!(!path.file_name().unwrap().to_string_lossy().contains(':'));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        store.delete("token:default:linear").unwrap();
        store.delete("token:default:linear").unwrap();
        assert_eq!(store.get("token:default:linear").unwrap(), None);
    }

    #[test]
    fn ttyl_secrets_file_keeps_a_throwaway_ttyld_off_the_keychain() {
        let dir = tempfile::tempdir().unwrap();
        std::env::set_var("TTYL_SECRETS", "file");
        let store = platform_store(dir.path());
        store.set("throwaway-check", "abc").unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.path().join("secrets/throwaway-check")).unwrap(),
            "abc"
        );
    }
}
