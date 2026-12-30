import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref
} from 'react';
import { ArrowUpIcon, AtSignIcon, BookTextIcon, ListPlusIcon, SquareIcon } from 'lucide-react';
import { toast } from 'sonner';
import { validateMessageImages } from '~/agents/image_attachments';
import { lessonMentionToken, MAX_LESSON_REFS } from '~/agents/lesson_refs';
import { validateMessageAttachments } from '~/agents/text_attachments';
import type { GestureRefData, LessonRefData } from '~/agents/ui_message';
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
import { AttachFileButton, FileDropOverlay } from '../attachments/AttachFileControls';
import { ImageAttachmentChips } from '../attachments/ImageAttachmentChips';
import { TextAttachmentChips } from '../attachments/TextAttachmentChips';
import {
  composerImageSrc,
  useImageAttachments,
  type ImageAttachments
} from '../attachments/use_image_attachments';
import { useTextAttachments, type TextAttachments } from '../attachments/use_text_attachments';
import { GestureMentionMenu } from '../mentions/GestureMentionMenu';
import { GestureRefChips } from '../mentions/GestureRefChips';
import { LessonMentionPopup } from '../mentions/LessonMentionPopup';
import { LessonRefChips } from '../mentions/LessonRefChips';
import { useGestureMentions } from '../mentions/use_gesture_mentions';
import { useLessonMentions } from '../mentions/use_lesson_mentions';
import {
  mentionsGestures,
  mentionsLessons,
  type ComposerMentions,
  type ComposerMessage
} from './composer_message';

export type ComposerHandle = {
  /** Put a message back in the field (a queued message being edited), after any draft. */
  restore: (message: ComposerMessage) => void;
};

/** What the message carries besides its text: mentions, attached files and images. */
function ComposerChips({
  refs,
  onRemoveRef,
  lessons,
  onRemoveLesson,
  attach,
  images
}: {
  refs: GestureRefData[];
  onRemoveRef: (ref: GestureRefData) => void;
  lessons: LessonRefData[];
  onRemoveLesson: (ref: LessonRefData) => void;
  attach: TextAttachments;
  images: ImageAttachments;
}) {
  const count = refs.length + lessons.length + attach.attachments.length + images.images.length;
  if (count === 0) return null;
  return (
    <InputGroupAddon align="block-start" className="cursor-default flex-wrap gap-1.5 px-3 pt-2.5">
      <GestureRefChips refs={refs} onRemove={onRemoveRef} />
      <LessonRefChips refs={lessons} onRemove={onRemoveLesson} />
      <ImageAttachmentChips
        images={images.images.map((image) => ({ ...image, src: composerImageSrc(image) }))}
        onRemove={images.remove}
        onRetry={images.retry}
      />
      <TextAttachmentChips
        attachments={attach.attachments}
        onRemove={attach.remove}
        onUnwrap={attach.unwrap}
      />
    </InputGroupAddon>
  );
}

/** Text or attachments to send, with no file still being read and no image still uploading. */
const hasSomethingToSend = (text: string, attach: TextAttachments, images: ImageAttachments) =>
  !images.uploading && (attach.canSend(text) || (!attach.reading && images.images.length > 0));

/**
 * The message as it would go out right now, or why it can't (`error` null: nothing to say, e.g.
 * an empty field or a file still being read). Attachments are read from the latest state, so a
 * send from an earlier render's callback (voice) sees them too.
 */
function composeMessage(input: {
  text: string;
  refs: GestureRefData[];
  lessons: LessonRefData[];
  attach: TextAttachments;
  images: ImageAttachments;
  priorAttachmentChars?: number;
  priorImageCount?: number;
}): { ok: true; message: ComposerMessage } | { ok: false; error: string | null } {
  const { text, attach, images } = input;
  if (attach.reading || images.pending()) return { ok: false, error: null };
  if (images.failed().length > 0) {
    return { ok: false, error: 'An image failed to upload: retry or remove it first.' };
  }
  const attachments = attach.current();
  const uploaded = images.current();
  if (text.length === 0 && attachments.length === 0 && uploaded.length === 0) {
    return { ok: false, error: null };
  }
  const error =
    validateMessageAttachments(attachments, input.priorAttachmentChars) ??
    validateMessageImages(uploaded, input.priorImageCount);
  if (error) return { ok: false, error };
  const { refs, lessons } = input;
  return { ok: true, message: { text, refs, lessons, attachments, images: uploaded } };
}

/** A round toolbar button that starts a mention. */
function MentionButton({
  label,
  hint,
  disabled,
  onClick,
  children
}: {
  label: string;
  hint: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <InputGroupButton
            type="button"
            variant="ghost"
            size="icon-sm"
            className="rounded-full text-foreground/80 hover:text-foreground"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  );
}

