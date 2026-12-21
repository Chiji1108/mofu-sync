-- Shared by all native files, including apps without sync.
CREATE TABLE IF NOT EXISTS mofu_migrations (name TEXT PRIMARY KEY NOT NULL, checksum TEXT NOT NULL)
-- next
CREATE TABLE IF NOT EXISTS mofu_catalog (one INTEGER PRIMARY KEY CHECK (one=1), abi INTEGER NOT NULL, revision TEXT NOT NULL)
-- next
CREATE TABLE IF NOT EXISTS mofu_client (
  one INTEGER PRIMARY KEY CHECK (one = 1),
  client TEXT NOT NULL, account TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0,
  quiet INTEGER NOT NULL DEFAULT 0, format INTEGER NOT NULL DEFAULT 1
)
-- next
CREATE TABLE IF NOT EXISTS mofu_versions(name TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL) WITHOUT ROWID
