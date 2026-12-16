-- Beside the projection of messages, in the same database: which of them the index of meanings has not heard of yet.
CREATE TABLE to_embed (n INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, id TEXT NOT NULL);

CREATE TRIGGER message_made AFTER INSERT ON messages
BEGIN INSERT INTO to_embed (actor, id) VALUES (new.actor, new.id); END;

CREATE TRIGGER message_edited AFTER UPDATE ON messages WHEN old.body <> new.body
BEGIN INSERT INTO to_embed (actor, id) VALUES (new.actor, new.id); END;

CREATE TRIGGER message_gone AFTER DELETE ON messages
BEGIN INSERT INTO to_embed (actor, id) VALUES (old.actor, old.id); END;
