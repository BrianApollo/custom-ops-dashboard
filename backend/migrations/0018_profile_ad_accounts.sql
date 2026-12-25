CREATE TABLE `profile_ad_accounts` (
	`profile_id` text NOT NULL,
	`ad_account_id` text NOT NULL,
	`position_in_profile` integer NOT NULL,
	`position_in_ad_account` integer NOT NULL,
	PRIMARY KEY(`profile_id`, `ad_account_id`),
	FOREIGN KEY (`profile_id`) REFERENCES `profiles`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`ad_account_id`) REFERENCES `ad_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_profile_ad_accounts_ad_account_id` ON `profile_ad_accounts` (`ad_account_id`);
