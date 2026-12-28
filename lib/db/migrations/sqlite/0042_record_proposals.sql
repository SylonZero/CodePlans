ALTER TABLE `asset_capabilities` ADD `verified_commit` text;
--> statement-breakpoint
ALTER TABLE `asset_capabilities` ADD `revision` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
CREATE TABLE `record_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`asset_id` text NOT NULL,
	`kind` text NOT NULL,
	`capability_id` text,
	`capability_revision` integer,
	`title` text,
	`description` text,
	`area` text,
	`summary` text,
	`code_plan_id` text,
	`spec_id` text,
	`spec_version` integer,
	`evidence` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`decided_by_id` text,
	`decided_by_kind` text,
	`decided_at` integer,
	`reason` text,
	`channel` text,
	`created_by_id` text,
	`created_by_kind` text,
	`updated_by_id` text,
	`updated_by_kind` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`capability_id`) REFERENCES `asset_capabilities`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`code_plan_id`) REFERENCES `code_plans`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`spec_id`) REFERENCES `specs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`decided_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `record_proposal_items` (
	`proposal_id` text NOT NULL,
	`work_item_id` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`proposal_id`, `work_item_id`),
	FOREIGN KEY (`proposal_id`) REFERENCES `record_proposals`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`work_item_id`) REFERENCES `work_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `record_proposals_asset_status_idx` ON `record_proposals` (`asset_id`,`status`);
--> statement-breakpoint
CREATE INDEX `record_proposals_capability_idx` ON `record_proposals` (`capability_id`);
--> statement-breakpoint
CREATE INDEX `record_proposal_items_item_idx` ON `record_proposal_items` (`work_item_id`);
