CREATE TABLE `cards` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text,
	`card_number` text,
	`expiry` text,
	`cvv` text,
	`postcode` text,
	`last4` text,
	`daily_limit` real,
	`status` text,
	`bank` text,
	`bank_card_id` text,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `ad_accounts` ADD `our_card_id` text REFERENCES `cards`(`id`) ON DELETE set null;
--> statement-breakpoint
CREATE INDEX `idx_ad_accounts_our_card_id` ON `ad_accounts` (`our_card_id`);
