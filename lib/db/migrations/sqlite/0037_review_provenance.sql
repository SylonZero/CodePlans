CREATE TABLE `review_decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`review_id` text NOT NULL,
	`participant_id` text,
	`user_id` text,
	`decision` text NOT NULL,
	`note` text,
	`version` integer,
	`via` text DEFAULT 'user' NOT NULL,
	`via_key_id` text,
	`via_key_name` text,
	`via_key_prefix` text,
	`ratified` integer DEFAULT false NOT NULL,
	`ratification_note` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`review_id`) REFERENCES `reviews`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`participant_id`) REFERENCES `review_participants`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`via_key_id`) REFERENCES `api_keys`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `review_decisions_review_idx` ON `review_decisions` (`review_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `org_settings` ADD `agent_decisions_default` text DEFAULT 'allowed' NOT NULL;--> statement-breakpoint
ALTER TABLE `product_settings` ADD `agent_decisions` text;--> statement-breakpoint
ALTER TABLE `review_participants` ADD `decided_via` text;--> statement-breakpoint
ALTER TABLE `review_participants` ADD `decided_via_key_id` text REFERENCES api_keys(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `review_participants` ADD `decided_via_key_name` text;--> statement-breakpoint
ALTER TABLE `review_participants` ADD `decided_via_key_prefix` text;--> statement-breakpoint
ALTER TABLE `review_participants` ADD `added_via` text;--> statement-breakpoint
ALTER TABLE `review_participants` ADD `ratified` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `review_participants` ADD `ratification_note` text;--> statement-breakpoint
ALTER TABLE `reviews` ADD `requested_via_key_id` text REFERENCES api_keys(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `reviews` ADD `requested_via_key_name` text;--> statement-breakpoint
ALTER TABLE `reviews` ADD `requested_via_key_prefix` text;--> statement-breakpoint
ALTER TABLE `reviews` ADD `closed_via` text;--> statement-breakpoint
ALTER TABLE `reviews` ADD `retroactive` integer DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE `review_participants` SET `decided_via` = 'user' WHERE `decision` <> 'pending';--> statement-breakpoint
INSERT INTO `review_decisions` (`id`, `review_id`, `participant_id`, `user_id`, `decision`, `version`, `via`, `ratified`, `created_at`)
SELECT `id`, `review_id`, `id`, `user_id`, `decision`, `decided_at_version`, 'user', false, COALESCE(`decided_at`, 0) FROM `review_participants` WHERE `decision` <> 'pending';
