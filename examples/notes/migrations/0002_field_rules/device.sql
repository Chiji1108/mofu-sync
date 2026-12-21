CREATE TABLE "_mofu_validate" (failed INTEGER, CONSTRAINT "mofu:type:notes.title" CHECK (failed<>0), CONSTRAINT "mofu:unicode:notes.title" CHECK (failed<>1), CONSTRAINT "mofu:maxLength:notes.title" CHECK (failed<>2));
-- mofu:next
INSERT INTO "_mofu_validate" SELECT failed FROM (SELECT CASE WHEN NOT ("title" IS NULL OR (typeof("title")='text')) THEN 0 WHEN NOT ("title" IS NULL OR (instr("title",char(0))=0)) THEN 1 WHEN NOT ("title" IS NULL OR (length("title")<=200)) THEN 2 END AS failed FROM "notes") WHERE failed IS NOT NULL LIMIT 1;
-- mofu:next
DROP TABLE "_mofu_validate";
-- mofu:next
CREATE TRIGGER "_mofu_check_insert_d74b1a53c62da27fc0f1" BEFORE INSERT ON "notes"
BEGIN
  SELECT CASE
    WHEN NOT (NEW."title" IS NULL OR (typeof(NEW."title")='text')) THEN RAISE(ABORT,'mofu:type:notes.title')
    WHEN NOT (NEW."title" IS NULL OR (instr(NEW."title",char(0))=0)) THEN RAISE(ABORT,'mofu:unicode:notes.title')
    WHEN NOT (NEW."title" IS NULL OR (length(NEW."title")<=200)) THEN RAISE(ABORT,'mofu:maxLength:notes.title')
  END;
END;
-- mofu:next
CREATE TRIGGER "_mofu_check_update_d74b1a53c62da27fc0f1" BEFORE UPDATE OF "title" ON "notes"
BEGIN
  SELECT CASE
    WHEN NOT (NEW."title" IS NULL OR (typeof(NEW."title")='text')) THEN RAISE(ABORT,'mofu:type:notes.title')
    WHEN NOT (NEW."title" IS NULL OR (instr(NEW."title",char(0))=0)) THEN RAISE(ABORT,'mofu:unicode:notes.title')
    WHEN NOT (NEW."title" IS NULL OR (length(NEW."title")<=200)) THEN RAISE(ABORT,'mofu:maxLength:notes.title')
  END;
END;
-- mofu:next
CREATE TABLE "_mofu_validate" (failed INTEGER, CONSTRAINT "mofu:type:notes.rating" CHECK (failed<>0), CONSTRAINT "mofu:minimum:notes.rating" CHECK (failed<>1), CONSTRAINT "mofu:maximum:notes.rating" CHECK (failed<>2));
-- mofu:next
INSERT INTO "_mofu_validate" SELECT failed FROM (SELECT CASE WHEN NOT ("rating" IS NULL OR (typeof("rating") IN ('integer','real') AND "rating" BETWEEN -1.7976931348623157e308 AND 1.7976931348623157e308)) THEN 0 WHEN NOT ("rating" IS NULL OR ("rating">=0)) THEN 1 WHEN NOT ("rating" IS NULL OR ("rating"<=5)) THEN 2 END AS failed FROM "notes") WHERE failed IS NOT NULL LIMIT 1;
-- mofu:next
DROP TABLE "_mofu_validate";
-- mofu:next
CREATE TRIGGER "_mofu_check_insert_d3e68b81de13651e29a6" BEFORE INSERT ON "notes"
BEGIN
  SELECT CASE
    WHEN NOT (NEW."rating" IS NULL OR (typeof(NEW."rating") IN ('integer','real') AND NEW."rating" BETWEEN -1.7976931348623157e308 AND 1.7976931348623157e308)) THEN RAISE(ABORT,'mofu:type:notes.rating')
    WHEN NOT (NEW."rating" IS NULL OR (NEW."rating">=0)) THEN RAISE(ABORT,'mofu:minimum:notes.rating')
    WHEN NOT (NEW."rating" IS NULL OR (NEW."rating"<=5)) THEN RAISE(ABORT,'mofu:maximum:notes.rating')
  END;
END;
-- mofu:next
CREATE TRIGGER "_mofu_check_update_d3e68b81de13651e29a6" BEFORE UPDATE OF "rating" ON "notes"
BEGIN
  SELECT CASE
    WHEN NOT (NEW."rating" IS NULL OR (typeof(NEW."rating") IN ('integer','real') AND NEW."rating" BETWEEN -1.7976931348623157e308 AND 1.7976931348623157e308)) THEN RAISE(ABORT,'mofu:type:notes.rating')
    WHEN NOT (NEW."rating" IS NULL OR (NEW."rating">=0)) THEN RAISE(ABORT,'mofu:minimum:notes.rating')
    WHEN NOT (NEW."rating" IS NULL OR (NEW."rating"<=5)) THEN RAISE(ABORT,'mofu:maximum:notes.rating')
  END;
