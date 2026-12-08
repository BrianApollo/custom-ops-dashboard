CREATE TABLE `email_suppliers` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`key_hash` text NOT NULL,
	`key_enc` text NOT NULL,
	`active` integer DEFAULT 1 NOT NULL,
	`created_by` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_email_suppliers_key_hash` ON `email_suppliers` (`key_hash`);
--> statement-breakpoint
ALTER TABLE `mailboxes` ADD `supplier_id` text;
--> statement-breakpoint
ALTER TABLE `profiles` ADD `phone_number` text;
--> statement-breakpoint
ALTER TABLE `profiles` ADD `supplier` text;
