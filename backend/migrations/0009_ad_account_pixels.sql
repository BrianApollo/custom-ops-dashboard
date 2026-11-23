CREATE TABLE `ad_account_pixels` (
	`ad_account_id` text NOT NULL,
	`pixel_id` text NOT NULL,
	`position_in_ad_account` integer NOT NULL,
	`position_in_pixel` integer NOT NULL,
	PRIMARY KEY(`ad_account_id`, `pixel_id`),
	FOREIGN KEY (`ad_account_id`) REFERENCES `ad_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`pixel_id`) REFERENCES `pixels`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_ad_account_pixels_pixel_id` ON `ad_account_pixels` (`pixel_id`);