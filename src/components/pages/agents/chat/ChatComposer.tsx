import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref
} from 'react';
import { ArrowUpIcon, AtSignIcon, ListPlusIcon, SquareIcon } from 'lucide-react';
import type { GestureRefData } from '~/agents/ui_message';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea
} from '~/components/ui/input-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip';
import { useVoiceInput } from '~/components/voice/use_voice_input';
import {
  VoiceMicButton,
  VoiceRecordingActions,
  VoiceRecordingArea,
  type VoiceFinish
} from '~/components/voice/VoiceControls';
import {
  focusFieldAt,
  insertTranscript,
  readSelection,
  type TextSelection
} from '~/lib/voice/insert_transcript';
import { GestureMentionMenu } from '../mentions/GestureMentionMenu';
import { GestureRefChips } from '../mentions/GestureRefChips';
import { useGestureMentions } from '../mentions/use_gesture_mentions';

export type ComposerMessage = { text: string; refs: GestureRefData[] };

export type ComposerHandle = {
  /** Put a message back in the field (a queued message being edited), after any draft. */
  restore: (message: ComposerMessage) => void;
};

/**
 * Message field: Enter sends, Shift+Enter adds a line, Stop while the agent replies.
 * With `canQueue`, sending while busy still goes through `onSend` (the chat queues it).
 * `@` mentions a gesture (any script), attaching it as context.
 * The mic records speech and transcribes it into the field at the caret it had when recording
 * started; ending the take with the mic just inserts it, with send (or Enter) it is sent too.
 */
