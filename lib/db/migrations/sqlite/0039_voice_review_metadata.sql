ALTER TABLE `comments` ADD `lens` text;--> statement-breakpoint
ALTER TABLE `comments` ADD `pattern` text;--> statement-breakpoint
ALTER TABLE `review_participants` ADD `decided_via_lens` text;--> statement-breakpoint
ALTER TABLE `review_decisions` ADD `via_lens` text;--> statement-breakpoint
ALTER TABLE `asset_design_log` ADD `pattern` text;
