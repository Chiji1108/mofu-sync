CREATE TABLE "pages" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL DEFAULT '{}',
  "checklist" TEXT NOT NULL DEFAULT '{}',
  "location" TEXT,
  "space" TEXT,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE TABLE "stock" (
  "id" TEXT NOT NULL,
  "quantity" TEXT NOT NULL,
  "space" TEXT,
  PRIMARY KEY ("id")
);
-- mofu:next
CREATE INDEX "_mofu_tuple_5_pages_location" ON "pages" (json_extract("location", '$[1]'), json_extract("location", '$[0]'));
