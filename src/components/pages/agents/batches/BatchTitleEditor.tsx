import { useState } from 'react';
import { CheckIcon, PencilIcon, XIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '~/components/ui/button';
import { Input } from '~/components/ui/input';
import { Spinner } from '~/components/ui/spinner';

/** Inline title editor for a batch header. */
export function BatchTitleEditor({
  batchId,
  title,
  pending,
  onRename
}: {
  batchId: number;
  title: string;
  pending: boolean;
  /** Save the title; `done` closes the field */
  onRename: (title: string, done: () => void) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');

  if (!editing) {
    return (
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <h1 className="truncate text-sm font-semibold">{title || `Batch #${batchId}`}</h1>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Edit batch title"
          title="Edit batch title"
          onClick={() => {
            setDraft(title);
            setEditing(true);
          }}
        >
          <PencilIcon className="size-3.5 text-muted-foreground" />
        </Button>
      </div>
    );
  }

  return (
    <form
      className="flex min-w-0 flex-1 items-center gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        const next = draft.trim();
        if (!next) {
          toast.error('Title cannot be empty.');
          return;
        }
        if (next === title) {
          setEditing(false);
          return;
        }
        onRename(next, () => setEditing(false));
      }}
    >
      <Input
        value={draft}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setEditing(false);
        }}
        maxLength={120}
        placeholder={`Batch #${batchId}`}
        aria-label="Batch title"
        autoFocus
        disabled={pending}
        className="h-7 max-w-sm text-sm"
      />
      <Button
        type="submit"
        size="icon-xs"
        disabled={pending || draft.trim() === ''}
        aria-label="Save batch title"
        title="Save"
      >
        {pending ? <Spinner className="size-3" /> : <CheckIcon className="size-3.5" />}
      </Button>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        disabled={pending}
        onClick={() => setEditing(false)}
        aria-label="Cancel editing title"
        title="Cancel"
      >
        <XIcon className="size-3.5" />
      </Button>
    </form>
  );
}
