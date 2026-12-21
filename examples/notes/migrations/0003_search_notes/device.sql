CREATE TABLE _mofu_search_6e6f746573_keys (id INTEGER PRIMARY KEY, k0 NOT NULL, UNIQUE(k0));
-- mofu:next
CREATE VIRTUAL TABLE _mofu_search_6e6f746573 USING fts5(v0,v1, tokenize='trigram');
-- mofu:next
INSERT INTO _mofu_search_6e6f746573_keys(k0) SELECT t."id" FROM "notes" t;
-- mofu:next
INSERT INTO _mofu_search_6e6f746573(rowid,v0,v1) SELECT m.id,t."title",t."draft" FROM "notes" t JOIN _mofu_search_6e6f746573_keys m ON m.k0 COLLATE BINARY = t."id";
-- mofu:next
CREATE TRIGGER _mofu_search_6e6f746573_insert AFTER INSERT ON "notes"
BEGIN
  DELETE FROM _mofu_search_6e6f746573 WHERE rowid=(SELECT id FROM _mofu_search_6e6f746573_keys WHERE k0 COLLATE BINARY = NEW."id");
  INSERT INTO _mofu_search_6e6f746573_keys(k0) SELECT NEW."id" WHERE NOT EXISTS (SELECT 1 FROM _mofu_search_6e6f746573_keys WHERE k0 COLLATE BINARY = NEW."id");
  INSERT INTO _mofu_search_6e6f746573(rowid,v0,v1) SELECT id,NEW."title",NEW."draft" FROM _mofu_search_6e6f746573_keys WHERE k0 COLLATE BINARY = NEW."id";
END;
-- mofu:next
CREATE TRIGGER _mofu_search_6e6f746573_update AFTER UPDATE ON "notes"
WHEN OLD."id" COLLATE BINARY IS NOT NEW."id" OR OLD."title" COLLATE BINARY IS NOT NEW."title" OR OLD."draft" COLLATE BINARY IS NOT NEW."draft"
BEGIN
  DELETE FROM _mofu_search_6e6f746573 WHERE rowid=(SELECT id FROM _mofu_search_6e6f746573_keys WHERE k0 COLLATE BINARY = OLD."id");
  DELETE FROM _mofu_search_6e6f746573_keys WHERE k0 COLLATE BINARY = OLD."id";
  DELETE FROM _mofu_search_6e6f746573 WHERE rowid=(SELECT id FROM _mofu_search_6e6f746573_keys WHERE k0 COLLATE BINARY = NEW."id");
  INSERT INTO _mofu_search_6e6f746573_keys(k0) SELECT NEW."id" WHERE NOT EXISTS (SELECT 1 FROM _mofu_search_6e6f746573_keys WHERE k0 COLLATE BINARY = NEW."id");
  INSERT INTO _mofu_search_6e6f746573(rowid,v0,v1) SELECT id,NEW."title",NEW."draft" FROM _mofu_search_6e6f746573_keys WHERE k0 COLLATE BINARY = NEW."id";
END;
-- mofu:next
CREATE TRIGGER _mofu_search_6e6f746573_delete AFTER DELETE ON "notes"
BEGIN
  DELETE FROM _mofu_search_6e6f746573 WHERE rowid=(SELECT id FROM _mofu_search_6e6f746573_keys WHERE k0 COLLATE BINARY = OLD."id");
  DELETE FROM _mofu_search_6e6f746573_keys WHERE k0 COLLATE BINARY = OLD."id";
END;
