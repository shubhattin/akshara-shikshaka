CREATE TABLE "openai_batches" (
	"id" text PRIMARY KEY NOT NULL,
	"openai_batch_id" text,
	"input_file_id" text,
	"output_file_id" text,
	"error_file_id" text,
	"status" text DEFAULT 'submitting' NOT NULL,
	"request_count" integer DEFAULT 0 NOT NULL,
	"completed_count" integer DEFAULT 0 NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"poll_attempt" smallint DEFAULT 0 NOT NULL,
	"next_poll_at" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "openai_batches_openai_batch_id_unique" UNIQUE("openai_batch_id")
);
--> statement-breakpoint
CREATE TABLE "word_image_jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"batch_id" integer,
	"word_batch_item_id" integer,
	"proposal_tool_call_id" text,
	"text_lesson_id" integer,
	"word_id" integer,
	"lang_id" smallint NOT NULL,
	"word_script_id" smallint NOT NULL,
	"word_snapshot" text NOT NULL,
	"text_en_snapshot" text NOT NULL,
	"prompt_snapshot" text NOT NULL,
	"image_asset_id" integer,
	"replaced_image_id" integer,
	"initial_image_id" integer,
	"transport" text DEFAULT 'openai_batch' NOT NULL,
	"openai_batch_local_id" text,
	"auto_apply" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'staged' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"qstash_message_id" text,
	"cost" real DEFAULT 0 NOT NULL,
	"error_code" text,
	"error" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_batches" ADD COLUMN "image_config" jsonb;--> statement-breakpoint
ALTER TABLE "word_image_jobs" ADD CONSTRAINT "word_image_jobs_batch_id_agent_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."agent_batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_image_jobs" ADD CONSTRAINT "word_image_jobs_word_batch_item_id_word_batch_items_id_fk" FOREIGN KEY ("word_batch_item_id") REFERENCES "public"."word_batch_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_image_jobs" ADD CONSTRAINT "word_image_jobs_text_lesson_id_text_lessons_id_fk" FOREIGN KEY ("text_lesson_id") REFERENCES "public"."text_lessons"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_image_jobs" ADD CONSTRAINT "word_image_jobs_word_id_text_lesson_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."text_lesson_words"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_image_jobs" ADD CONSTRAINT "word_image_jobs_image_asset_id_image_assets_id_fk" FOREIGN KEY ("image_asset_id") REFERENCES "public"."image_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_image_jobs" ADD CONSTRAINT "word_image_jobs_replaced_image_id_image_assets_id_fk" FOREIGN KEY ("replaced_image_id") REFERENCES "public"."image_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_image_jobs" ADD CONSTRAINT "word_image_jobs_openai_batch_local_id_openai_batches_id_fk" FOREIGN KEY ("openai_batch_local_id") REFERENCES "public"."openai_batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "openai_batches_status_idx" ON "openai_batches" USING btree ("status");--> statement-breakpoint
CREATE INDEX "word_image_jobs_batch_status_idx" ON "word_image_jobs" USING btree ("batch_id","status");--> statement-breakpoint
CREATE INDEX "word_image_jobs_word_batch_item_idx" ON "word_image_jobs" USING btree ("word_batch_item_id");--> statement-breakpoint
CREATE INDEX "word_image_jobs_openai_batch_idx" ON "word_image_jobs" USING btree ("openai_batch_local_id");--> statement-breakpoint
CREATE INDEX "word_image_jobs_word_idx" ON "word_image_jobs" USING btree ("word_id");--> statement-breakpoint
CREATE INDEX "word_image_jobs_status_idx" ON "word_image_jobs" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "word_image_jobs_one_active_word_idx" ON "word_image_jobs" USING btree ("word_id") WHERE "word_image_jobs"."word_id" is not null and "word_image_jobs"."status" in ('staged', 'queued', 'submitted', 'processing');--> statement-breakpoint
CREATE UNIQUE INDEX "word_image_jobs_one_active_proposal_word_idx" ON "word_image_jobs" USING btree ("word_batch_item_id","word_snapshot") WHERE "word_image_jobs"."word_batch_item_id" is not null and "word_image_jobs"."word_id" is null and "word_image_jobs"."status" in ('staged', 'queued', 'submitted', 'processing');