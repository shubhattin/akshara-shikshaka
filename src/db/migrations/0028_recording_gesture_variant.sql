-- Only this change: #154's font variants reached the databases through `drizzle-kit push`, so this
-- migration's snapshot also takes in those, but its SQL leaves them out.
ALTER TABLE "user_gesture_recordings" ADD COLUMN "text_gesture_variant_id" integer;--> statement-breakpoint
ALTER TABLE "user_gesture_recordings" ADD COLUMN "gesture_revision" integer;--> statement-breakpoint
ALTER TABLE "user_gesture_recordings" ADD CONSTRAINT "user_gesture_recordings_variant_id_fk" FOREIGN KEY ("text_gesture_variant_id") REFERENCES "public"."text_gesture_variants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_gesture_recordings_variant_id_idx" ON "user_gesture_recordings" USING btree ("text_gesture_variant_id");
