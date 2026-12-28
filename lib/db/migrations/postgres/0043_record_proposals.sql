ALTER TABLE "asset_capabilities" ADD COLUMN "verified_commit" text;
--> statement-breakpoint
ALTER TABLE "asset_capabilities" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
CREATE TABLE "record_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"capability_id" uuid,
	"capability_revision" integer,
	"title" text,
	"description" text,
	"area" text,
	"summary" text,
	"code_plan_id" uuid,
	"spec_id" uuid,
	"spec_version" integer,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by_id" uuid,
	"decided_by_kind" text,
	"decided_at" timestamp with time zone,
	"reason" text,
	"channel" text,
	"created_by_id" uuid,
	"created_by_kind" text,
	"updated_by_id" uuid,
	"updated_by_kind" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "record_proposal_items" (
	"proposal_id" uuid NOT NULL,
	"work_item_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "record_proposal_items_proposal_id_work_item_id_pk" PRIMARY KEY("proposal_id","work_item_id")
);
--> statement-breakpoint
ALTER TABLE "record_proposals" ADD CONSTRAINT "record_proposals_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "record_proposals" ADD CONSTRAINT "record_proposals_capability_id_asset_capabilities_id_fk" FOREIGN KEY ("capability_id") REFERENCES "public"."asset_capabilities"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "record_proposals" ADD CONSTRAINT "record_proposals_code_plan_id_code_plans_id_fk" FOREIGN KEY ("code_plan_id") REFERENCES "public"."code_plans"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "record_proposals" ADD CONSTRAINT "record_proposals_spec_id_specs_id_fk" FOREIGN KEY ("spec_id") REFERENCES "public"."specs"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "record_proposals" ADD CONSTRAINT "record_proposals_decided_by_id_users_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "record_proposals" ADD CONSTRAINT "record_proposals_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "record_proposals" ADD CONSTRAINT "record_proposals_updated_by_id_users_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "record_proposal_items" ADD CONSTRAINT "record_proposal_items_proposal_id_record_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."record_proposals"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "record_proposal_items" ADD CONSTRAINT "record_proposal_items_work_item_id_work_items_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "public"."work_items"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "record_proposals_asset_status_idx" ON "record_proposals" USING btree ("asset_id","status");
--> statement-breakpoint
CREATE INDEX "record_proposals_capability_idx" ON "record_proposals" USING btree ("capability_id");
--> statement-breakpoint
CREATE INDEX "record_proposal_items_item_idx" ON "record_proposal_items" USING btree ("work_item_id");
