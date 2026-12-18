CREATE TABLE IF NOT EXISTS "review_deferrals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"review_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"until" timestamp with time zone,
	"until_changed" boolean DEFAULT false NOT NULL,
	"subject_stamp" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "review_deferrals" ADD CONSTRAINT "review_deferrals_review_id_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."reviews"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "review_deferrals" ADD CONSTRAINT "review_deferrals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "review_deferrals_user_review_idx" ON "review_deferrals" USING btree ("user_id","review_id");--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN IF NOT EXISTS "channel" text;--> statement-breakpoint
ALTER TABLE "review_participants" ADD COLUMN IF NOT EXISTS "decided_via_channel" text;--> statement-breakpoint
ALTER TABLE "review_decisions" ADD COLUMN IF NOT EXISTS "via_channel" text;
