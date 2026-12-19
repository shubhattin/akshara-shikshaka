import { MonitorIcon, MoonIcon, SunIcon } from 'lucide-react';
import { useResolvedTheme } from '~/components/theme-provider';
import { useStoredValue } from '~/hooks/use_stored_value';
import { cn } from '~/lib/utils';
import type { StrokeThemeName } from '~/tools/stroke_data/stroke_colors';

const CANVAS_THEME_KEY = 'gesture_editor_canvas_theme';

const CANVAS_THEME_OPTIONS = [
  { value: 'system', label: 'System', Icon: MonitorIcon },
  { value: 'light', label: 'Light', Icon: SunIcon },
  { value: 'dark', label: 'Dark', Icon: MoonIcon }
] as const;

type CanvasThemeChoice = (typeof CANVAS_THEME_OPTIONS)[number]['value'];

const isCanvasThemeChoice = (value: string | null): value is CanvasThemeChoice =>
  CANVAS_THEME_OPTIONS.some((option) => option.value === value);

/** The editor canvas's theme choice (remembered per browser); `system` follows the app theme. */
function useCanvasThemeChoice() {
  const [stored, store] = useStoredValue(CANVAS_THEME_KEY);
  const choice: CanvasThemeChoice = isCanvasThemeChoice(stored) ? stored : 'system';
  return [choice, store] as const;
}

/** The theme the editor canvas draws in: the glyph, background and stroke palette. */
export function useCanvasTheme(): StrokeThemeName {
  const [choice] = useCanvasThemeChoice();
  const appTheme = useResolvedTheme();
  return choice === 'system' ? appTheme : choice;
}

/** System / Light / Dark switch for the editor canvas. */
export function CanvasThemeToggle({ className }: { className?: string }) {
  const [choice, setChoice] = useCanvasThemeChoice();
  return (
    <div
      role="radiogroup"
      aria-label="Canvas theme"
      className={cn('inline-flex items-center gap-0.5 rounded-md border p-0.5', className)}
    >
      {CANVAS_THEME_OPTIONS.map(({ value, label, Icon }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={choice === value}
          title={`Canvas: ${label}`}
          onClick={() => setChoice(value)}
          className={cn(
            'inline-flex items-center gap-1 rounded-sm px-2 py-1 text-xs transition-colors',
            choice === value
              ? 'bg-accent font-medium text-foreground'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          <Icon className="size-3.5" />
          {label}
        </button>
      ))}
    </div>
  );
}
