CREATE TABLE "users" (
  "userId" TEXT NOT NULL,
  PRIMARY KEY ("userId")
);
-- mofu:next
CREATE TABLE "jobs" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "done" INTEGER NOT NULL DEFAULT 0,
  "assignee" TEXT,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "messages" (
  "id" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "author" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "talks" (
  "channel" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "last" TEXT NOT NULL,
  "unread" INTEGER NOT NULL,
  PRIMARY KEY ("channel", "userId")
);
