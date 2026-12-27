ALTER TABLE "tasks" ALTER COLUMN "code_plan_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "work_item_id" uuid;
--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "position" double precision;
--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_work_item_id_work_items_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "public"."work_items"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_one_owner" CHECK (("code_plan_id" is null) <> ("work_item_id" is null));
--> statement-breakpoint
CREATE INDEX "tasks_code_plan_idx" ON "tasks" USING btree ("code_plan_id");
--> statement-breakpoint
CREATE INDEX "tasks_work_item_idx" ON "tasks" USING btree ("work_item_id");
