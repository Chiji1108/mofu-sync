ALTER TABLE "notes" ADD COLUMN "starred" INTEGER NOT NULL DEFAULT 0;
-- mofu:next
ALTER TABLE "notes" ADD COLUMN "views" INTEGER NOT NULL DEFAULT 0;
-- mofu:next
ALTER TABLE "notes" ADD COLUMN "tags" TEXT NOT NULL DEFAULT '[]';
-- mofu:next
ALTER TABLE "notes" ADD COLUMN "attributes" TEXT NOT NULL DEFAULT '{}';
-- mofu:next
ALTER TABLE "notes" ADD COLUMN "preview" BLOB;
-- mofu:next
ALTER TABLE "notes" ADD COLUMN "rating" REAL;
-- mofu:next
ALTER TABLE "notes" ADD COLUMN "draft" TEXT;
-- mofu:next
ALTER TABLE "notes" ADD COLUMN "notebook" TEXT;
-- mofu:next
CREATE TABLE "comments" (
  "id" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "notebook" TEXT,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "reactions" (
  "comment" TEXT NOT NULL,
  "author" TEXT NOT NULL,
  "emoji" TEXT NOT NULL,
  "notebook" TEXT,
  PRIMARY KEY ("comment", "author")
);
-- mofu:next
CREATE TABLE "preferences" (
  "id" INTEGER NOT NULL,
  "value" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
