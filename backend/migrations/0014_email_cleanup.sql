CREATE TABLE `email_cleanup_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`mailbox_id` text NOT NULL,
	`from_contains` text DEFAULT '' NOT NULL,
	`subject_contains` text DEFAULT '' NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`older_than_hours` integer NOT NULL,
	`active` integer DEFAULT 1 NOT NULL,
	`last_run_at` text,
	`last_moved` integer DEFAULT 0 NOT NULL,
	`total_moved` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`created_by` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_email_cleanup_rules_mailbox` ON `email_cleanup_rules` (`mailbox_id`);
