CREATE TABLE "assignments" (
  "day" TEXT NOT NULL CHECK ("day" IS NULL OR (typeof("day")='text' AND instr("day",char(0))=0 AND length("day")>0)),
  "coworker" TEXT NOT NULL CHECK ("coworker" IS NULL OR (typeof("coworker")='text' AND instr("coworker",char(0))=0 AND length("coworker")>0)),
  "role" TEXT NOT NULL,
  PRIMARY KEY ("day", "coworker")
);
