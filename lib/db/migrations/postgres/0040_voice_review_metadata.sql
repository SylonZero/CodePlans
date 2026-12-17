ALTER TABLE "comments" ADD COLUMN IF NOT EXISTS "lens" jsonb;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN IF NOT EXISTS "pattern" jsonb;--> statement-breakpoint
ALTER TABLE "review_participants" ADD COLUMN IF NOT EXISTS "decided_via_lens" jsonb;--> statement-breakpoint
ALTER TABLE "review_decisions" ADD COLUMN IF NOT EXISTS "via_lens" jsonb;--> statement-breakpoint
ALTER TABLE "asset_design_log" ADD COLUMN IF NOT EXISTS "pattern" jsonb;
