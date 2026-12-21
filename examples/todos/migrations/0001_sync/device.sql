-- One prefix for the whole file, shared by primary and foreign keys.
-- This migration and its receipt commit in the same SQLite transaction.
CREATE TABLE imported_device AS SELECT lower(hex(randomblob(16))) AS prefix;
-- mofu:next
ALTER TABLE lists RENAME TO imported_lists;
-- mofu:next
ALTER TABLE todos RENAME TO imported_todos;
-- mofu:next
CREATE TABLE lists (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  person TEXT
);
-- mofu:next
CREATE TABLE todos (
  id TEXT PRIMARY KEY NOT NULL,
  listId TEXT NOT NULL,
  title TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  createdAt INTEGER NOT NULL,
  person TEXT
);
-- mofu:next
INSERT INTO lists (id, name)
SELECT prefix || '-' || id, name FROM imported_lists, imported_device;
-- mofu:next
INSERT INTO todos (id, listId, title, done, createdAt)
SELECT prefix || '-' || id, prefix || '-' || listId, title, done, createdAt FROM imported_todos, imported_device;
-- mofu:next
CREATE INDEX todos_by_list ON todos (listId);
-- mofu:next
DROP TABLE imported_todos;
-- mofu:next
DROP TABLE imported_lists;
-- mofu:next
DROP TABLE imported_device;
