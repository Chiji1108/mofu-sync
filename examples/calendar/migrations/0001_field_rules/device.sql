CREATE TABLE "_mofu_validate" (failed INTEGER, CONSTRAINT "mofu:type:patterns.label" CHECK (failed<>0), CONSTRAINT "mofu:unicode:patterns.label" CHECK (failed<>1), CONSTRAINT "mofu:minLength:patterns.label" CHECK (failed<>2), CONSTRAINT "mofu:maxLength:patterns.label" CHECK (failed<>3));
-- mofu:next
INSERT INTO "_mofu_validate" SELECT failed FROM (SELECT CASE WHEN NOT ("label" IS NULL OR (typeof("label")='text')) THEN 0 WHEN NOT ("label" IS NULL OR (instr("label",char(0))=0)) THEN 1 WHEN NOT ("label" IS NULL OR (length("label")>=1)) THEN 2 WHEN NOT ("label" IS NULL OR (length("label")<=80)) THEN 3 END AS failed FROM "patterns") WHERE failed IS NOT NULL LIMIT 1;
-- mofu:next
DROP TABLE "_mofu_validate";
-- mofu:next
CREATE TRIGGER "_mofu_check_insert_e69216fe124f6b586bea" BEFORE INSERT ON "patterns"
BEGIN
  SELECT CASE
    WHEN NOT (NEW."label" IS NULL OR (typeof(NEW."label")='text')) THEN RAISE(ABORT,'mofu:type:patterns.label')
    WHEN NOT (NEW."label" IS NULL OR (instr(NEW."label",char(0))=0)) THEN RAISE(ABORT,'mofu:unicode:patterns.label')
    WHEN NOT (NEW."label" IS NULL OR (length(NEW."label")>=1)) THEN RAISE(ABORT,'mofu:minLength:patterns.label')
    WHEN NOT (NEW."label" IS NULL OR (length(NEW."label")<=80)) THEN RAISE(ABORT,'mofu:maxLength:patterns.label')
  END;
END;
-- mofu:next
CREATE TRIGGER "_mofu_check_update_e69216fe124f6b586bea" BEFORE UPDATE OF "label" ON "patterns"
BEGIN
  SELECT CASE
    WHEN NOT (NEW."label" IS NULL OR (typeof(NEW."label")='text')) THEN RAISE(ABORT,'mofu:type:patterns.label')
    WHEN NOT (NEW."label" IS NULL OR (instr(NEW."label",char(0))=0)) THEN RAISE(ABORT,'mofu:unicode:patterns.label')
    WHEN NOT (NEW."label" IS NULL OR (length(NEW."label")>=1)) THEN RAISE(ABORT,'mofu:minLength:patterns.label')
    WHEN NOT (NEW."label" IS NULL OR (length(NEW."label")<=80)) THEN RAISE(ABORT,'mofu:maxLength:patterns.label')
  END;
END;
-- mofu:next
CREATE TABLE "_mofu_validate" (failed INTEGER, CONSTRAINT "mofu:type:repeats.intervalDays" CHECK (failed<>0), CONSTRAINT "mofu:exclusiveMinimum:repeats.intervalDays" CHECK (failed<>1));
-- mofu:next
INSERT INTO "_mofu_validate" SELECT failed FROM (SELECT CASE WHEN NOT ("intervalDays" IS NULL OR (typeof("intervalDays")='integer' AND "intervalDays" BETWEEN -9007199254740991 AND 9007199254740991)) THEN 0 WHEN NOT ("intervalDays" IS NULL OR ("intervalDays">0)) THEN 1 END AS failed FROM "repeats") WHERE failed IS NOT NULL LIMIT 1;
-- mofu:next
DROP TABLE "_mofu_validate";
-- mofu:next
CREATE TRIGGER "_mofu_check_insert_ddde0c523b2c76ba7f34" BEFORE INSERT ON "repeats"
BEGIN
  SELECT CASE
    WHEN NOT (NEW."intervalDays" IS NULL OR (typeof(NEW."intervalDays")='integer' AND NEW."intervalDays" BETWEEN -9007199254740991 AND 9007199254740991)) THEN RAISE(ABORT,'mofu:type:repeats.intervalDays')
    WHEN NOT (NEW."intervalDays" IS NULL OR (NEW."intervalDays">0)) THEN RAISE(ABORT,'mofu:exclusiveMinimum:repeats.intervalDays')
  END;
END;
-- mofu:next
CREATE TRIGGER "_mofu_check_update_ddde0c523b2c76ba7f34" BEFORE UPDATE OF "intervalDays" ON "repeats"
BEGIN
  SELECT CASE
    WHEN NOT (NEW."intervalDays" IS NULL OR (typeof(NEW."intervalDays")='integer' AND NEW."intervalDays" BETWEEN -9007199254740991 AND 9007199254740991)) THEN RAISE(ABORT,'mofu:type:repeats.intervalDays')
    WHEN NOT (NEW."intervalDays" IS NULL OR (NEW."intervalDays">0)) THEN RAISE(ABORT,'mofu:exclusiveMinimum:repeats.intervalDays')
  END;
END;
