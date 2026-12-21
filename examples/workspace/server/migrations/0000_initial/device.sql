CREATE TABLE "members" (
  "workspace" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  PRIMARY KEY ("workspace", "userId")
);
-- mofu:next
CREATE TABLE "channels" (
  "workspace" TEXT NOT NULL,
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "tasks" (
  "workspace" TEXT NOT NULL,
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "assignee" TEXT,
  "notes" TEXT NOT NULL DEFAULT '{}',
  "done" INTEGER NOT NULL DEFAULT 0,
  "votes" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "messages" (
  "workspace" TEXT NOT NULL,
  "id" TEXT NOT NULL,
  "channelId" TEXT NOT NULL,
  "author" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "reactions" (
  "workspace" TEXT NOT NULL,
  "messageId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "emoji" TEXT NOT NULL,
  PRIMARY KEY ("messageId", "userId", "emoji")
);
-- mofu:next
CREATE TABLE "files" (
  "workspace" TEXT NOT NULL,
  "id" TEXT NOT NULL,
  "messageId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "file" TEXT NOT NULL,
  "poster" TEXT,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "blocks" (
  "workspace" TEXT NOT NULL,
  "blocker" TEXT NOT NULL,
  "blocked" TEXT NOT NULL,
  PRIMARY KEY ("workspace", "blocker", "blocked")
);
-- mofu:next
CREATE TABLE "reads" (
  "workspace" TEXT NOT NULL,
  "channelId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "readTo" INTEGER NOT NULL,
  PRIMARY KEY ("channelId", "userId")
);
-- mofu:next
CREATE TABLE "unreads" (
  "workspace" TEXT NOT NULL,
  "channelId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "unread" INTEGER NOT NULL,
  PRIMARY KEY ("channelId", "userId")
);
-- mofu:next
CREATE TABLE "my_tasks" (
  "person" TEXT NOT NULL,
  "workspace" TEXT NOT NULL,
  "taskId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "done" INTEGER NOT NULL,
  PRIMARY KEY ("workspace", "taskId")
);
-- mofu:next
CREATE TABLE "unsaved" (
  "id" TEXT NOT NULL,
  "workspace" TEXT NOT NULL,
  "channelId" TEXT,
  "body" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE INDEX "assigned_tasks" ON "tasks" ("assignee");
-- mofu:next
CREATE INDEX "messages_by_channel" ON "messages" ("channelId");
-- mofu:next
CREATE INDEX "files_by_message" ON "files" ("messageId");
