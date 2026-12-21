CREATE TABLE "inbox" (
  "groupId" TEXT NOT NULL,
  "messageId" TEXT NOT NULL,
  "author" TEXT NOT NULL,
  "preview" TEXT NOT NULL,
  "sentAt" INTEGER NOT NULL,
  "unread" INTEGER NOT NULL,
  PRIMARY KEY ("groupId")
);
-- mofu:next
CREATE INDEX "inbox_by_date" ON "inbox" ("sentAt", "groupId");
