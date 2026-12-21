CREATE TABLE "members" (
  "member" TEXT NOT NULL,
  PRIMARY KEY ("member")
);
-- mofu:next
CREATE TABLE "messages" (
  "id" TEXT NOT NULL,
  "author" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "sentAt" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "reads" (
  "member" TEXT NOT NULL,
  "through" INTEGER NOT NULL,
  PRIMARY KEY ("member")
);
-- mofu:next
CREATE TABLE "summaries" (
  "member" TEXT NOT NULL,
  "messageId" TEXT NOT NULL,
  "author" TEXT NOT NULL,
  "preview" TEXT NOT NULL,
  "sentAt" INTEGER NOT NULL,
  "unread" INTEGER NOT NULL,
  PRIMARY KEY ("member")
);
