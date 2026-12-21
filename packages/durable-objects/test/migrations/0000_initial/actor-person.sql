CREATE TABLE "my_tasks" (
  "workspace" TEXT NOT NULL,
  "task_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "done" INTEGER NOT NULL,
  PRIMARY KEY ("workspace", "task_id")
);
-- mofu:next
CREATE TABLE "my_talks" (
  "workspace" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "last" TEXT NOT NULL,
  "unread" INTEGER NOT NULL,
  PRIMARY KEY ("workspace", "channel")
);
