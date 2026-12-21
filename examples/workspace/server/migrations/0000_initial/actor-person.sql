CREATE TABLE "my_tasks" (
  "workspace" TEXT NOT NULL,
  "taskId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "done" INTEGER NOT NULL,
  PRIMARY KEY ("workspace", "taskId")
);
