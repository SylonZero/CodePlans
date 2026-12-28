CREATE TABLE "asset_capability_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"capability_id" uuid NOT NULL,
	"work_item_id" uuid,
	"code_plan_id" uuid,
	"kind" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"spec_id" uuid,
	"spec_version" integer,
	"origin_summary" text DEFAULT '' NOT NULL,
	"created_by_id" uuid,
	"created_by_kind" text,
	"updated_by_id" uuid,
	"updated_by_kind" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "asset_capability_deliveries" ADD CONSTRAINT "asset_capability_deliveries_capability_id_asset_capabilities_id" FOREIGN KEY ("capability_id") REFERENCES "public"."asset_capabilities"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "asset_capability_deliveries" ADD CONSTRAINT "asset_capability_deliveries_work_item_id_work_items_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "public"."work_items"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "asset_capability_deliveries" ADD CONSTRAINT "asset_capability_deliveries_code_plan_id_code_plans_id_fk" FOREIGN KEY ("code_plan_id") REFERENCES "public"."code_plans"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "asset_capability_deliveries" ADD CONSTRAINT "asset_capability_deliveries_spec_id_specs_id_fk" FOREIGN KEY ("spec_id") REFERENCES "public"."specs"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "asset_capability_deliveries" ADD CONSTRAINT "asset_capability_deliveries_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "asset_capability_deliveries" ADD CONSTRAINT "asset_capability_deliveries_updated_by_id_users_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "asset_capability_deliveries_capability_idx" ON "asset_capability_deliveries" USING btree ("capability_id");
--> statement-breakpoint
CREATE INDEX "asset_capability_deliveries_plan_idx" ON "asset_capability_deliveries" USING btree ("code_plan_id");
--> statement-breakpoint
CREATE INDEX "asset_capability_deliveries_spec_idx" ON "asset_capability_deliveries" USING btree ("spec_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "asset_capability_deliveries_item_idx" ON "asset_capability_deliveries" USING btree ("work_item_id") WHERE "asset_capability_deliveries"."work_item_id" IS NOT NULL;
--> statement-breakpoint
-- Each capability's single receipt becomes the delivery that introduced it.
INSERT INTO "asset_capability_deliveries" ("id", "capability_id", "work_item_id", "code_plan_id", "kind", "summary", "spec_id", "spec_version", "origin_summary", "created_by_id", "created_by_kind", "updated_by_id", "updated_by_kind", "created_at")
SELECT c.id, c.id, c.origin_work_item_id, c.origin_code_plan_id, 'introduced',
	COALESCE((SELECT w.title FROM "work_items" w WHERE w.id = c.origin_work_item_id), c.title),
	c.source_spec_id, c.source_spec_version, c.origin_summary,
	c.created_by_id, c.created_by_kind, c.updated_by_id, c.updated_by_kind, c.created_at
FROM "asset_capabilities" c
WHERE c.origin_work_item_id IS NOT NULL OR c.origin_code_plan_id IS NOT NULL OR c.source_spec_id IS NOT NULL OR c.origin_summary <> '';
