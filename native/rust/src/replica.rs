use crate::{Error, Result};
use rusqlite::{Connection, OptionalExtension};
use std::{
    fs::{File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;

/// File-backed databases bind to a small file outside the SQLite backup.
/// Keep a separate marker for each database, outside the backup set.
#[derive(Clone, Debug, Default)]
pub struct ReplicaOptions {
    /// Defaults to the database path with `.mofu-replica` appended.
    pub marker_file: Option<PathBuf>,
    /// Only enable after confirming a restore and saving the original.
    /// An unmatched marker then rotates the client and records unconfirmed
    /// writes as unknown. A matching marker always preserves the queue.
    pub recover_copy: bool,
}

fn read(path: &Path) -> Result<Option<String>> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let mut raw = String::new();
    file.take(44).read_to_string(&mut raw)?;
    let parsed = raw
        .strip_prefix("mofu:1:")
        .and_then(|id| Uuid::parse_str(id).ok());
    if !parsed.is_some_and(|id| raw == format!("mofu:1:{id}")) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid replica marker. Verify its path or restore the original marker.",
        )
        .into());
    }
    Ok(Some(raw))
}

impl ReplicaOptions {
    /// Called with the write lock held. A failed commit can leave a marker
    /// without its database binding. A later first open can safely reuse it.
    pub(crate) fn bind(self, db: &Connection, reset: impl FnOnce() -> Result<()>) -> Result<()> {
        let path = match (db.path(), self.marker_file) {
            (Some(""), _) => return Ok(()),
            (_, Some(path)) => path,
            (Some(path), None) => PathBuf::from(format!("{path}.mofu-replica")),
            (None, None) => {
                return Err(Error::Value(
                    "Unknown SQLite path. Supply marker_file.".into(),
                ));
            }
        };
        let stored: Option<String> = db
            .query_row("SELECT marker FROM mofu_replica", [], |r| r.get(0))
            .optional()?;
        let actual = read(&path)?;
        if stored.is_some() {
            if stored == actual {
                return Ok(());
            }
            if !self.recover_copy {
                return Err(Error::ReplicaChanged);
            }
        }
        let marker = if let Some(existing) = actual {
            existing
        } else {
            let value = format!("mofu:1:{}", Uuid::new_v4());
            let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
            file.write_all(value.as_bytes())?;
            file.sync_all()?;
            value
        };
        if stored.is_some() {
            reset()?;
        }
        db.execute("INSERT OR REPLACE INTO mofu_replica VALUES(1,?)", [marker])?;
        Ok(())
    }
}
