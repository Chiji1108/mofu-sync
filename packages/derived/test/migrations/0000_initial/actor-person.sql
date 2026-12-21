CREATE TABLE "my_talks" (
  "workspace" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "last" TEXT NOT NULL,
  "unread" INTEGER NOT NULL,
  PRIMARY KEY ("workspace", "channel")
);
-- mofu:next
CREATE TABLE "items" (
  "id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "item_counts" (
  "kind" TEXT NOT NULL,
  "count" INTEGER NOT NULL,
  PRIMARY KEY ("kind")
);
