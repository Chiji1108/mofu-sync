CREATE TABLE "patterns" (
  "id" TEXT NOT NULL CHECK ("id" IS NULL OR (typeof("id")='text' AND instr("id",char(0))=0 AND length("id")>0)),
  "label" TEXT NOT NULL,
  "start" TEXT NOT NULL CHECK ("start" IS NULL OR (typeof("start")='text' AND instr("start",char(0))=0 AND "start" GLOB '[0-2][0-9]:[0-5][0-9]:[0-5][0-9]' AND "start"<'24')),
  "kind" TEXT NOT NULL DEFAULT 'work' CHECK ("kind" IS NULL OR (typeof("kind")='text' AND instr("kind",char(0))=0 AND "kind" IN ('work', 'leave'))),
  "account" TEXT,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "days" (
  "id" TEXT NOT NULL CHECK ("id" IS NULL OR (typeof("id")='text' AND instr("id",char(0))=0 AND length("id")>0)),
  "date" TEXT NOT NULL CHECK ("date" IS NULL OR (typeof("date")='text' AND instr("date",char(0))=0 AND length("date")=10 AND substr("date",1,4)>='0001' AND date("date",'+0 days') IS "date")),
  "pattern" TEXT CHECK ("pattern" IS NULL OR (typeof("pattern")='text' AND instr("pattern",char(0))=0 AND length("pattern")>0)),
  "updatedAt" INTEGER NOT NULL CHECK ("updatedAt" IS NULL OR (typeof("updatedAt")='integer' AND "updatedAt" BETWEEN -62135596800000 AND 253402300799999)),
  "reminder" TEXT CHECK ("reminder" IS NULL OR (typeof("reminder")='text' AND instr("reminder",char(0))=0 AND "reminder" GLOB '[0-2][0-9]:[0-5][0-9]:[0-5][0-9]' AND "reminder"<'24')),
  "account" TEXT,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "patternOrder" (
  "pattern" TEXT NOT NULL CHECK ("pattern" IS NULL OR (typeof("pattern")='text' AND instr("pattern",char(0))=0 AND length("pattern")>0)),
  "position" INTEGER NOT NULL,
  "account" TEXT,
  PRIMARY KEY ("pattern")
);
-- mofu:next
CREATE TABLE "repeats" (
  "id" TEXT NOT NULL CHECK ("id" IS NULL OR (typeof("id")='text' AND instr("id",char(0))=0 AND length("id")>0)),
  "pattern" TEXT NOT NULL CHECK ("pattern" IS NULL OR (typeof("pattern")='text' AND instr("pattern",char(0))=0 AND length("pattern")>0)),
  "first" TEXT NOT NULL CHECK ("first" IS NULL OR (typeof("first")='text' AND instr("first",char(0))=0 AND length("first")=10 AND substr("first",1,4)>='0001' AND date("first",'+0 days') IS "first")),
  "intervalDays" INTEGER NOT NULL,
  "account" TEXT,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "coworkers" (
  "id" TEXT NOT NULL CHECK ("id" IS NULL OR (typeof("id")='text' AND instr("id",char(0))=0 AND length("id")>0)),
  "name" TEXT NOT NULL,
  "account" TEXT,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE INDEX "days_by_date" ON "days" ("account", "date");