/** The toolbar's mention buttons; `@` types the first of them. */
function MentionButtons({
  kinds,
  lessonsFull,
  onGesture,
  onLesson
}: {
  kinds: ComposerMentions;
  /** The message mentions as many lessons as it may */
  lessonsFull: boolean;
  onGesture: () => void;
  onLesson: () => void;
}) {
  const lessonHint = kinds === 'all' ? 'Mention a lesson' : 'Mention a lesson (@)';
  return (
    <>
      {mentionsGestures(kinds) ? (
        <MentionButton label="Mention a gesture" hint="Mention a gesture (@)" onClick={onGesture}>
          <AtSignIcon />
        </MentionButton>
      ) : null}
      {mentionsLessons(kinds) ? (
        <MentionButton
          label="Mention a lesson"
          hint={lessonsFull ? `Up to ${MAX_LESSON_REFS} lessons per message` : lessonHint}
          disabled={lessonsFull}
          onClick={onLesson}
        >
          <BookTextIcon />
        </MentionButton>
      ) : null}
    </>
  );
}

/**
 * Message field: Enter sends, Shift+Enter adds a line, Stop while the agent replies.
 * With `canQueue`, sending while busy still goes through `onSend` (the chat queues it).
 * `@` mentions a gesture (any script) or, in the Word Creator, a lesson, attaching it as context.
 * Text files and images attach with the paperclip, by drag-and-drop or by pasting them (a pasted
 * screenshot too); pasting more than `LARGE_PASTE_THRESHOLD` characters of text attaches it as a
 * file too (it can be put back). Images are resized and uploaded right away; sending waits.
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
  mentions: mentionKinds = 'gestures',
  attachments: attachmentsEnabled = true,
  priorAttachmentChars,
  priorImageCount,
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
  /** What can be mentioned (nothing in a focused chat, which has its one gesture or lesson) */
  mentions?: ComposerMentions;
  /** Text file and image attachments (paperclip, drag-and-drop, file and large-text paste) */
  attachments?: boolean;
  /** Attached text the chat already carries (and its queue): counts towards the chat-wide cap */
  priorAttachmentChars?: number;
  /** Images the chat already carries (and its queue): count towards the chat-wide cap */
  priorImageCount?: number;
  ref?: Ref<ComposerHandle>;
}) {
  const [text, setText] = useState('');
  const formRef = useRef<HTMLFormElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const lessons = useLessonMentions({
    text,
    setText,
    textareaRef,
    enabled: mentionsLessons(mentionKinds),
    onAtSign: !mentionsGestures(mentionKinds)
  });
  const mentions = useGestureMentions({
    text,
    setText,
    textareaRef,
    enabled: mentionsGestures(mentionKinds),
    otherTokens: lessons.refs.map(lessonMentionToken)
  });
  const images = useImageAttachments({ enabled: attachmentsEnabled, priorCount: priorImageCount });
  const attach = useTextAttachments({
    enabled: attachmentsEnabled,
    text,
    setText,
    textareaRef,
    images
  });
  const canSend = hasSomethingToSend(text, attach, images) && (!busy || canQueue);
  const queueing = busy && canQueue;

  /** Whether the message went out (the field is only cleared when it did). */
  const submitMessage = (messageText: string) => {
    if (busy && !canQueue) return false;
    const composed = composeMessage({
      text: messageText,
      refs: mentions.refs,
      lessons: lessons.refs,
      attach,
      images,
      priorAttachmentChars,
      priorImageCount
    });
    if (!composed.ok) {
      if (composed.error) toast.error(composed.error);
      return false;
    }
    onSend(composed.message);
    setText('');
    attach.clear();
    images.clear();
    mentions.clear();
    lessons.clear();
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
      lessons.setRefs((prev) => [
        ...prev,
        ...message.lessons.filter((item) => !prev.some((entry) => entry.id === item.id))
      ]);
      attach.add(message.attachments);
      images.add(message.images);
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
        data-dragging={attach.dragging}
        className="rounded-2xl shadow-sm transition-colors data-[dragging=true]:border-primary data-[dragging=true]:ring-2 data-[dragging=true]:ring-primary/30"
        style={{ backgroundColor: 'var(--color-card)' }}
        {...attach.dropZone}
      >
        <FileDropOverlay show={attach.dragging} images={attach.acceptsImages} />
        <ComposerChips
          refs={mentions.refs}
          onRemoveRef={mentions.removeRef}
          lessons={lessons.refs}
          onRemoveLesson={lessons.removeRef}
          attach={attach}
          images={images}
        />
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
            lessons.onTyped(event.currentTarget.value, event.currentTarget.selectionStart);
            setText(event.currentTarget.value);
            mentions.syncCaret(event.currentTarget);
          }}
          onSelect={(event) => mentions.syncCaret(event.currentTarget)}
          onPaste={attach.onPaste}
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
          {voiceActive ? null : <AttachFileButton attach={attach} />}
          {voiceActive ? null : (
            <MentionButtons
              kinds={mentionKinds}
              lessonsFull={lessons.atLimit}
              onGesture={mentions.startMention}
              onLesson={lessons.startMention}
            />
          )}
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
      <LessonMentionPopup anchor={groupRef} textareaRef={textareaRef} {...lessons.picker} />
    </form>
  );
}
