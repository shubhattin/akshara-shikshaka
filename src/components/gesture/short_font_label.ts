import { SCRIPT_FONT_LISTS } from '~/state/font_families';
import { fontLabel } from '~/state/font_scripts';

const SCRIPT_SUFFIXES = Object.keys(SCRIPT_FONT_LISTS).map((script) => ` ${script}`);

/**
 * A font's name without its script, for places that already show the script:
 * `Noto_Sans_Odia` → `Noto Sans`.
 */
export function shortFontLabel(font: string) {
  const label = fontLabel(font);
  const suffix = SCRIPT_SUFFIXES.find((s) => label.endsWith(s));
  return suffix ? label.slice(0, -suffix.length) : label;
}
