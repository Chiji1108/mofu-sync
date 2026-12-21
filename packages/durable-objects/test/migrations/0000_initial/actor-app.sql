CREATE TABLE "members" (
  "user_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  PRIMARY KEY ("user_id")
);
-- mofu:next
CREATE TABLE "tasks" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "due_at" INTEGER,
  "labels" TEXT NOT NULL DEFAULT '[]',
  "done" INTEGER NOT NULL DEFAULT 0,
  "votes" INTEGER NOT NULL DEFAULT 0,
  "notes" BLOB,
  "size" TEXT NOT NULL DEFAULT 'small',
  "tags" TEXT NOT NULL DEFAULT '[]',
  "fields" TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "log" (
  "id" TEXT NOT NULL,
  "line" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
