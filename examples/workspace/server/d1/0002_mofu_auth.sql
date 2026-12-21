-- Apply once after Better Auth's default D1 tables. The queue stores IDs,
-- never bearer tokens or historical copies of profile data.
CREATE TABLE mofu_auth_events(
  revision INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  session_id TEXT,
  end_all INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  -- Put new deliveries behind retries whose deadline has already passed.
  due INTEGER NOT NULL DEFAULT (unixepoch()*1000)
);
-- mofu:next
CREATE INDEX mofu_auth_due ON mofu_auth_events(due,revision);
-- mofu:next
CREATE INDEX mofu_auth_profiles ON mofu_auth_events(user_id,revision) WHERE session_id IS NULL;
-- mofu:next
CREATE INDEX mofu_auth_fences ON mofu_auth_events(user_id,revision) WHERE end_all=1;
-- mofu:next
CREATE TABLE mofu_suspended(
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES "user"(id) ON DELETE CASCADE
) WITHOUT ROWID;
-- mofu:next
CREATE TRIGGER mofu_session_end AFTER DELETE ON "session"
BEGIN
  INSERT INTO mofu_auth_events(user_id,session_id) VALUES(OLD.userId,OLD.id);
END;
-- mofu:next
CREATE TRIGGER mofu_profile_created AFTER INSERT ON "user"
BEGIN
  INSERT INTO mofu_auth_events(user_id) VALUES(NEW.id);
END;
-- mofu:next
CREATE TRIGGER mofu_profile_changed AFTER UPDATE OF name,image ON "user"
WHEN OLD.name IS NOT NEW.name OR OLD.image IS NOT NEW.image
BEGIN
  INSERT INTO mofu_auth_events(user_id) VALUES(NEW.id);
END;
-- mofu:next
CREATE TRIGGER mofu_profile_deleted AFTER DELETE ON "user"
BEGIN
  INSERT INTO mofu_auth_events(user_id,end_all) VALUES(OLD.id,1);
END;
-- mofu:next
CREATE TRIGGER mofu_suspend AFTER INSERT ON mofu_suspended
BEGIN
  DELETE FROM "session" WHERE userId=NEW.user_id;
  INSERT INTO mofu_auth_events(user_id,end_all) VALUES(NEW.user_id,1);
END;
-- mofu:next
CREATE TRIGGER mofu_reinstate AFTER DELETE ON mofu_suspended
BEGIN
  INSERT INTO mofu_auth_events(user_id) VALUES(OLD.user_id);
END;
-- mofu:next
CREATE TRIGGER mofu_check_suspension BEFORE INSERT ON "session"
WHEN EXISTS(SELECT 1 FROM mofu_suspended WHERE user_id=NEW.userId)
BEGIN
  SELECT RAISE(ABORT,'Account suspended');
END;
-- mofu:next
INSERT INTO mofu_auth_events(user_id) SELECT id FROM "user";
