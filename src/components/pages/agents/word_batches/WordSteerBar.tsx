import { useRef, useState, type RefObject } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ExternalLinkIcon, SendIcon } from 'lucide-react';
import { toast } from 'sonner';
import { z } from 'zod';
import { useTRPC } from '~/api/client';
import type { AgentModelId } from '~/agents/models';
import { Button } from '~/components/ui/button';
import { Input } from '~/components/ui/input';
import { Spinner } from '~/components/ui/spinner';
import { DictateButton } from '~/components/voice/DictateButton';
import { ModelPicker } from '../chat/ModelPicker';
import { KeyHint } from '../review/KeyHint';
import { invalidateWordBatch, type WordBatchItem } from './word_batch_queries';

const steer_error_schema = z.object({ error: z.string() });
const steer_response_schema = z.object({ chat_id: z.string() });

/** Tell the agent what to change about an item's words; it proposes again in the background. */
async function postSteerLesson(body: { item_id: number; text: string; model: AgentModelId }) {
  const response = await fetch('/api/agents/steer-lesson', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = steer_error_schema.safeParse(payload);
    throw new Error(error.success ? error.data.error : `Request failed (${response.status})`);
  }
  const parsed = steer_response_schema.safeParse(payload);
  if (!parsed.success) throw new Error('Unexpected response from /api/agents/steer-lesson');
  return parsed.data;
}

/** Send notes to the agent of a batch's lessons; several can be on their way at once. */
export function useSteerLesson(batchId: number, onSent: (itemId: number) => void) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [sending, setSending] = useState<ReadonlySet<number>>(new Set());
  const steer_mut = useMutation({
    mutationFn: postSteerLesson,
    onMutate: ({ item_id }) => setSending((prev) => new Set(prev).add(item_id)),
    onSuccess: async (_result, { item_id }) => {
      onSent(item_id);
      void queryClient.invalidateQueries({ queryKey: trpc.agents.list_chats.queryKey() });
      // still "sending" until the batch shows the agent at work, so Accept has no gap to slip in
      await invalidateWordBatch(queryClient, trpc, batchId);
    },
    onError: (error) => toast.error(error.message),
    onSettled: (_result, _error, { item_id }) =>
      setSending((prev) => new Set([...prev].filter((id) => id !== item_id)))
  });
  return { send: steer_mut.mutate, isSending: (itemId: number) => sending.has(itemId) };
}

type SteerWatch =
  | { phase: 'idle' }
  | { phase: 'streaming'; toolCallId: string | null }
  | { phase: 'no_change'; toolCallId: string | null };

/** Tracks when a steered reply ends without replacing the proposal (`tool_call_id` unchanged). */
function useSteerNoChange(
  item: Pick<WordBatchItem, 'chat_streaming' | 'tool_call_id'>,
  sending: boolean
) {
  const [watch, setWatch] = useState<SteerWatch>(() =>
    item.chat_streaming ? { phase: 'streaming', toolCallId: item.tool_call_id } : { phase: 'idle' }
  );
  if (item.chat_streaming) {
    if (watch.phase !== 'streaming' || watch.toolCallId !== item.tool_call_id) {
      setWatch({ phase: 'streaming', toolCallId: item.tool_call_id });
    }
  } else if (watch.phase === 'streaming') {
    if (watch.toolCallId !== item.tool_call_id) setWatch({ phase: 'idle' });
    else if (!sending) setWatch({ phase: 'no_change', toolCallId: item.tool_call_id });
  } else if (watch.phase === 'no_change' && watch.toolCallId !== item.tool_call_id) {
    setWatch({ phase: 'idle' });
  }
  const clear = () => {
    if (watch.phase !== 'idle') setWatch({ phase: 'idle' });
  };
  return { noChange: !sending && !item.chat_streaming && watch.phase === 'no_change', clear };
}

/** One line to the lesson's agent, with its state while it revises. */
export function WordSteerBar({
  item,
  inputRef,
  text,
  onTextChange,
  model,
  onModelChange,
  sending,
  onSend
}: {
  item: WordBatchItem;
  inputRef: RefObject<HTMLInputElement | null>;
  text: string;
  onTextChange: (text: string) => void;
  model: AgentModelId;
  onModelChange: (model: AgentModelId) => void;
  sending: boolean;
  onSend: () => void;
}) {
  const micFieldRef = useRef<HTMLInputElement>(null);
  const disabled = sending || item.chat_streaming;
  const { noChange, clear } = useSteerNoChange(item, sending);
  return (
    <div className="flex flex-col gap-1.5">
      <form
        aria-label="Ask the agent for changes"
        className="flex flex-wrap items-center gap-1 rounded-lg border border-border/70 bg-background px-1.5 py-1 focus-within:border-ring"
        onSubmit={(event) => {
          event.preventDefault();
          if (!disabled && text.trim()) {
            clear();
            onSend();
          }
        }}
      >
        <Input
          ref={(element) => {
            inputRef.current = element;
            micFieldRef.current = element;
          }}
          value={text}
          onChange={(event) => {
            clear();
            onTextChange(event.currentTarget.value);
          }}
          maxLength={2000}
          disabled={disabled}
          aria-label={`What to change about the words for ${item.text}`}
          placeholder="Fix: ask for changes, e.g. “more animals, no verbs”"
          className="h-8 min-w-48 flex-1 border-0 bg-transparent px-1.5 shadow-none focus-visible:ring-0 dark:bg-transparent"
        />
        {text === '' && !disabled ? <KeyHint className="mr-1 max-sm:hidden">F</KeyHint> : null}
        <DictateButton
          disabled={disabled}
          fieldRef={micFieldRef}
          value={text}
          onChange={onTextChange}
        />
        <ModelPicker value={model} onChange={onModelChange} disabled={disabled} />
        <Button size="sm" type="submit" variant="secondary" disabled={disabled || !text.trim()}>
          {sending ? <Spinner className="size-3.5" /> : <SendIcon />}
          Send
        </Button>
      </form>
      {disabled || noChange || item.chat_id ? (
        <p className="flex flex-wrap items-center gap-x-3 px-1 text-xs text-muted-foreground">
          {disabled ? (
            <span role="status" className="inline-flex items-center gap-1.5 text-primary">
              <Spinner className="size-3" />
              {sending ? 'Sending…' : 'Revising in background… go on to the next lesson meanwhile.'}
            </span>
          ) : noChange ? (
            <span role="status" className="text-amber-700 dark:text-amber-400">
              Last reply didn’t propose new words — open the chat to see why.
            </span>
          ) : null}
          {item.chat_id ? (
            <Link
              to="/admin/agents/$chatId"
              params={{ chatId: item.chat_id }}
              target="_blank"
              className="ml-auto inline-flex items-center gap-1 underline decoration-dotted underline-offset-2 hover:text-primary"
            >
              Open full chat
              <ExternalLinkIcon className="size-3" aria-hidden />
            </Link>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
