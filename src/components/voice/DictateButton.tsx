import { useEffect } from 'react';
import { CheckIcon, XIcon } from 'lucide-react';
import { Button } from '~/components/ui/button';
import { Spinner } from '~/components/ui/spinner';
import { cn } from '~/lib/utils';
import { formatDuration } from '~/lib/voice/wav';
import { useVoiceInput } from './use_voice_input';
import { VoiceMicButton } from './VoiceControls';

/** The field's text with a dictated take added after it. */
export const withDictation = (text: string, spoken: string) => {
  const draft = text.trimEnd();
  return draft ? `${draft} ${spoken}` : spoken;
};

/**
 * A mic for a plain text field (the chat composer has its own): speech is transcribed and handed
 * to `onText` to put in the field, never sent on its own — sending stays the admin's click.
 * While recording, Enter finishes the take and Escape drops it (caught before a dialog closes).
 */
export function DictateButton({
  onText,
  disabled = false,
  className
}: {
  onText: (spoken: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  const voice = useVoiceInput({ onTranscript: onText });
  const recording = voice.status === 'recording';
  const transcribing = voice.status === 'transcribing';
  const active = recording || transcribing;

  const { stop, cancel } = voice;
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') cancel();
      else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) stop();
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [active, stop, cancel]);

  if (!active) {
    return (
      <VoiceMicButton
        status={voice.status}
        onStart={() => void voice.start()}
        disabled={disabled}
        className={className}
      />
    );
  }
  return (
    <span
      role="status"
      aria-live="polite"
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full border border-border/70 bg-card py-0.5 pr-0.5 pl-2 text-xs text-muted-foreground',
        className
      )}
    >
      {transcribing ? (
        <>
          <Spinner className="size-3" />
          Transcribing…
        </>
      ) : (
        <>
          <span className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-red-500/70" />
            <span className="relative inline-flex size-2 rounded-full bg-red-500" />
          </span>
          <span className="font-mono tabular-nums">{formatDuration(voice.elapsed)}</span>
        </>
      )}
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        className="rounded-full"
        aria-label="Discard recording (Esc)"
        title="Discard (Esc)"
        onClick={cancel}
      >
        <XIcon />
      </Button>
      {recording ? (
        <Button
          type="button"
          size="icon-xs"
          variant="default"
          className="rounded-full"
          aria-label="Stop and insert text (Enter)"
          title="Stop and insert text (Enter)"
          onClick={stop}
        >
          <CheckIcon />
        </Button>
      ) : null}
    </span>
  );
}
