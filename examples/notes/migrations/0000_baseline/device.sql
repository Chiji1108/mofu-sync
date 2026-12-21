CREATE TABLE notes (id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL);
-- mofu:next
CREATE INDEX notes_by_title ON notes(title);
-- mofu:next
CREATE VIEW old_titles AS SELECT id, title FROM notes;
