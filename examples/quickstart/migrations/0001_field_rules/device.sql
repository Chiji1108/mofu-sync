CREATE TABLE "_mofu_validate" (failed INTEGER, CONSTRAINT "mofu:type:todos.title" CHECK (failed<>0), CONSTRAINT "mofu:unicode:todos.title" CHECK (failed<>1), CONSTRAINT "mofu:minLength:todos.title" CHECK (failed<>2), CONSTRAINT "mofu:maxLength:todos.title" CHECK (failed<>3));
-- mofu:next
INSERT INTO "_mofu_validate" SELECT failed FROM (SELECT CASE WHEN NOT ("title" IS NULL OR (typeof("title")='text')) THEN 0 WHEN NOT ("title" IS NULL OR (instr("title",char(0))=0)) THEN 1 WHEN NOT ("title" IS NULL OR (length("title")>=1)) THEN 2 WHEN NOT ("title" IS NULL OR (length("title")<=200)) THEN 3 END AS failed FROM "todos") WHERE failed IS NOT NULL LIMIT 1;
-- mofu:next
DROP TABLE "_mofu_validate";
-- mofu:next
CREATE TRIGGER "_mofu_check_insert_17dc71390a2330138873" BEFORE INSERT ON "todos"
BEGIN
  SELECT CASE
    WHEN NOT (NEW."title" IS NULL OR (typeof(NEW."title")='text')) THEN RAISE(ABORT,'mofu:type:todos.title')
    WHEN NOT (NEW."title" IS NULL OR (instr(NEW."title",char(0))=0)) THEN RAISE(ABORT,'mofu:unicode:todos.title')
    WHEN NOT (NEW."title" IS NULL OR (length(NEW."title")>=1)) THEN RAISE(ABORT,'mofu:minLength:todos.title')
    WHEN NOT (NEW."title" IS NULL OR (length(NEW."title")<=200)) THEN RAISE(ABORT,'mofu:maxLength:todos.title')
  END;
END;
-- mofu:next
CREATE TRIGGER "_mofu_check_update_17dc71390a2330138873" BEFORE UPDATE OF "title" ON "todos"
BEGIN
  SELECT CASE
    WHEN NOT (NEW."title" IS NULL OR (typeof(NEW."title")='text')) THEN RAISE(ABORT,'mofu:type:todos.title')
    WHEN NOT (NEW."title" IS NULL OR (instr(NEW."title",char(0))=0)) THEN RAISE(ABORT,'mofu:unicode:todos.title')
    WHEN NOT (NEW."title" IS NULL OR (length(NEW."title")>=1)) THEN RAISE(ABORT,'mofu:minLength:todos.title')
    WHEN NOT (NEW."title" IS NULL OR (length(NEW."title")<=200)) THEN RAISE(ABORT,'mofu:maxLength:todos.title')
  END;
END;
