CREATE TABLE "members" (
  "userId" TEXT NOT NULL,
  PRIMARY KEY ("userId")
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
CREATE TABLE "reactions" (
  "messageId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "emoji" TEXT NOT NULL,
  PRIMARY KEY ("messageId", "userId", "emoji")
);
-- mofu:next
CREATE TABLE "reads" (
  "channel" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "readTo" INTEGER NOT NULL,
  PRIMARY KEY ("channel", "userId")
);
-- mofu:next
CREATE TABLE "tasks" (
  "id" TEXT NOT NULL,
  "list" TEXT NOT NULL,
  "done" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "scores" (
  "userId" TEXT NOT NULL,
  "game" TEXT NOT NULL,
  "points" INTEGER NOT NULL,
  PRIMARY KEY ("userId")
);
-- mofu:next
CREATE TABLE "laps" (
  "id" TEXT NOT NULL,
  "track" TEXT NOT NULL,
  "ms" INTEGER NOT NULL,
  "at" INTEGER,
  "tags" TEXT,
  "day" INTEGER,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "reaction_counts" (
  "messageId" TEXT NOT NULL,
  "emoji" TEXT NOT NULL,
  "count" INTEGER NOT NULL,
  PRIMARY KEY ("messageId", "emoji")
);
-- mofu:next
CREATE TABLE "progress" (
  "list" TEXT NOT NULL,
  "done" INTEGER NOT NULL,
  "total" INTEGER NOT NULL,
  PRIMARY KEY ("list")
);
-- mofu:next
CREATE TABLE "sizes" (
  "channel" TEXT NOT NULL,
  "messages" INTEGER NOT NULL,
  PRIMARY KEY ("channel")
);
-- mofu:next
CREATE TABLE "talks" (
  "channel" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "last" TEXT NOT NULL,
  "unread" INTEGER NOT NULL,
  PRIMARY KEY ("channel", "userId")
);
-- mofu:next
CREATE TABLE "latest" (
  "channel" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "author" TEXT NOT NULL,
  "at" INTEGER NOT NULL,
  PRIMARY KEY ("channel")
);
-- mofu:next
CREATE TABLE "top" (
  "game" TEXT NOT NULL,
  "leader" TEXT NOT NULL,
  "points" INTEGER NOT NULL,
  "players" INTEGER NOT NULL,
  "strong" INTEGER NOT NULL,
  PRIMARY KEY ("game")
);
-- mofu:next
CREATE TABLE "high" (
  "game" TEXT NOT NULL,
  "n" INTEGER NOT NULL,
  "rows" INTEGER NOT NULL,
  PRIMARY KEY ("game")
);
-- mofu:next
CREATE TABLE "fastest" (
  "track" TEXT NOT NULL,
  "place" TEXT NOT NULL,
  "n" INTEGER NOT NULL,
  PRIMARY KEY ("track")
);
-- mofu:next
CREATE TABLE "records" (
  "track" TEXT NOT NULL,
  "holder" TEXT NOT NULL,
  "at" INTEGER NOT NULL,
  "seen" INTEGER,
  "tags" TEXT,
  "day" INTEGER,
  PRIMARY KEY ("track")
);
-- mofu:next
CREATE TABLE "recent" (
  "channel" TEXT NOT NULL,
  "id" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "author" TEXT NOT NULL,
  "at" INTEGER NOT NULL,
  PRIMARY KEY ("channel", "id")
);
-- mofu:next
CREATE TABLE "podium" (
  "track" TEXT NOT NULL,
  "lap" TEXT NOT NULL,
  "ms" INTEGER NOT NULL,
  PRIMARY KEY ("track", "lap")
);
-- mofu:next
CREATE TABLE "notes" (
  "id" TEXT NOT NULL,
  "messageId" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "last_notes" (
  "messageId" TEXT NOT NULL,
  "id" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  PRIMARY KEY ("messageId", "id")
);
-- mofu:next
CREATE TABLE "last_reactions" (
  "messageId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "emoji" TEXT NOT NULL,
  PRIMARY KEY ("messageId", "userId", "emoji")
);
-- mofu:next
CREATE TABLE "papers" (
  "id" TEXT NOT NULL,
  "messageId" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "digests" (
  "messageId" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  PRIMARY KEY ("messageId")
);
-- mofu:next
CREATE TABLE "shouts" (
  "channel" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  PRIMARY KEY ("channel")
);
-- mofu:next
CREATE TABLE "digest_marks" (
  "messageId" TEXT NOT NULL,
  "digests" INTEGER NOT NULL,
  PRIMARY KEY ("messageId")
);
-- mofu:next
CREATE INDEX "tasks_list" ON "tasks" ("list");
