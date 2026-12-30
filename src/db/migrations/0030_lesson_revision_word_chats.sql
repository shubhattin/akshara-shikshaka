CREATE TABLE "agent_chat_lessons" (
	"chat_id" text NOT NULL,
	"text_lesson_id" integer NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_proposal_at" timestamp with time zone,
	"applied_at" timestamp with time zone,
	CONSTRAINT "agent_chat_lessons_chat_id_text_lesson_id_pk" PRIMARY KEY("chat_id","text_lesson_id")
);
--> statement-breakpoint
ALTER TABLE "agent_chats" ADD COLUMN "focus_lesson_id" integer;--> statement-breakpoint
ALTER TABLE "text_lessons" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_chat_lessons" ADD CONSTRAINT "agent_chat_lessons_chat_id_agent_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."agent_chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_chat_lessons" ADD CONSTRAINT "agent_chat_lessons_text_lesson_id_text_lessons_id_fk" FOREIGN KEY ("text_lesson_id") REFERENCES "public"."text_lessons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_chat_lessons_lesson_idx" ON "agent_chat_lessons" USING btree ("text_lesson_id");--> statement-breakpoint
ALTER TABLE "agent_chats" ADD CONSTRAINT "agent_chats_focus_lesson_id_text_lessons_id_fk" FOREIGN KEY ("focus_lesson_id") REFERENCES "public"."text_lessons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_chats_focus_lesson_id_idx" ON "agent_chats" USING btree ("focus_lesson_id");--> statement-breakpoint
ALTER TABLE "agent_chats" ADD CONSTRAINT "agent_chats_focus_lesson_only_word_creator" CHECK ("agent_chats"."focus_lesson_id" is null or "agent_chats"."agent_kind" = 'word_creator');--> statement-breakpoint
ALTER TABLE "agent_chats" ADD CONSTRAINT "agent_chats_at_most_one_focus" CHECK ("agent_chats"."focus_gesture_id" is null or "agent_chats"."focus_lesson_id" is null);