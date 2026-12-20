-- Preserve any non-empty review_note into agent_notes before dropping the column.
UPDATE "text_gestures"
SET "agent_notes" = CASE
	WHEN trim("agent_notes") = '' THEN '- ' || trim("review_note")
	ELSE left(trim("agent_notes") || E'\n- ' || trim("review_note"), 2000)
END
WHERE trim("review_note") <> ''
	AND position(trim("review_note") in "agent_notes") = 0;--> statement-breakpoint
ALTER TABLE "agent_batches" DROP COLUMN "auto_apply";--> statement-breakpoint
ALTER TABLE "text_gestures" DROP COLUMN "review_status";--> statement-breakpoint
ALTER TABLE "text_gestures" DROP COLUMN "review_note";
