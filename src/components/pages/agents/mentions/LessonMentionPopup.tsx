import type { RefObject } from 'react';
import { Popover as PopoverPrimitive } from '@base-ui/react/popover';
import { useDrawerPortalContainer } from '~/components/editor/EditorWithPanel';
import { LessonPicker, type PickableLesson } from './LessonPicker';

/** The lesson picker above the composer; focus goes to its search and back to the message field. */
export function LessonMentionPopup({
  anchor,
  textareaRef,
  open,
  onClose,
  onPick,
  exclude
}: {
  anchor: RefObject<HTMLElement | null>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  open: boolean;
  onClose: () => void;
  onPick: (lesson: PickableLesson) => void;
  exclude: ReadonlySet<number>;
}) {
  const drawerContainer = useDrawerPortalContainer();
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <PopoverPrimitive.Portal container={drawerContainer ?? undefined}>
        <PopoverPrimitive.Positioner
          anchor={anchor}
          side="top"
          align="start"
          sideOffset={8}
          className="isolate z-50"
        >
          <PopoverPrimitive.Popup
            finalFocus={textareaRef}
            aria-label="Mention a lesson"
            className="z-50 w-[min(var(--anchor-width),34rem)] rounded-xl bg-popover p-2 text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/10 outline-hidden"
          >
            <LessonPicker onPick={onPick} exclude={exclude} />
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
