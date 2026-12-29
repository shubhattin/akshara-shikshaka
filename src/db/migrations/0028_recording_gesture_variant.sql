-- #154 (font variants) reached the databases through `drizzle-kit push`, after
-- `src/db/scripts/migrate_gesture_variants.ts` moved each gesture's strokes into its variant. This
-- migration records that change too, so a database built from these files matches `schema.ts`, then
-- adds the practised variant + revision to `user_gesture_recordings` (#155).
-- It drops `text_gestures`' stroke columns: on a database still holding them with data, run
-- `migrate_gesture_variants.ts --apply` first (it moves the strokes and drops the columns).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'text_gestures' AND column_name = 'gestures'
  ) AND EXISTS (SELECT 1 FROM "text_gestures") THEN
    RAISE EXCEPTION 'text_gestures still holds strokes: run src/db/scripts/migrate_gesture_variants.ts --apply first';
  END IF;
END $$;--> statement-breakpoint
CREATE TABLE "text_gesture_variants" (
	"id" serial PRIMARY KEY NOT NULL,
	"text_gesture_id" integer NOT NULL,
	"font_family" text NOT NULL,
	"font_size" smallint DEFAULT 15 NOT NULL,
	"text_center_offset" jsonb DEFAULT '[0,0]'::jsonb NOT NULL,
	"gestures" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"is_current" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "text_gesture_variants_gesture_font_unique" UNIQUE("text_gesture_id","font_family")
);
--> statement-breakpoint
ALTER TABLE "text_gesture_revisions" DROP CONSTRAINT "text_gesture_revisions_gesture_revision_unique";--> statement-breakpoint
ALTER TABLE "agent_batch_items" ADD COLUMN "font_family" text NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_batches" ADD COLUMN "font_family" text;--> statement-breakpoint
ALTER TABLE "agent_chats" ADD COLUMN "focus_font_family" text;--> statement-breakpoint
ALTER TABLE "text_gesture_revisions" ADD COLUMN "text_gesture_variant_id" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "user_gesture_recordings" ADD COLUMN "text_gesture_variant_id" integer;--> statement-breakpoint
ALTER TABLE "user_gesture_recordings" ADD COLUMN "gesture_revision" integer;--> statement-breakpoint
ALTER TABLE "text_gesture_variants" ADD CONSTRAINT "text_gesture_variants_text_gesture_id_text_gestures_id_fk" FOREIGN KEY ("text_gesture_id") REFERENCES "public"."text_gestures"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "text_gesture_variants_gesture_id_idx" ON "text_gesture_variants" USING btree ("text_gesture_id");--> statement-breakpoint
CREATE UNIQUE INDEX "text_gesture_variants_one_current_idx" ON "text_gesture_variants" USING btree ("text_gesture_id") WHERE "text_gesture_variants"."is_current" = true;--> statement-breakpoint
ALTER TABLE "text_gesture_revisions" ADD CONSTRAINT "text_gesture_revisions_variant_id_fk" FOREIGN KEY ("text_gesture_variant_id") REFERENCES "public"."text_gesture_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_gesture_recordings" ADD CONSTRAINT "user_gesture_recordings_variant_id_fk" FOREIGN KEY ("text_gesture_variant_id") REFERENCES "public"."text_gesture_variants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_batch_items_gesture_font_idx" ON "agent_batch_items" USING btree ("text_gesture_id","font_family");--> statement-breakpoint
CREATE INDEX "text_gesture_revisions_gesture_id_idx" ON "text_gesture_revisions" USING btree ("text_gesture_id");--> statement-breakpoint
CREATE INDEX "user_gesture_recordings_variant_id_idx" ON "user_gesture_recordings" USING btree ("text_gesture_variant_id");--> statement-breakpoint
ALTER TABLE "text_gestures" DROP COLUMN "gestures";--> statement-breakpoint
ALTER TABLE "text_gestures" DROP COLUMN "font_family";--> statement-breakpoint
ALTER TABLE "text_gestures" DROP COLUMN "font_size";--> statement-breakpoint
ALTER TABLE "text_gestures" DROP COLUMN "text_center_offset";--> statement-breakpoint
ALTER TABLE "text_gestures" DROP COLUMN "revision";--> statement-breakpoint
ALTER TABLE "text_gesture_revisions" ADD CONSTRAINT "text_gesture_revisions_variant_revision_unique" UNIQUE("text_gesture_variant_id","revision_no");--> statement-breakpoint
ALTER TABLE "agent_chats" ADD CONSTRAINT "agent_chats_focus_font_requires_gesture" CHECK ("agent_chats"."focus_font_family" is null or "agent_chats"."focus_gesture_id" is not null);
