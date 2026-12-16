CREATE TABLE `review_deferrals` (
	`id` text PRIMARY KEY NOT NULL,
	`review_id` text NOT NULL,
	`user_id` text NOT NULL,
	`until` integer,
	`until_changed` integer DEFAULT false NOT NULL,
	`subject_stamp` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`review_id`) REFERENCES `reviews`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `review_deferrals_user_review_idx` ON `review_deferrals` (`user_id`,`review_id`);--> statement-breakpoint
ALTER TABLE `comments` ADD `channel` text;--> statement-breakpoint
ALTER TABLE `review_participants` ADD `decided_via_channel` text;--> statement-breakpoint
ALTER TABLE `review_decisions` ADD `via_channel` text;
