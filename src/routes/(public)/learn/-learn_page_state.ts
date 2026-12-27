import { atom } from 'jotai';
import { DISPLAYED_SCRIPT_IDS } from '~/state/font_scripts';
import { lang_list_obj, script_list_obj } from '~/state/lang_list';
import type { lesson_categories, text_lessons } from '~/db/schema';
import type { InferSelectModel } from 'drizzle-orm';
import { parseInteger } from '~/lib/parse_integer';

export type lesson_category_type = Omit<
  InferSelectModel<typeof lesson_categories>,
  'created_at' | 'updated_at' | 'lang_id'
>;
export type text_lesson_type = Pick<
  InferSelectModel<typeof text_lessons>,
  'id' | 'text' | 'order' | 'uuid'
>;

export const selected_language_id_atom = atom<number>(lang_list_obj['Sanskrit']);
export const selected_script_id_atom = atom<number>(script_list_obj['Devanagari']);

export const selected_category_id_atom = atom<number | null>(null);
export const selected_lesson_id_atom = atom<number | null>(null);

export const SAVED_COOKIES_KEY = {
  script_id: { key: 'saved_script_id' },
  category_id: { key: 'saved_category_id' },
  lesson_id: { key: 'saved_lesson_id' }
} as const;

export async function saveLearnPageCookies(key: keyof typeof SAVED_COOKIES_KEY, value: any) {
  const cookie = (await import('js-cookie')).default;
  cookie.set(SAVED_COOKIES_KEY[key].key, JSON.stringify(value), { expires: 365, path: '/' });
}

/** The id saved in a cookie, or null when it is missing or invalid. */
export function parseLearnPageCookie(
  key: keyof typeof SAVED_COOKIES_KEY,
  cookieValue: string | undefined
): number | null {
  if (!cookieValue) return null;
  let id: number | null;
  try {
    id = parseInteger(JSON.parse(cookieValue), 1) ?? null;
  } catch {
    return null;
  }
  if (key === 'script_id' && id !== null && !DISPLAYED_SCRIPT_IDS.includes(id)) {
    return script_list_obj['Devanagari'];
  }
  return id;
}
