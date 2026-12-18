CREATE TABLE `blocks` (
	`blocker` text NOT NULL,
	`blocked` text NOT NULL,
	PRIMARY KEY(`blocker`, `blocked`)
);
--> statement-breakpoint
CREATE TABLE `channels` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `files` (
	`id` text PRIMARY KEY NOT NULL,
	`messageId` text NOT NULL,
	`kind` text NOT NULL,
	`file` text NOT NULL,
	`poster` text
);
--> statement-breakpoint
CREATE TABLE `members` (
	`userId` text PRIMARY KEY NOT NULL,
	`role` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`channelId` text NOT NULL,
	`author` text NOT NULL,
	`body` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `reactions` (
	`messageId` text NOT NULL,
	`userId` text NOT NULL,
	`emoji` text NOT NULL,
	PRIMARY KEY(`messageId`, `userId`, `emoji`)
);
--> statement-breakpoint
CREATE TABLE `reads` (
	`channelId` text NOT NULL,
	`userId` text NOT NULL,
	`readTo` integer NOT NULL,
	PRIMARY KEY(`channelId`, `userId`)
);
--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`assignee` text,
	`notes` blob,
	`done` integer DEFAULT false NOT NULL,
	`votes` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `unreads` (
	`channelId` text NOT NULL,
	`userId` text NOT NULL,
	`unread` integer NOT NULL,
	PRIMARY KEY(`channelId`, `userId`)
);
