import { useEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import {
  clearTypingContextOnKeyDown,
  createTypingContext,
  handleTypingBeforeInputEvent
} from 'lipilekhika/typing';
import { SearchIcon, XIcon } from 'lucide-react';
import { Button } from '~/components/ui/button';
import { Input } from '~/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '~/components/ui/select';
import { useStoredValue } from '~/hooks/use_stored_value';
import { cn } from '~/lib/utils';
import { FONT_SCRIPTS } from '~/state/font_list';
import type { script_list_type } from '~/state/lang_list';

/**
 * A search box that can type in an Indic script with Lipi Lekhika: a toggle (Alt+X or Alt+C
 * while typing, as in Lipi Lekhika) and the script to type in, both remembered per browser.
 * Off, it is a plain search box.
 */

const isScript = (value: string | null): value is script_list_type =>
  FONT_SCRIPTS.some((script) => script === value);

/** Alt+X / Alt+C, by key position so other keyboard layouts and macOS's Option work too. */
const isToggleShortcut = (event: KeyboardEvent) =>
  event.altKey &&
  !event.ctrlKey &&
  !event.metaKey &&
  (event.code === 'KeyX' ||
    event.code === 'KeyC' ||
    event.key.toLowerCase() === 'x' ||
    event.key.toLowerCase() === 'c');

/** Typing on/off and its script, stored under `storageKey`. */
export function useLipiTyping(storageKey: string, defaultScript: script_list_type = 'Devanagari') {
  const [storedOn, storeOn] = useStoredValue(`${storageKey}_typing`);
  const [storedScript, storeScript] = useStoredValue(`${storageKey}_typing_script`);
  return {
    enabled: storedOn === 'on',
    setEnabled: (on: boolean) => storeOn(on ? 'on' : 'off'),
    script: isScript(storedScript) ? storedScript : defaultScript,
    setScript: (script: script_list_type) => storeScript(script)
  };
}

export type LipiTyping = ReturnType<typeof useLipiTyping>;

export function LipiSearchInput({
  value,
  onChange,
  typing,
  placeholder,
  className
}: {
  value: string;
  onChange: (value: string) => void;
  typing: LipiTyping;
  placeholder?: string;
  className?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const ctx = useMemo(() => createTypingContext(typing.script), [typing.script]);
  useEffect(() => {
    void ctx.ready;
  }, [ctx]);

  const toggle = () => {
    ctx.clearContext();
    typing.setEnabled(!typing.enabled);
  };

  return (
    <div className={cn('flex min-w-0 items-center gap-1.5', className)}>
      <div className="relative min-w-0 flex-1">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={inputRef}
          type="search"
          value={value}
          placeholder={placeholder}
          aria-label={placeholder ?? 'Search'}
          onChange={(event) => onChange(event.currentTarget.value)}
          onBeforeInput={(event) =>
            void handleTypingBeforeInputEvent(ctx, event, onChange, typing.enabled)
          }
          onBlur={() => ctx.clearContext()}
          onKeyDown={(event) => {
            if (isToggleShortcut(event)) {
              event.preventDefault();
              toggle();
              return;
            }
            if (event.key === 'Escape' && value) {
              event.preventDefault();
              onChange('');
              return;
            }
            clearTypingContextOnKeyDown(event, ctx);
          }}
          className="h-8 pr-8 pl-8 [&::-webkit-search-cancel-button]:hidden"
        />
        {value ? (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Clear search"
            className="absolute top-1/2 right-1 -translate-y-1/2"
            onClick={() => {
              onChange('');
              inputRef.current?.focus();
            }}
          >
            <XIcon />
          </Button>
        ) : null}
      </div>
      <Button
        size="sm"
        variant={typing.enabled ? 'secondary' : 'outline'}
        aria-pressed={typing.enabled}
        title={`Type in ${typing.script} with Lipi Lekhika (Alt+X)`}
        onClick={() => {
          toggle();
          inputRef.current?.focus();
        }}
        className={cn('w-9 px-0 text-base', typing.enabled && 'ring-1 ring-primary/50')}
      >
        {typing.enabled ? 'अ' : 'A'}
      </Button>
      {typing.enabled ? (
        <Select
          items={FONT_SCRIPTS.map((script) => ({ label: script, value: script }))}
          value={typing.script}
          onValueChange={(next) => {
            if (!isScript(next)) return;
            ctx.clearContext();
            typing.setScript(next);
            inputRef.current?.focus();
          }}
        >
          <SelectTrigger size="sm" aria-label="Typing script" className="w-32">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {FONT_SCRIPTS.map((script) => (
              <SelectItem key={script} value={script}>
                {script}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
    </div>
  );
}
