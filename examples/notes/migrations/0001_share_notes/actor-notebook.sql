CREATE TABLE "notes" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "starred" INTEGER NOT NULL DEFAULT 0,
  "views" INTEGER NOT NULL DEFAULT 0,
  "tags" TEXT NOT NULL DEFAULT '[]',
  "attributes" TEXT NOT NULL DEFAULT '{}',
  "preview" BLOB,
  "rating" REAL,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "comments" (
  "id" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "reactions" (
  "comment" TEXT NOT NULL,
  "author" TEXT NOT NULL,
  "emoji" TEXT NOT NULL,
  PRIMARY KEY ("comment", "author")
);
-- mofu:next
CREATE INDEX "notes_by_title" ON "notes" ("title");
