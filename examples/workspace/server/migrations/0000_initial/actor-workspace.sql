CREATE TABLE "members" (
  "userId" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  PRIMARY KEY ("userId")
);
-- mofu:next
CREATE TABLE "channels" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "tasks" (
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
  "id" TEXT NOT NULL,
  "channelId" TEXT NOT NULL,
  "author" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "reactions" (
  "messageId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "emoji" TEXT NOT NULL,
  PRIMARY KEY ("messageId", "userId", "emoji")
);
-- mofu:next
CREATE TABLE "files" (
  "id" TEXT NOT NULL,
  "messageId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "file" TEXT NOT NULL,
  "poster" TEXT,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "blocks" (
  "blocker" TEXT NOT NULL,
  "blocked" TEXT NOT NULL,
  PRIMARY KEY ("blocker", "blocked")
);
-- mofu:next
CREATE TABLE "reads" (
  "channelId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "readTo" INTEGER NOT NULL,
  PRIMARY KEY ("channelId", "userId")
);
-- mofu:next
CREATE TABLE "unreads" (
  "channelId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "unread" INTEGER NOT NULL,
  PRIMARY KEY ("channelId", "userId")
);
-- mofu:next
CREATE INDEX "assigned_tasks" ON "tasks" ("assignee");
-- mofu:next
CREATE INDEX "messages_by_channel" ON "messages" ("channelId");
-- mofu:next
CREATE INDEX "files_by_message" ON "files" ("messageId");
