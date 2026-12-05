ALTER TABLE `mailboxes` ADD `can_rules` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE TABLE `email_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`from_contains` text DEFAULT '' NOT NULL,
	`subject_contains` text DEFAULT '' NOT NULL,
	`body_contains` text DEFAULT '' NOT NULL,
	`action` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_by` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `email_rule_mailboxes` (
	`rule_id` text NOT NULL,
	`mailbox_id` text NOT NULL,
	`provider_rule_id` text,
	`error` text,
	`synced_at` text NOT NULL,
	PRIMARY KEY(`rule_id`, `mailbox_id`)
);
