CREATE TABLE "word_batch_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"batch_id" integer NOT NULL,
	"text_lesson_id" integer NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"chat_id" text,
	"tool_call_id" text,
	"proposal" jsonb,
	"based_on_revision" integer,
	"applied_revision" integer,
	"applied_word_ids" jsonb,
	"cost" real DEFAULT 0 NOT NULL,
	"error" text,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"qstash_message_id" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "word_batch_items_batch_lesson_unique" UNIQUE("batch_id","text_lesson_id")
);
--> statement-breakpoint
ALTER TABLE "agent_batches" ADD COLUMN "kind" text DEFAULT 'gesture' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_batches" ADD COLUMN "auto_accept" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_batches" ADD COLUMN "word_config" jsonb;--> statement-breakpoint
ALTER TABLE "word_batch_items" ADD CONSTRAINT "word_batch_items_batch_id_agent_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."agent_batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_batch_items" ADD CONSTRAINT "word_batch_items_text_lesson_id_text_lessons_id_fk" FOREIGN KEY ("text_lesson_id") REFERENCES "public"."text_lessons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_batch_items" ADD CONSTRAINT "word_batch_items_chat_id_agent_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."agent_chats"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "word_batch_items_lesson_idx" ON "word_batch_items" USING btree ("text_lesson_id");--> statement-breakpoint
CREATE INDEX "word_batch_items_batch_status_idx" ON "word_batch_items" USING btree ("batch_id","status");