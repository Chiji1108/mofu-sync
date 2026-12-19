-- Drizzle Kit wrote this, and two things were changed by hand in what is copied. `person` is null: no table had it before, and
-- in SQLite "person" would then be a word and not a column. And a number, which another device gave to another row, has
-- something before it that is this device's alone.
CREATE TABLE `before_sync` AS SELECT lower(hex(randomblob(16))) AS `device`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_todos` (
	`person` text,
	`id` text PRIMARY KEY NOT NULL,
	`listId` text NOT NULL,
	`title` text NOT NULL,
	`done` integer DEFAULT false NOT NULL,
	`createdAt` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_todos`("person", "id", "listId", "title", "done", "createdAt") SELECT null, `device` || '-' || "id", `device` || '-' || "listId", "title", "done", "createdAt" FROM `todos`, `before_sync`;--> statement-breakpoint
DROP TABLE `todos`;--> statement-breakpoint
ALTER TABLE `__new_todos` RENAME TO `todos`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE TABLE `__new_lists` (
	`person` text,
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_lists`("person", "id", "name") SELECT null, `device` || '-' || "id", "name" FROM `lists`, `before_sync`;--> statement-breakpoint
DROP TABLE `lists`;--> statement-breakpoint
ALTER TABLE `__new_lists` RENAME TO `lists`;--> statement-breakpoint
DROP TABLE `before_sync`;