export function ChatComposer({
  onSend,
  onStop,
  busy,
  placeholder = 'Message the agent…',
  toolbar,
  autoFocus,
  stopLabel = 'Stop',
  canQueue = false,
  mentions: mentionsEnabled = true,
  ref
}: {
  onSend: (message: ComposerMessage) => void;
  onStop?: () => void;
  busy: boolean;
  placeholder?: string;
  /** Left side of the bottom bar (e.g. the model picker). */
  toolbar?: ReactNode;
  autoFocus?: boolean;
  stopLabel?: string;
  canQueue?: boolean;
  /** `@` mentions of gestures (off in a focused chat, which has its one gesture) */
  mentions?: boolean;
  ref?: Ref<ComposerHandle>;
}) {
  const [text, setText] = useState('');
  const formRef = useRef<HTMLFormElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mentions = useGestureMentions({
    text,
    setText,
    textareaRef,
    enabled: mentionsEnabled
  });
  const canSend = text.trim().length > 0 && (!busy || canQueue);
  const queueing = busy && canQueue;

  /** Whether the message went out (the field is only cleared when it did). */
  const submitMessage = (messageText: string) => {
    if (messageText.length === 0 || (busy && !canQueue)) return false;
    onSend({ text: messageText, refs: mentions.refs });
    setText('');
    mentions.clear();
    return true;
  };

  // The caret when recording started: the take goes there, keeping whatever was typed around it.
  const voiceSelectionRef = useRef<TextSelection | null>(null);
  // Which button ended the take: the mic puts the text in the field, send sends it too.
  const [voiceFinish, setVoiceFinish] = useState<VoiceFinish>('insert');
  const voice = useVoiceInput({
    onTranscript: (spoken) => {
      const inserted = insertTranscript(text, spoken, voiceSelectionRef.current);
      if (voiceFinish === 'send' && submitMessage(inserted.text.trim())) return;
      setText(inserted.text);
      focusFieldAt(() => textareaRef.current, inserted.caret);
    }
  });
  const voiceActive = voice.status === 'recording' || voice.status === 'transcribing';
  const startVoice = () => {
    voiceSelectionRef.current = readSelection(textareaRef.current);
    // A take cut off by the time limit only fills the field.
    setVoiceFinish('insert');
    void voice.start();
  };
  const { status: voiceStatus, stop: stopVoice, cancel: cancelVoice } = voice;
  const finishVoice = useCallback(
    (finish: VoiceFinish) => {
      // Once transcribing, the take's ending is settled (like the disabled buttons).
      if (voiceStatus !== 'recording') return;
      setVoiceFinish(finish);
      stopVoice();
    },
    [voiceStatus, stopVoice]
  );

  // While recording: Enter stops and sends, Escape throws the take away.
  useEffect(() => {
    if (!voiceActive) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancelVoice();
      } else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        finishVoice('send');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [voiceActive, finishVoice, cancelVoice]);

  useImperativeHandle(ref, () => ({
    restore: (message) => {
      const draft = text.trim();
      setText(draft ? `${draft}\n${message.text}` : message.text);
      mentions.setRefs((prev) => [
        ...prev,
        ...message.refs.filter((item) => !prev.some((entry) => entry.id === item.id))
      ]);
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
  }));

  return (
    <form
      ref={formRef}
      className="w-full"
      onSubmit={(event) => {
        event.preventDefault();
        submitMessage(text.trim());
      }}
    >
      <InputGroup
        ref={groupRef}
        className="rounded-2xl shadow-sm"
        style={{ backgroundColor: 'var(--color-card)' }}
      >
        {mentions.refs.length > 0 ? (
          <InputGroupAddon align="block-start" className="cursor-default px-3 pt-2.5">
            <GestureRefChips refs={mentions.refs} onRemove={mentions.removeRef} />
          </InputGroupAddon>
        ) : null}
        {voiceActive ? (
          <VoiceRecordingArea
            status={voice.status}
            elapsed={voice.elapsed}
            maxSeconds={voice.maxSeconds}
            analyser={voice.analyser}
          />
        ) : null}
        <InputGroupTextarea
          ref={textareaRef}
          hidden={voiceActive}
          value={text}
          onChange={(event) => {
            setText(event.currentTarget.value);
            mentions.syncCaret(event.currentTarget);
          }}
          onSelect={(event) => mentions.syncCaret(event.currentTarget)}
          placeholder={placeholder}
          aria-label="Message"
          autoFocus={autoFocus}
          rows={3}
          style={{ fieldSizing: 'fixed' }}
          className="max-h-60 min-h-14 resize-none overflow-y-auto px-3.5 pt-3 text-base md:text-[15px]"
          {...mentions.textareaAria}
          onKeyDown={(event) => {
            if (mentions.handleKeyDown(event)) return;
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              formRef.current?.requestSubmit();
            }
          }}
        />
        <InputGroupAddon align="block-end" className="gap-1 px-2 pb-2">
          {toolbar}
          {voiceActive ? (
            <VoiceRecordingActions
              status={voice.status}
              finishing={voiceFinish}
              onCancel={voice.cancel}
              onFinish={finishVoice}
            />
          ) : (
            <VoiceMicButton status={voice.status} onStart={startVoice} className="ml-auto" />
          )}
          {voiceActive ? null : mentionsEnabled ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <InputGroupButton
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="rounded-full text-foreground/80 hover:text-foreground"
                    aria-label="Mention a gesture"
                    onClick={mentions.startMention}
                  />
                }
              >
                <AtSignIcon />
              </TooltipTrigger>
              <TooltipContent>Mention a gesture (@)</TooltipContent>
            </Tooltip>
          ) : null}
          {queueing && !voiceActive ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <InputGroupButton
                    type="submit"
                    variant="ghost"
                    size="icon-sm"
                    className="rounded-full disabled:opacity-50"
                    disabled={!canSend}
                    aria-label="Queue message"
                  />
                }
              >
                <ListPlusIcon />
              </TooltipTrigger>
              <TooltipContent>Queue — sends when the reply ends (Enter)</TooltipContent>
            </Tooltip>
          ) : null}
          {voiceActive ? null : busy && onStop ? (
            <InputGroupButton
              type="button"
              variant="outline"
              size="icon-sm"
              className="rounded-full"
              aria-label={stopLabel}
              title={stopLabel}
              onClick={onStop}
            >
              <SquareIcon className="size-3 fill-current" />
            </InputGroupButton>
          ) : (
            <InputGroupButton
              type="submit"
              variant="default"
              size="icon-sm"
              className="rounded-full transition-opacity duration-200 disabled:opacity-45"
              disabled={!canSend}
              aria-label="Send"
            >
              <ArrowUpIcon />
            </InputGroupButton>
          )}
        </InputGroupAddon>
      </InputGroup>
      <GestureMentionMenu anchor={groupRef} {...mentions.menu} />
    </form>
  );
}
