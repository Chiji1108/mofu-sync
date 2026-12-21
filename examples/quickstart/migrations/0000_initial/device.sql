CREATE TABLE "todos" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "done" INTEGER NOT NULL DEFAULT 0,
  "createdAt" INTEGER NOT NULL,
  "list" TEXT,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE INDEX "todos_by_time" ON "todos" ("createdAt");
