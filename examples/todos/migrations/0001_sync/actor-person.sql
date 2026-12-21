CREATE TABLE "lists" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "todos" (
  "id" TEXT NOT NULL,
  "listId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "done" INTEGER NOT NULL DEFAULT 0,
  "createdAt" INTEGER NOT NULL,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE INDEX "todos_by_list" ON "todos" ("listId");
