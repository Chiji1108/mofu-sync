-- The app owns these two header fields, including after an upgrade.
PRAGMA application_id = 0x4E4F5445;
PRAGMA user_version = 17;

CREATE TABLE notes (id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL);
CREATE INDEX notes_by_title ON notes(title);
CREATE VIEW old_titles AS SELECT id, title FROM notes;

INSERT INTO notes VALUES ('chosen', 'Coffee ☕'), ('kept', 'Private');
