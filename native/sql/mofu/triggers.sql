CREATE TRIGGER {{insert_trigger}} AFTER INSERT ON {{tab}}
WHEN NEW.{{owner}} IS NOT NULL AND (SELECT quiet FROM mofu_client) = 0
BEGIN
  SELECT raise(ABORT,'a synced key cannot be null') WHERE {{missing}};
  SELECT raise(ABORT,'a synced row exceeds 2,000,000 bytes') WHERE {{size}} > 2000000;
  INSERT INTO mofu_edit VALUES(1, {{prefix}} || NEW.{{owner}}, {{literal}}, {{new_key}}, 'insert', NULL, {{new_values}}, {{parent_key}});
END
-- next
CREATE TRIGGER {{update_trigger}} AFTER UPDATE ON {{tab}}
WHEN (OLD.{{owner}} IS NOT NULL OR NEW.{{owner}} IS NOT NULL) AND (SELECT quiet FROM mofu_client) = 0
BEGIN
  SELECT raise(ABORT,'a synced key, actor, partition or parent cannot change')
    WHERE OLD.{{owner}} IS NOT NULL AND (OLD.{{owner}} COLLATE BINARY IS NOT NEW.{{owner}} OR {{fixed}});
  SELECT raise(ABORT,'a synced key cannot be null') WHERE {{missing}};
  SELECT raise(ABORT,'a synced row exceeds 2,000,000 bytes') WHERE {{size}} > 2000000;
  INSERT INTO mofu_edit VALUES(1, {{prefix}} || NEW.{{owner}}, {{literal}}, {{new_key}},
    iif(OLD.{{owner}} IS NULL, 'insert', 'update'), iif(OLD.{{owner}} IS NULL, NULL, {{old_values}}), {{new_values}}, {{parent_key}});
END
-- next
CREATE TRIGGER {{delete_trigger}} AFTER DELETE ON {{tab}}
WHEN OLD.{{owner}} IS NOT NULL AND (SELECT quiet FROM mofu_client) <> 1
BEGIN
  INSERT INTO mofu_edit VALUES(1, {{prefix}} || OLD.{{owner}}, {{literal}}, {{old_key}}, 'delete', {{old_values}}, NULL, NULL);
  {{cascade_body}}
END
