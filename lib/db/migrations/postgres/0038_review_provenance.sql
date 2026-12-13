CREATE TABLE IF NOT EXISTS "review_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"review_id" uuid NOT NULL,
	"participant_id" uuid,
	"user_id" uuid,
	"decision" text NOT NULL,
	"note" text,
	"version" integer,
	"via" text DEFAULT 'user' NOT NULL,
	"via_key_id" uuid,
	"via_key_name" text,
	"via_key_prefix" text,
	"ratified" boolean DEFAULT false NOT NULL,
	"ratification_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "review_decisions" ADD CONSTRAINT "review_decisions_review_id_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."reviews"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "review_decisions" ADD CONSTRAINT "review_decisions_participant_id_review_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."review_participants"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "review_decisions" ADD CONSTRAINT "review_decisions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "review_decisions" ADD CONSTRAINT "review_decisions_via_key_id_api_keys_id_fk" FOREIGN KEY ("via_key_id") REFERENCES "public"."api_keys"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "review_decisions_review_idx" ON "review_decisions" USING btree ("review_id","created_at");--> statement-breakpoint
ALTER TABLE "org_settings" ADD COLUMN IF NOT EXISTS "agent_decisions_default" text DEFAULT 'allowed' NOT NULL;--> statement-breakpoint
ALTER TABLE "product_settings" ADD COLUMN IF NOT EXISTS "agent_decisions" text;--> statement-breakpoint
ALTER TABLE "review_participants" ADD COLUMN IF NOT EXISTS "decided_via" text;--> statement-breakpoint
ALTER TABLE "review_participants" ADD COLUMN IF NOT EXISTS "decided_via_key_id" uuid;--> statement-breakpoint
ALTER TABLE "review_participants" ADD COLUMN IF NOT EXISTS "decided_via_key_name" text;--> statement-breakpoint
ALTER TABLE "review_participants" ADD COLUMN IF NOT EXISTS "decided_via_key_prefix" text;--> statement-breakpoint
ALTER TABLE "review_participants" ADD COLUMN IF NOT EXISTS "added_via" text;--> statement-breakpoint
ALTER TABLE "review_participants" ADD COLUMN IF NOT EXISTS "ratified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "review_participants" ADD COLUMN IF NOT EXISTS "ratification_note" text;--> statement-breakpoint
ALTER TABLE "reviews" ADD COLUMN IF NOT EXISTS "requested_via_key_id" uuid;--> statement-breakpoint
ALTER TABLE "reviews" ADD COLUMN IF NOT EXISTS "requested_via_key_name" text;--> statement-breakpoint
ALTER TABLE "reviews" ADD COLUMN IF NOT EXISTS "requested_via_key_prefix" text;--> statement-breakpoint
ALTER TABLE "reviews" ADD COLUMN IF NOT EXISTS "closed_via" text;--> statement-breakpoint
ALTER TABLE "reviews" ADD COLUMN IF NOT EXISTS "retroactive" boolean DEFAULT false NOT NULL;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "review_participants" ADD CONSTRAINT "review_participants_decided_via_key_id_api_keys_id_fk" FOREIGN KEY ("decided_via_key_id") REFERENCES "public"."api_keys"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "reviews" ADD CONSTRAINT "reviews_requested_via_key_id_api_keys_id_fk" FOREIGN KEY ("requested_via_key_id") REFERENCES "public"."api_keys"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
UPDATE "review_participants" SET "decided_via" = 'user' WHERE "decision" <> 'pending' AND "decided_via" IS NULL;--> statement-breakpoint
INSERT INTO "review_decisions" ("id", "review_id", "participant_id", "user_id", "decision", "version", "via", "ratified", "created_at")
SELECT "id", "review_id", "id", "user_id", "decision", "decided_at_version", 'user', false, COALESCE("decided_at", now()) FROM "review_participants" WHERE "decision" <> 'pending'
ON CONFLICT ("id") DO NOTHING;