END;
-- mofu:next
CREATE TABLE "_mofu_validate" (failed INTEGER, CONSTRAINT "mofu:type:notes.draft" CHECK (failed<>0), CONSTRAINT "mofu:unicode:notes.draft" CHECK (failed<>1), CONSTRAINT "mofu:maxLength:notes.draft" CHECK (failed<>2));
-- mofu:next
INSERT INTO "_mofu_validate" SELECT failed FROM (SELECT CASE WHEN NOT ("draft" IS NULL OR (typeof("draft")='text')) THEN 0 WHEN NOT ("draft" IS NULL OR (instr("draft",char(0))=0)) THEN 1 WHEN NOT ("draft" IS NULL OR (length("draft")<=2000)) THEN 2 END AS failed FROM "notes") WHERE failed IS NOT NULL LIMIT 1;
-- mofu:next
DROP TABLE "_mofu_validate";
-- mofu:next
CREATE TRIGGER "_mofu_check_insert_68480bed599692cb9702" BEFORE INSERT ON "notes"
BEGIN
  SELECT CASE
    WHEN NOT (NEW."draft" IS NULL OR (typeof(NEW."draft")='text')) THEN RAISE(ABORT,'mofu:type:notes.draft')
    WHEN NOT (NEW."draft" IS NULL OR (instr(NEW."draft",char(0))=0)) THEN RAISE(ABORT,'mofu:unicode:notes.draft')
    WHEN NOT (NEW."draft" IS NULL OR (length(NEW."draft")<=2000)) THEN RAISE(ABORT,'mofu:maxLength:notes.draft')
  END;
END;
-- mofu:next
CREATE TRIGGER "_mofu_check_update_68480bed599692cb9702" BEFORE UPDATE OF "draft" ON "notes"
BEGIN
  SELECT CASE
    WHEN NOT (NEW."draft" IS NULL OR (typeof(NEW."draft")='text')) THEN RAISE(ABORT,'mofu:type:notes.draft')
    WHEN NOT (NEW."draft" IS NULL OR (instr(NEW."draft",char(0))=0)) THEN RAISE(ABORT,'mofu:unicode:notes.draft')
    WHEN NOT (NEW."draft" IS NULL OR (length(NEW."draft")<=2000)) THEN RAISE(ABORT,'mofu:maxLength:notes.draft')
  END;
END;
-- mofu:next
CREATE TABLE "_mofu_validate" (failed INTEGER, CONSTRAINT "mofu:type:preferences.value" CHECK (failed<>0), CONSTRAINT "mofu:unicode:preferences.value" CHECK (failed<>1), CONSTRAINT "mofu:minLength:preferences.value" CHECK (failed<>2), CONSTRAINT "mofu:maxLength:preferences.value" CHECK (failed<>3));
-- mofu:next
INSERT INTO "_mofu_validate" SELECT failed FROM (SELECT CASE WHEN NOT ("value" IS NULL OR (typeof("value")='text')) THEN 0 WHEN NOT ("value" IS NULL OR (instr("value",char(0))=0)) THEN 1 WHEN NOT ("value" IS NULL OR (length("value")>=1)) THEN 2 WHEN NOT ("value" IS NULL OR (length("value")<=50)) THEN 3 END AS failed FROM "preferences") WHERE failed IS NOT NULL LIMIT 1;
-- mofu:next
DROP TABLE "_mofu_validate";
-- mofu:next
CREATE TRIGGER "_mofu_check_insert_014af7e306ac01cacf2d" BEFORE INSERT ON "preferences"
BEGIN
  SELECT CASE
    WHEN NOT (NEW."value" IS NULL OR (typeof(NEW."value")='text')) THEN RAISE(ABORT,'mofu:type:preferences.value')
    WHEN NOT (NEW."value" IS NULL OR (instr(NEW."value",char(0))=0)) THEN RAISE(ABORT,'mofu:unicode:preferences.value')
    WHEN NOT (NEW."value" IS NULL OR (length(NEW."value")>=1)) THEN RAISE(ABORT,'mofu:minLength:preferences.value')
    WHEN NOT (NEW."value" IS NULL OR (length(NEW."value")<=50)) THEN RAISE(ABORT,'mofu:maxLength:preferences.value')
  END;
END;
-- mofu:next
CREATE TRIGGER "_mofu_check_update_014af7e306ac01cacf2d" BEFORE UPDATE OF "value" ON "preferences"
BEGIN
  SELECT CASE
    WHEN NOT (NEW."value" IS NULL OR (typeof(NEW."value")='text')) THEN RAISE(ABORT,'mofu:type:preferences.value')
    WHEN NOT (NEW."value" IS NULL OR (instr(NEW."value",char(0))=0)) THEN RAISE(ABORT,'mofu:unicode:preferences.value')
    WHEN NOT (NEW."value" IS NULL OR (length(NEW."value")>=1)) THEN RAISE(ABORT,'mofu:minLength:preferences.value')
    WHEN NOT (NEW."value" IS NULL OR (length(NEW."value")<=50)) THEN RAISE(ABORT,'mofu:maxLength:preferences.value')
  END;
END;
