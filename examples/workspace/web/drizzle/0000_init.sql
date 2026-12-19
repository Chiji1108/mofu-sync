CREATE TABLE `blocks` (
	`workspace` text NOT NULL,
	`blocker` text NOT NULL,
	`blocked` text NOT NULL,
	PRIMARY KEY(`workspace`, `blocker`, `blocked`)
);
--> statement-breakpoint
CREATE TABLE `channels` (
	`workspace` text NOT NULL,
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `files` (
	`workspace` text NOT NULL,
	`id` text PRIMARY KEY NOT NULL,
	`messageId` text NOT NULL,
	`kind` text NOT NULL,
	`file` text NOT NULL,
	`poster` text
);
--> statement-breakpoint
CREATE TABLE `members` (
	`workspace` text NOT NULL,
	`userId` text NOT NULL,
	`role` text NOT NULL,
	PRIMARY KEY(`workspace`, `userId`)
);
--> statement-breakpoint
CREATE TABLE `messages` (
	`workspace` text NOT NULL,
	`id` text PRIMARY KEY NOT NULL,
	`channelId` text NOT NULL,
	`author` text NOT NULL,
	`body` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `my_tasks` (
	`person` text NOT NULL,
	`workspace` text NOT NULL,
	`taskId` text NOT NULL,
	`title` text NOT NULL,
	`done` integer NOT NULL,
	PRIMARY KEY(`workspace`, `taskId`)
);
--> statement-breakpoint
CREATE TABLE `reactions` (
	`workspace` text NOT NULL,
	`messageId` text NOT NULL,
	`userId` text NOT NULL,
	`emoji` text NOT NULL,
	PRIMARY KEY(`messageId`, `userId`, `emoji`)
);
--> statement-breakpoint
CREATE TABLE `reads` (
	`workspace` text NOT NULL,
	`channelId` text NOT NULL,
	`userId` text NOT NULL,
	`readTo` integer NOT NULL,
	PRIMARY KEY(`channelId`, `userId`)
);
--> statement-breakpoint
CREATE TABLE `tasks` (
	`workspace` text NOT NULL,
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`assignee` text,
	`notes` blob,
	`done` integer DEFAULT false NOT NULL,
	`votes` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `unreads` (
	`workspace` text NOT NULL,
	`channelId` text NOT NULL,
	`userId` text NOT NULL,
	`unread` integer NOT NULL,
	PRIMARY KEY(`channelId`, `userId`)
);
--> statement-breakpoint
CREATE TABLE `unsaved` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace` text NOT NULL,
	`channelId` text,
	`body` text NOT NULL,
	`reason` text NOT NULL
);
