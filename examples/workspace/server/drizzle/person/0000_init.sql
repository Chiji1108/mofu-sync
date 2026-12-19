CREATE TABLE `my_tasks` (
	`workspace` text NOT NULL,
	`taskId` text NOT NULL,
	`title` text NOT NULL,
	`done` integer NOT NULL,
	PRIMARY KEY(`workspace`, `taskId`)
);
