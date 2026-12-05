CREATE TABLE `mailboxes` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`email` text NOT NULL,
	`name` text,
	`refresh_enc` text NOT NULL,
	`access_enc` text,
	`access_expires` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'ok' NOT NULL,
	`last_error` text,
	`created_at` text NOT NULL,
	`refreshed_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_mailboxes_provider_email` ON `mailboxes` (`provider`,`email`);
