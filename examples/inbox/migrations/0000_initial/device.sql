CREATE TABLE "members" (
  "group" TEXT NOT NULL,
  "member" TEXT NOT NULL,
  PRIMARY KEY ("group", "member")
);
-- mofu:next
CREATE TABLE "messages" (
  "group" TEXT NOT NULL,
  "id" TEXT NOT NULL,
  "author" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "sentAt" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("group", "id")
);
-- mofu:next
CREATE TABLE "reads" (
  "group" TEXT NOT NULL,
  "member" TEXT NOT NULL,
  "through" INTEGER NOT NULL,
  PRIMARY KEY ("group", "member")
);
-- mofu:next
CREATE TABLE "summaries" (
  "group" TEXT NOT NULL,
  "member" TEXT NOT NULL,
  "messageId" TEXT NOT NULL,
  "author" TEXT NOT NULL,
  "preview" TEXT NOT NULL,
  "sentAt" INTEGER NOT NULL,
  "unread" INTEGER NOT NULL,
  PRIMARY KEY ("group", "member")
);
-- mofu:next
CREATE TABLE "inbox" (
  "user" TEXT NOT NULL,
  "groupId" TEXT NOT NULL,
  "messageId" TEXT NOT NULL,
  "author" TEXT NOT NULL,
  "preview" TEXT NOT NULL,
  "sentAt" INTEGER NOT NULL,
  "unread" INTEGER NOT NULL,
  PRIMARY KEY ("user", "groupId")
);
-- mofu:next
CREATE INDEX "inbox_by_date" ON "inbox" ("sentAt", "groupId");
