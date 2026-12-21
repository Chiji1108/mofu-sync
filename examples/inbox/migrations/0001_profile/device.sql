CREATE TABLE "profiles" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "image" TEXT,
  "suspended" INTEGER NOT NULL,
  "user" TEXT,
  PRIMARY KEY ("id")
);
