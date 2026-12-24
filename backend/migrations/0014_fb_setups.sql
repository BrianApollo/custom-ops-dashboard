CREATE TABLE `fb_setups` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text,
	`slots` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `profiles` ADD `bm_roles` text;
