-- Each section is a single statement. The caller owns the transaction.
CREATE TABLE IF NOT EXISTS mofu_client (
  one INTEGER PRIMARY KEY CHECK (one = 1),
  client TEXT NOT NULL, account TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0,
  quiet INTEGER NOT NULL DEFAULT 0, format INTEGER NOT NULL DEFAULT 1
)
-- next
CREATE TABLE IF NOT EXISTS mofu_schema (
  name TEXT NOT NULL PRIMARY KEY, actor TEXT NOT NULL, spec TEXT NOT NULL
)
-- next
CREATE TABLE IF NOT EXISTS mofu_actors (
  name TEXT NOT NULL PRIMARY KEY,
  id TEXT, cursor INTEGER, seen INTEGER NOT NULL DEFAULT 0, synced_identity TEXT,
  sent INTEGER, last_batch INTEGER NOT NULL, own TEXT NOT NULL DEFAULT '[]'
)
-- next
-- The app can read arrival and pending. Record holds metadata, and the
-- confirmed values only while the app's row may differ from them.
CREATE TABLE IF NOT EXISTS mofu_rows (
  actor TEXT NOT NULL, "table" TEXT NOT NULL, "key" TEXT NOT NULL,
  arrival INTEGER, pending INTEGER, record TEXT NOT NULL,
  PRIMARY KEY (actor, "table", "key")
)
-- next
CREATE TABLE IF NOT EXISTS mofu_outbox (
  seq INTEGER PRIMARY KEY, actor TEXT NOT NULL, "table" TEXT NOT NULL, "key" TEXT NOT NULL,
  op TEXT NOT NULL
)
-- next
CREATE INDEX IF NOT EXISTS mofu_outbox_key ON mofu_outbox(actor, "table", "key")
-- next
CREATE INDEX IF NOT EXISTS mofu_outbox_order ON mofu_outbox(actor, seq)
-- next
CREATE TABLE IF NOT EXISTS mofu_atomic (
  one INTEGER PRIMARY KEY CHECK (one = 1), id INTEGER NOT NULL, actor TEXT NOT NULL, bytes INTEGER NOT NULL
)
-- next
CREATE TABLE IF NOT EXISTS mofu_partitions (
  actor TEXT NOT NULL, "table" TEXT NOT NULL, part TEXT NOT NULL, touched INTEGER NOT NULL,
  ranges TEXT NOT NULL DEFAULT '[]', PRIMARY KEY (actor, "table", part)
)
-- next
CREATE TABLE IF NOT EXISTS mofu_outcomes (id INTEGER PRIMARY KEY AUTOINCREMENT, outcome TEXT NOT NULL)
-- next
CREATE TABLE IF NOT EXISTS mofu_files (
  actor TEXT NOT NULL, id TEXT NOT NULL, size INTEGER NOT NULL, type TEXT NOT NULL, made INTEGER NOT NULL,
  state TEXT NOT NULL, upload TEXT, marks TEXT NOT NULL DEFAULT '[]', touched INTEGER NOT NULL,
  PRIMARY KEY (actor, id)
)
-- next
-- Keep bytes beside the local outbox so a write, including from a widget,
-- either commits both reference and contents or neither.
CREATE TABLE IF NOT EXISTS mofu_file_chunks (
  actor TEXT NOT NULL, id TEXT NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL,
  PRIMARY KEY (actor, id, part),
  FOREIGN KEY (actor, id) REFERENCES mofu_files(actor, id) ON DELETE CASCADE
) WITHOUT ROWID
-- next
CREATE INDEX IF NOT EXISTS mofu_files_pending ON mofu_files(actor,touched,id)
  WHERE made AND state<>'stored'
-- next
-- Parts that precede the commit of a difference. Cleared on a new hello.
CREATE TABLE IF NOT EXISTS mofu_inbox (
  n INTEGER PRIMARY KEY, actor TEXT NOT NULL, "table" TEXT NOT NULL, "key" TEXT NOT NULL, change TEXT NOT NULL
)
-- next
CREATE INDEX IF NOT EXISTS mofu_inbox_key ON mofu_inbox(actor, "table", "key")
-- next
-- These tables are empty at commit. No TEMP object is needed on any
-- connection. An app extension can write without starting a sync client.
CREATE TABLE IF NOT EXISTS mofu_edit (
  one INTEGER PRIMARY KEY CHECK (one = 1), actor TEXT NOT NULL, "table" TEXT NOT NULL, "key" TEXT NOT NULL,
  kind TEXT NOT NULL, before_row TEXT, after_row TEXT, parent_key TEXT
)
-- next
CREATE TABLE IF NOT EXISTS mofu_delta (
  name TEXT PRIMARY KEY NOT NULL, strategy TEXT NOT NULL, write TEXT NOT NULL
)
-- next
CREATE TABLE IF NOT EXISTS mofu_dirty ("table" TEXT NOT NULL, "key" TEXT NOT NULL, PRIMARY KEY ("table", "key"))
-- next
CREATE TABLE IF NOT EXISTS mofu_work (
  "table" TEXT NOT NULL, "key" TEXT NOT NULL, before_row TEXT, base TEXT, shown TEXT,
  PRIMARY KEY ("table", "key")
)
-- next
CREATE TABLE IF NOT EXISTS mofu_pass (
  one INTEGER PRIMARY KEY CHECK (one = 1), actor TEXT NOT NULL, mode TEXT NOT NULL, info TEXT NOT NULL
)
-- next
CREATE TABLE IF NOT EXISTS mofu_step (
  one INTEGER PRIMARY KEY CHECK (one = 1), "table" TEXT NOT NULL, "key" TEXT NOT NULL,
  kind TEXT NOT NULL, op TEXT NOT NULL, seq INTEGER
)
-- next
CREATE TABLE IF NOT EXISTS mofu_results (seq INTEGER PRIMARY KEY, outcome TEXT NOT NULL, reason TEXT)
-- next
CREATE INDEX IF NOT EXISTS mofu_parent ON mofu_rows(actor,"table",json_extract(record,'$.parent')) WHERE json_extract(record,'$.parent') IS NOT NULL
-- next
CREATE TABLE IF NOT EXISTS mofu_versions(name TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL) WITHOUT ROWID
-- next
CREATE INDEX IF NOT EXISTS mofu_outcomes_actor ON mofu_outcomes(outcome ->> 'actor', outcome ->> 'table')
