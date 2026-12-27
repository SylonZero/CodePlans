-- A task belongs to a work item or a code plan, so code_plan_id becomes nullable.
-- SQLite can't drop NOT NULL in place: rebuild the table. Nothing references tasks.
CREATE TABLE `__new_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`code_plan_id` text,
	`work_item_id` text,
	`position` real,
	`asset_id` text,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'not_started' NOT NULL,
	`priority` text DEFAULT 'medium' NOT NULL,
	`tags` text DEFAULT '[]' NOT NULL,
	`assignee_id` text,
	`percent_complete` integer,
	`start_date` text,
	`end_date` text,
	`estimated_effort` integer,
	`actual_effort` integer,
	`source` text DEFAULT 'native' NOT NULL,
	`connection_id` text,
	`external_id` text,
	`external_key` text,
	`external_url` text,
	`external_data` text DEFAULT '{}' NOT NULL,
	`external_deleted` integer DEFAULT false NOT NULL,
	`synced_at` integer,
	`created_by_id` text,
	`created_by_kind` text,
	`updated_by_id` text,
	`updated_by_kind` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`code_plan_id`) REFERENCES `code_plans`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`work_item_id`) REFERENCES `work_items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`assignee_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`connection_id`) REFERENCES `integrations`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT `tasks_one_owner` CHECK((`code_plan_id` is null) <> (`work_item_id` is null))
);
--> statement-breakpoint
INSERT INTO `__new_tasks` (`id`, `code_plan_id`, `asset_id`, `title`, `description`, `status`, `priority`, `tags`, `assignee_id`, `percent_complete`, `start_date`, `end_date`, `estimated_effort`, `actual_effort`, `source`, `connection_id`, `external_id`, `external_key`, `external_url`, `external_data`, `external_deleted`, `synced_at`, `created_by_id`, `created_by_kind`, `updated_by_id`, `updated_by_kind`, `created_at`, `updated_at`) SELECT `id`, `code_plan_id`, `asset_id`, `title`, `description`, `status`, `priority`, `tags`, `assignee_id`, `percent_complete`, `start_date`, `end_date`, `estimated_effort`, `actual_effort`, `source`, `connection_id`, `external_id`, `external_key`, `external_url`, `external_data`, `external_deleted`, `synced_at`, `created_by_id`, `created_by_kind`, `updated_by_id`, `updated_by_kind`, `created_at`, `updated_at` FROM `tasks`;
--> statement-breakpoint
DROP TABLE `tasks`;
--> statement-breakpoint
ALTER TABLE `__new_tasks` RENAME TO `tasks`;
--> statement-breakpoint
CREATE UNIQUE INDEX `tasks_connection_external_idx` ON `tasks` (`connection_id`,`external_id`);
--> statement-breakpoint
CREATE INDEX `tasks_code_plan_idx` ON `tasks` (`code_plan_id`);
--> statement-breakpoint
CREATE INDEX `tasks_work_item_idx` ON `tasks` (`work_item_id`);
