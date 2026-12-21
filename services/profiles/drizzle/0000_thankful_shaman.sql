CREATE TABLE `devices` (
	`profile` text NOT NULL,
	`id` text NOT NULL,
	`session` text NOT NULL,
	`label` text NOT NULL,
	`seen` integer NOT NULL,
	`slicer` integer NOT NULL,
	`printer` integer NOT NULL,
	`native` integer NOT NULL,
	PRIMARY KEY(`profile`, `id`)
);
--> statement-breakpoint
CREATE TABLE `profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`host` text,
	`connector` text
);
--> statement-breakpoint
CREATE TABLE `signals` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`profile` text NOT NULL,
	`recipient` text NOT NULL,
	`session` text NOT NULL,
	`sender` text NOT NULL,
	`sent` integer NOT NULL,
	`payload` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `inbox` ON `signals` (`profile`,`recipient`,`session`,`id`);--> statement-breakpoint
CREATE INDEX `expiry` ON `signals` (`sent`);