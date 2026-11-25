//! One-time moves for installs made before the project was renamed to ttyl.
//! Old names appear here and nowhere else.

use std::path::Path;

use rusqlite::Connection;

/// The data folder, profiles folder, database and per-profile settings file
/// as they were named before the rename.
pub const OLD_DB: &str = "clippy.db";
pub const OLD_PROFILE_CONFIG: &str = "clippy.json";

/// The old data folder for the default location.
pub fn old_data_dir(home: &Path) -> std::path::PathBuf {
    if cfg!(target_os = "macos") {
        home.join("Library/Application Support/Clippy")
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| home.join(".local/share"))
            .join("clippy")
    }
}

/// Renames `old` to `new` when only `old` exists. Errors are logged, not
/// fatal: a fresh start is better than no start.
pub fn move_dir(old: &Path, new: &Path) {
    if !old.is_dir() || new.exists() {
        return;
    }
    if let Some(parent) = new.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    match std::fs::rename(old, new) {
        Ok(()) => tracing::info!("moved {} to {}", old.display(), new.display()),
        Err(e) => tracing::warn!("couldn't move {} to {}: {e}", old.display(), new.display()),
    }
}

/// Inside the data folder: the database file and the per-mate folders.
pub fn data_dir(dir: &Path, db: &str) {
    for (old, new) in [(OLD_DB, db), ("clippys", "mates")] {
        let (old, new) = (dir.join(old), dir.join(new));
        if old.exists() && !new.exists() {
            let _ = std::fs::rename(&old, &new);
            // SQLite's side files follow the database.
            for ext in ["-wal", "-shm"] {
                let side = |p: &Path| {
                    let mut s = p.as_os_str().to_owned();
                    s.push(ext);
                    std::path::PathBuf::from(s)
                };
                let _ = std::fs::rename(side(&old), side(&new));
            }
        }
    }
}

/// Each profile's settings file.
pub fn profiles(dir: &Path, config: &str) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for e in entries.flatten() {
        let (old, new) = (e.path().join(OLD_PROFILE_CONFIG), e.path().join(config));
        if old.is_file() && !new.exists() {
            let _ = std::fs::rename(old, new);
        }
    }
}

/// Renames the old tables, columns and role in a database made before the
/// rename. Runs before the schema, inside one transaction.
pub fn database(conn: &Connection) -> rusqlite::Result<()> {
    let old: i64 = conn.query_row(
        "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'clippys'",
        [],
        |r| r.get(0),
    )?;
    if old == 0 {
        return Ok(());
    }
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch(
        "DROP INDEX IF EXISTS clippys_open;
         DROP INDEX IF EXISTS messages_clippy;
         ALTER TABLE clippys RENAME TO mates;",
    )?;
    // Tables added in later versions may be missing from an old database.
    for (table, old, new) in [
        ("messages", "clippy_id", "mate_id"),
        ("approvals", "clippy_id", "mate_id"),
        ("files", "clippy_id", "mate_id"),
        ("routines", "clippy", "mate"),
        ("routine_runs", "clippy_id", "mate_id"),
        ("merges", "clippy_id", "mate_id"),
        ("audit_log", "clippy_id", "mate_id"),
    ] {
        let has: i64 = tx.query_row(
            &format!("SELECT count(*) FROM pragma_table_info('{table}') WHERE name = ?1"),
            [old],
            |r| r.get(0),
        )?;
        if has > 0 {
            tx.execute_batch(&format!("ALTER TABLE {table} RENAME COLUMN {old} TO {new}"))?;
        }
    }
    tx.execute(
        "UPDATE messages SET role = 'mate' WHERE role = 'clippy'",
        [],
    )?;
    tx.commit()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_old_database_opens_with_its_mates_and_messages() {
        let t = tempfile::tempdir().unwrap();
        let path = t.path().join("old.db");
        {
            let c = Connection::open(&path).unwrap();
            let old_schema = crate::db::SCHEMA
                .replace("mate_id", "clippy_id")
                .replace("    mate          TEXT", "    clippy        TEXT")
                .replace("mates", "clippys")
                .replace("messages_mate", "messages_clippy");
            c.execute_batch(&old_schema).unwrap();
            c.execute_batch(
                "INSERT INTO clippys (id, number, profile, slot, secret, created_at)
                   VALUES ('c1', 1, 'default', 0, 's', 0);
                 INSERT INTO messages (id, seq, clippy_id, role, text, created_at)
                   VALUES ('m1', 1, 'c1', 'clippy', 'hi', 0);",
            )
            .unwrap();
        }
        let c = crate::db::open(&path).unwrap();
        let (mate, role): (String, String) = c
            .query_row("SELECT mate_id, role FROM messages", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!((mate.as_str(), role.as_str()), ("c1", "mate"));
        let n: i64 = c
            .query_row("SELECT count(*) FROM mates", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn data_and_profile_files_move_once() {
        let t = tempfile::tempdir().unwrap();
        let (old, new) = (t.path().join("Old"), t.path().join("new/ttyl"));
        std::fs::create_dir_all(old.join("clippys/c1")).unwrap();
        std::fs::write(old.join(OLD_DB), "db").unwrap();
        move_dir(&old, &new);
        data_dir(&new, "ttyl.db");
        assert!(!old.exists());
        assert!(new.join("ttyl.db").is_file());
        assert!(new.join("mates/c1").is_dir());

        let profiles = t.path().join("profiles");
        std::fs::create_dir_all(profiles.join("work")).unwrap();
        std::fs::write(profiles.join("work").join(OLD_PROFILE_CONFIG), "{}").unwrap();
        self::profiles(&profiles, "ttyl.json");
        assert!(profiles.join("work/ttyl.json").is_file());
    }
}
