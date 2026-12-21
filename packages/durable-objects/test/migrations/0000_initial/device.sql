CREATE TABLE "members" (
  "user_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "app" TEXT,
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
  "app" TEXT,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "log" (
  "id" TEXT NOT NULL,
  "line" TEXT NOT NULL,
  "app" TEXT,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "files" (
  "id" TEXT NOT NULL,
  "file" TEXT NOT NULL,
  "room" TEXT,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "users" (
  "userId" TEXT NOT NULL,
  "workspace" TEXT,
  PRIMARY KEY ("userId")
);
-- mofu:next
CREATE TABLE "jobs" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "done" INTEGER NOT NULL DEFAULT 0,
  "assignee" TEXT,
  "workspace" TEXT,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "messages" (
  "id" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "author" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "workspace" TEXT,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "talks" (
  "channel" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "last" TEXT NOT NULL,
  "unread" INTEGER NOT NULL,
  "workspace" TEXT,
  PRIMARY KEY ("channel", "userId")
);
-- mofu:next
CREATE TABLE "my_tasks" (
  "workspace" TEXT NOT NULL,
  "task_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "done" INTEGER NOT NULL,
  "person" TEXT,
  PRIMARY KEY ("workspace", "task_id")
);
-- mofu:next
CREATE TABLE "my_talks" (
  "workspace" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "last" TEXT NOT NULL,
  "unread" INTEGER NOT NULL,
  "person" TEXT,
  PRIMARY KEY ("workspace", "channel")
);
