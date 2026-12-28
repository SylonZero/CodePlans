CREATE TABLE `asset_capability_deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`capability_id` text NOT NULL,
	`work_item_id` text,
	`code_plan_id` text,
	`kind` text NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`spec_id` text,
	`spec_version` integer,
	`origin_summary` text DEFAULT '' NOT NULL,
	`created_by_id` text,
	`created_by_kind` text,
	`updated_by_id` text,
	`updated_by_kind` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`capability_id`) REFERENCES `asset_capabilities`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`work_item_id`) REFERENCES `work_items`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`code_plan_id`) REFERENCES `code_plans`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`spec_id`) REFERENCES `specs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `asset_capability_deliveries_capability_idx` ON `asset_capability_deliveries` (`capability_id`);
--> statement-breakpoint
CREATE INDEX `asset_capability_deliveries_plan_idx` ON `asset_capability_deliveries` (`code_plan_id`);
--> statement-breakpoint
CREATE INDEX `asset_capability_deliveries_spec_idx` ON `asset_capability_deliveries` (`spec_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `asset_capability_deliveries_item_idx` ON `asset_capability_deliveries` (`work_item_id`) WHERE `asset_capability_deliveries`.`work_item_id` IS NOT NULL;
--> statement-breakpoint
-- Each capability's single receipt becomes the delivery that introduced it.
INSERT INTO `asset_capability_deliveries` (`id`, `capability_id`, `work_item_id`, `code_plan_id`, `kind`, `summary`, `spec_id`, `spec_version`, `origin_summary`, `created_by_id`, `created_by_kind`, `updated_by_id`, `updated_by_kind`, `created_at`)
SELECT c.id, c.id, c.origin_work_item_id, c.origin_code_plan_id, 'introduced',
	COALESCE((SELECT w.title FROM `work_items` w WHERE w.id = c.origin_work_item_id), c.title),
	c.source_spec_id, c.source_spec_version, c.origin_summary,
	c.created_by_id, c.created_by_kind, c.updated_by_id, c.updated_by_kind, c.created_at
FROM `asset_capabilities` c
WHERE c.origin_work_item_id IS NOT NULL OR c.origin_code_plan_id IS NOT NULL OR c.source_spec_id IS NOT NULL OR c.origin_summary <> '';
