import { Checkbox } from '~/components/ui/checkbox';
import { useStoredValue } from '~/hooks/use_stored_value';
import { cn } from '~/lib/utils';

const PUBLISH_KEY = 'agent_review_publish_drafts';

/**
 * Whether accepting a proposal also makes its font current on a gesture that has no current font.
 * Off by default (a draft stays a draft); shared by the review board and the review dialog.
 */
export function usePublishDrafts() {
  const [stored, store] = useStoredValue(PUBLISH_KEY);
  return [stored === 'on', (on: boolean) => store(on ? 'on' : 'off')] as const;
}

export function PublishDraftsToggle({ className }: { className?: string }) {
  const [publish, setPublish] = usePublishDrafts();
  return (
    <label
      title="Also mark accepted variants as current when the gesture has no current font yet"
      className={cn(
        'flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground select-none',
        className
      )}
    >
      <Checkbox checked={publish} onCheckedChange={(next) => setPublish(next === true)} />
      Publish drafts
    </label>
  );
}
