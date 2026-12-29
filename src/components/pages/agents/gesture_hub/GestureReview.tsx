import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { NotebookPenIcon } from 'lucide-react';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import { MAX_AGENT_NOTES_LENGTH } from '~/agents/gesture_review';
import { Button } from '~/components/ui/button';
import { Spinner } from '~/components/ui/spinner';
import { Textarea } from '~/components/ui/textarea';
import { useRefreshGesture } from './use_refresh_gesture';

/** The notes the Gesture Creator reads in chats focused on this gesture. */
export function AgentNotesEditor({ gestureId, notes }: { gestureId: number; notes: string }) {
  const trpc = useTRPC();
  const refreshGesture = useRefreshGesture();
  const [draft, setDraft] = useState(notes);
  /** The saved notes the draft started from: saving checks they did not change meanwhile. */
  const [base, setBase] = useState(notes);
  // Notes saved elsewhere (a chat's suggestion) replace an unchanged draft; an edited draft keeps
  // its base, so saving it is a conflict instead of overwriting them.
  if (notes !== base && draft === base) {
    setBase(notes);
    setDraft(notes);
  }
  const notes_mut = useMutation(
    trpc.agents.set_agent_notes.mutationOptions({
      onSuccess: (_data, saved) => {
        setBase(saved.notes.trim());
        setDraft(saved.notes.trim());
        refreshGesture(gestureId);
        toast.success('Notes saved');
      },
      onError: (error) => {
        toast.error(error.message);
        refreshGesture(gestureId);
      }
    })
  );
  const dirty = draft.trim() !== notes.trim();

  return (
    <div className="flex flex-col gap-2">
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <NotebookPenIcon className="size-3.5 shrink-0" />
        The Gesture Creator follows these in chats focused on this gesture (shared across all
        fonts).
      </p>
      <Textarea
        value={draft}
        onChange={(event) => setDraft(event.currentTarget.value)}
        maxLength={MAX_AGENT_NOTES_LENGTH}
        rows={4}
        placeholder="- Headline is drawn last&#10;- The loop turns clockwise"
        className="text-sm"
      />
      <div className="flex items-center justify-end gap-2">
        <span className="mr-auto text-[11px] text-muted-foreground">
          {draft.length}/{MAX_AGENT_NOTES_LENGTH}
        </span>
        {dirty ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              setDraft(notes);
              setBase(notes);
            }}
          >
            Discard
          </Button>
        ) : null}
        <Button
          size="xs"
          disabled={!dirty || notes_mut.isPending}
          onClick={() =>
            notes_mut.mutate({ gesture_id: gestureId, notes: draft, previous_notes: base })
          }
        >
          {notes_mut.isPending ? <Spinner className="size-3.5" /> : null}
          Save notes
        </Button>
      </div>
    </div>
  );
}
