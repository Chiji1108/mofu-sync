CREATE TABLE IF NOT EXISTS mofu_migrations (name TEXT PRIMARY KEY NOT NULL, checksum TEXT NOT NULL)
-- next
CREATE TABLE IF NOT EXISTS mofu_catalog (one INTEGER PRIMARY KEY CHECK (one=1), abi INTEGER NOT NULL, revision TEXT NOT NULL)
-- next
-- This local binding survives a server-requested rotation of the wire client id.
CREATE TABLE IF NOT EXISTS mofu_replica (one INTEGER PRIMARY KEY CHECK (one=1), marker TEXT NOT NULL)
