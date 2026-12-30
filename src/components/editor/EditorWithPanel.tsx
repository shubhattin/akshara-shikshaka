import {
  createContext,
  useContext,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode
} from 'react';
import { Drawer, DrawerContent, DrawerTitle } from '~/components/ui/drawer';
import { Skeleton } from '~/components/ui/skeleton';
import { useMediaQuery } from '~/hooks/use_media_query';
import { useStoredValue } from '~/hooks/use_stored_value';
import { cn } from '~/lib/utils';

const DrawerPortalContainerContext = createContext<HTMLElement | null>(null);

/** Portal container when rendered inside a mobile agent drawer (null when docked/normal). */
export const useDrawerPortalContainer = () => useContext(DrawerPortalContainerContext);

const isEditableFocused = () => {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  return active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable;
};

const MIN_WIDTH = 360;
const MAX_WIDTH = 900;
const DEFAULT_WIDTH = 480;

const clampWidth = (width: number) => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(width)));

/** The docked panel's width: dragged by its left edge, remembered per browser. */
function usePanelWidth(widthKey: string) {
  const [stored, store] = useStoredValue(widthKey);
  /** The width while dragging (stored when the drag ends) */
  const [dragged, setDragged] = useState<number | null>(null);
  const width = dragged ?? (Number(stored) ? clampWidth(Number(stored)) : DEFAULT_WIDTH);
  const drag = useRef<{ startX: number; startWidth: number } | null>(null);
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { startX: event.clientX, startWidth: width };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    setDragged(clampWidth(drag.current.startWidth + drag.current.startX - event.clientX));
  };
  const onPointerUp = () => {
    drag.current = null;
    if (dragged !== null) store(String(dragged));
    setDragged(null);
  };
  return { width, handle: { onPointerDown, onPointerMove, onPointerUp } };
}

/** The panel's own loading state, before its code is here. */
export const agentPanelFallback = (
  <div className="flex flex-col gap-2 px-3 py-3">
    <Skeleton className="h-24 w-full" />
    <Skeleton className="h-10 w-full" />
  </div>
);

/**
 * An editor with the agents beside it: a resizable panel docked to the right on wide screens, a
 * drawer over the editor on others.
 */
export function EditorWithPanel({
  panel,
  onClose,
  widthKey,
  children
}: {
  /** Null while closed */
  panel: ReactNode;
  onClose: () => void;
  /** Where the browser keeps the panel's width */
  widthKey: string;
  children: ReactNode;
}) {
  const docked = useMediaQuery('(min-width: 1024px)');
  const { width, handle } = usePanelWidth(widthKey);
  const [drawerContainer, setDrawerContainer] = useState<HTMLElement | null>(null);
  const open = panel !== null;
  // One tree for every layout: moving the editor in it would remount it and lose unsaved changes.
  const beside = open && docked;
  return (
    // docked: break out of the page container so the editor and the panel share the viewport
    <div className={cn(beside && 'relative left-1/2 flex w-screen -translate-x-1/2 items-start')}>
      <div className={cn(beside && 'min-w-0 flex-1 px-4')}>{children}</div>
      {beside ? (
        <aside
          className="sticky top-0 flex h-dvh shrink-0 border-l border-border/70 bg-background"
          style={{ width }}
        >
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize the agent panel"
            className="w-1.5 shrink-0 cursor-col-resize touch-none bg-transparent transition-colors hover:bg-primary/30"
            {...handle}
          />
          <div className="min-w-0 flex-1">{panel}</div>
        </aside>
      ) : open ? (
        <Drawer direction="right" open onOpenChange={(next) => !next && onClose()}>
          <DrawerContent
            ref={setDrawerContainer}
            onEscapeKeyDown={(event) => {
              // Let inputs/textareas handle Escape (e.g. cancelling inline word edit) instead of
              // dismissing the drawer and discarding every card's picks/edits.
              if (isEditableFocused()) event.preventDefault();
            }}
            className="h-dvh w-full p-0 sm:max-w-lg"
          >
            <DrawerTitle className="sr-only">Agents</DrawerTitle>
            <DrawerPortalContainerContext.Provider value={drawerContainer}>
              {panel}
            </DrawerPortalContainerContext.Provider>
          </DrawerContent>
        </Drawer>
      ) : null}
    </div>
  );
}
