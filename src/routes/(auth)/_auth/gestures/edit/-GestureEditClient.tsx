'use client';

import { useCallback, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import { IoMdArrowRoundBack } from 'react-icons/io';
import { Provider as JotaiProvider } from 'jotai';
import { BotIcon } from 'lucide-react';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import { agentPanelFallback, EditorWithPanel } from '~/components/editor/EditorWithPanel';
import { shortFontLabel } from '~/components/gesture/short_font_label';
import AddEditTextDataWrapper, {
  DeleteGestureButton,
  GestureMetadataBar,
  type GestureEditData,
  type GestureSave
} from '~/components/pages/gesture_add_edit/AddEditTextGesture';
import { FontVariantBar } from '~/components/pages/gesture_add_edit/FontVariantBar';
import { useEditorSession } from '~/components/pages/gesture_add_edit/use_editor_session';
import type { AgentPanelView } from '~/components/pages/agents/gesture_hub/GestureAgentPanel';
import { useRefreshGesture } from '~/components/pages/agents/gesture_hub/use_refresh_gesture';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '~/components/ui/alert-dialog';
import { Button } from '~/components/ui/button';
import { deferredComponent, usePreloadWhenIdle } from '~/lib/deferred_component';
import type { FontFamily } from '~/state/font_families';

// The chat (AI SDK, markdown) weighs more than the editor: downloaded once the editor is up.
const GestureAgentPanel = deferredComponent(
  async () =>
    (await import('~/components/pages/agents/gesture_hub/GestureAgentPanel')).GestureAgentPanel
);

export default function GestureEditClient({
  text_data,
  font,
  agent
}: {
  text_data: GestureEditData;
  /** The font tab asked for in the URL */
  font: FontFamily | undefined;
  /** The agent panel's view (from the URL), or closed */
  agent: AgentPanelView | undefined;
}) {
  const { id, uuid, variants } = text_data;
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const router = useRouter();
  const navigate = useNavigate();
  const refreshGesture = useRefreshGesture();
  usePreloadWhenIdle(GestureAgentPanel);
  const { variant, key, dirty, isDirty, onDirtyChange, outdated, markSaved, restart } =
    useEditorSession(text_data, font);
  const chats_q = useQuery(trpc.agents.chats_for_gesture.queryOptions({ gesture_id: id }));
  const focusedChats = chats_q.data?.filter((chat) => chat.focused).length ?? 0;

  const setSearch = (search: { agent?: AgentPanelView; font?: FontFamily }) =>
    navigate({
      to: '/gestures/edit/$id',
      params: { id: String(id) },
      search,
      replace: true,
      resetScroll: false
    });
  const setAgent = (next: AgentPanelView | undefined) =>
    void setSearch({ font: variant.font_family, agent: next });
  const openFont = (next: FontFamily) =>
    // an open chat may work on the font being left: back to the list
    setSearch({ font: next, agent: agent?.startsWith('chat:') ? 'list' : agent });

  /** Reload the editor's data and the lists' cards. */
  const reloadEditor = async () => {
    void queryClient.invalidateQueries(trpc.text_gestures.categories.get_gestures.pathFilter());
    void queryClient.invalidateQueries(trpc.text_gestures.get_gesture_previews.pathFilter());
    await router.invalidate();
  };
  /** After a change made here: the agent panel's views of the gesture refresh too. */
  const reload = () => {
    refreshGesture(id);
    return reloadEditor();
  };

  const loadLatest = useCallback(async () => {
    await router.invalidate();
    restart();
  }, [router, restart]);
  useEffect(() => {
    if (!outdated) return;
    toast.warning('A newer version was saved. The editor still has your unsaved changes.', {
      id: 'gesture_newer_version',
      duration: 20_000,
      action: { label: 'Load it', onClick: () => void loadLatest() }
    });
  }, [outdated, loadLatest]);

  /** The font to open once discarding the unsaved changes is confirmed */
  const [nextFont, setNextFont] = useState<FontFamily | null>(null);
  const [confirmingSwitch, setConfirmingSwitch] = useState(false);
  const selectFont = (next: FontFamily) => {
    if (!isDirty()) {
      void openFont(next);
      return;
    }
    setNextFont(next);
    setConfirmingSwitch(true);
  };

  const set_current_mut = useMutation(
    trpc.text_gestures.set_current_gesture_variant.mutationOptions({
      async onSuccess({ currentVariantId }) {
        const previous = variants.find((v) => v.is_current);
        const current = variants.find((v) => v.id === currentVariantId);
        if (currentVariantId === null) {
          toast.success('Moved to draft — hidden from learners', {
            action: previous && { label: 'Undo', onClick: () => setCurrent(previous.id) }
          });
        } else {
          toast.success(
            current ? `${shortFontLabel(current.font_family)} is now current` : 'Set as current'
          );
        }
        await reload();
      },
      onError(error) {
        toast.error(error.message || 'Could not change the current font');
      }
    })
  );
  const setCurrent = (variantId: number | null) =>
    set_current_mut.mutate({ gestureId: id, uuid, variantId });

  const onSaved = (save: GestureSave) => {
    markSaved(save);
    const isDraft = !variants.some((v) => v.is_current);
    if (isDraft && save.strokes > 0) {
      toast.success(`Saved as v${save.revision} (draft)`, {
        duration: 10_000,
        action: { label: 'Set as current', onClick: () => setCurrent(save.variantId) }
      });
    } else {
      toast.success(`Saved as v${save.revision}`);
    }
    void reload();
  };

  const panel = agent ? (
    <GestureAgentPanel
      fallback={agentPanelFallback}
      gestureId={id}
      fontFamily={variant.font_family}
      view={agent}
      onViewChange={setAgent}
      onClose={() => setAgent(undefined)}
      onGestureSaved={(gestureId) => {
        // a proposal applied or a version restored
        if (gestureId === id) void reloadEditor();
      }}
    />
  ) : null;

  const editor = (
    <div className="pb-28">
      <div className="my-2 mb-4 flex items-center gap-2 px-2">
        <Link to="/gestures" className="flex flex-1 items-center gap-1 text-lg font-semibold">
          <IoMdArrowRoundBack className="inline-block text-xl" />
          Text Gesture List
        </Link>
        {agent ? null : (
          <Button variant="outline" size="sm" onClick={() => setAgent('list')}>
            <BotIcon />
            Agents
            {chats_q.data?.length ? (
              <span className="rounded bg-muted px-1 text-xs">{chats_q.data.length}</span>
            ) : null}
          </Button>
        )}
      </div>

      <GestureMetadataBar text_data={text_data} />

      <FontVariantBar
        gesture={text_data}
        active={variant}
        dirty={dirty}
        onSelectFont={selectFont}
        onAdded={async (added) => {
          await reload();
          selectFont(added);
        }}
        onDeleted={async (next) => {
          await openFont(next);
          await reload();
        }}
        onSetCurrent={setCurrent}
        settingCurrent={set_current_mut.isPending}
      />
      <AlertDialog open={confirmingSwitch} onOpenChange={setConfirmingSwitch}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Unsaved changes in {shortFontLabel(variant.font_family)}
            </AlertDialogTitle>
            <AlertDialogDescription>
              Opening {nextFont ? shortFontLabel(nextFont) : 'another font'} discards them.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => nextFont && void openFont(nextFont)}
            >
              Discard & switch
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Another font or a new saved version starts a fresh editor, history included. */}
      <JotaiProvider key={`edit_akshara_page-${id}-${key}`}>
        <AddEditTextDataWrapper
          text_data={text_data}
          variant={variant}
          onDirtyChange={onDirtyChange}
          onSaved={onSaved}
          onReload={() => void loadLatest()}
        />
      </JotaiProvider>

      <DeleteGestureButton text_data={text_data} focusedChats={focusedChats} />
    </div>
  );

  return (
    <EditorWithPanel
      panel={panel}
      onClose={() => setAgent(undefined)}
      widthKey="gesture_agent_panel_width"
    >
      {editor}
    </EditorWithPanel>
  );
}
