'use client';

import { preloadScriptData } from 'lipilekhika';
import { Avatar, AvatarFallback } from '~/components/ui/avatar';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '~/components/ui/select';
import { getScriptFontClass } from '~/components/fonts';
import { DISPLAYED_SCRIPTS, FONT_SCRIPTS } from '~/state/font_list';
import { script_list_obj, type script_list_type } from '~/state/lang_list';
import { cn } from '~/lib/utils';

type FontScript = (typeof FONT_SCRIPTS)[number];

/** The first vowel of each script, shown as its avatar */
export const SCRIPT_AVATAR_MAP = {
  Devanagari: 'अ',
  Telugu: 'అ',
  Kannada: 'ಅ',
  Odia: 'ଅ',
  Malayalam: 'അ',
  Bengali: 'অ',
  Gujarati: 'અ'
} satisfies Record<FontScript, string>;

const ScriptAvatar = ({ script, className }: { script: FontScript; className?: string }) => (
  <Avatar className={cn('size-7 shrink-0', className)}>
    <AvatarFallback
      className={cn(
        'flex items-center justify-center bg-indigo-100 text-base font-semibold text-indigo-700 dark:bg-indigo-400/15 dark:text-indigo-300',
        getScriptFontClass(script)
      )}
    >
      {SCRIPT_AVATAR_MAP[script]}
    </AvatarFallback>
  </Avatar>
);

// SAFETY: enum lookup validated - every FONT_SCRIPTS entry is a key of script_list_obj.
const scriptIdOf = (script: FontScript) => script_list_obj[script as script_list_type];

// only the scripts that are ready for learners
const SCRIPT_ITEMS = DISPLAYED_SCRIPTS.map((script) => ({
  label: script,
  value: String(scriptIdOf(script))
}));

const prefetched = new Set<FontScript>();
const prefetchScript = (script: FontScript) => {
  if (prefetched.has(script)) return;
  prefetched.add(script);
  void preloadScriptData(script).catch(() => {
    prefetched.delete(script);
  });
};

type Props = {
  scriptId: number;
  onScriptChange: (scriptId: number) => void;
  align?: 'start' | 'center' | 'end';
  className?: string;
};

/** Krida-style pill selector for choosing the display script, with each script's अ as its avatar */
export const ScriptSelector = ({
  scriptId: value,
  onScriptChange,
  align = 'start',
  className
}: Props) => {
  const current =
    DISPLAYED_SCRIPTS.find((script) => scriptIdOf(script) === value) ?? DISPLAYED_SCRIPTS[0];
  return (
    <Select
      items={SCRIPT_ITEMS}
      value={String(scriptIdOf(current))}
      onValueChange={(val) => {
        if (!val) return;
        const id = Number(val);
        if (Number.isFinite(id)) onScriptChange(id);
      }}
    >
      <SelectTrigger
        aria-label="Script"
        title="Choose script"
        className={cn(
          'h-10 min-w-40 gap-2 rounded-full border-indigo-200/85 bg-white pr-3 pl-1.5 text-sm font-semibold shadow-2xs transition-colors hover:border-indigo-400/75 hover:bg-indigo-50/40 dark:border-border/70 dark:bg-background/90 dark:hover:border-indigo-500/50 dark:hover:bg-background',
          className
        )}
        onPointerEnter={() => prefetchScript(current)}
        onFocus={() => prefetchScript(current)}
      >
        <ScriptAvatar script={current} />
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false} align={align} className="max-h-96 w-56">
        {DISPLAYED_SCRIPTS.map((script) => (
          <SelectItem
            key={script}
            value={String(scriptIdOf(script))}
            onPointerEnter={() => prefetchScript(script)}
            onFocus={() => prefetchScript(script)}
            className="gap-2.5 py-2 font-medium"
          >
            <ScriptAvatar script={script} className="size-6.5" />
            {script}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
};
