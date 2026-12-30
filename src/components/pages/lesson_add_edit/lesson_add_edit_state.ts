import type { InferSelectModel } from 'drizzle-orm';
import type { text_lessons, text_lesson_words, image_assets, audio_assets } from '~/db/schema';
import { atom } from 'jotai';

export const lang_id_atom = atom<number>(0);
export const base_word_script_id_atom = atom<number>(0);
export const audio_id_optional_atom = atom<number | null | undefined>(undefined);
export const text_atom = atom<string>('');
export const words_atom = atom<text_lesson_word_type[]>([]);
export const text_key_atom = atom<string | null>(null);
/** `text_lessons.revision` the words were loaded or last saved at; not part of the edit history. */
export const revision_atom = atom<number>(1);
/** The image of each saved word (by `id`) at that revision, whatever was edited since. */
export const saved_image_ids_atom = atom<ReadonlyMap<number, number | null>>(new Map());

export type text_lesson_info_type = Omit<
  InferSelectModel<typeof text_lessons>,
  'created_at' | 'updated_at'
> & {
  category?: {
    id: number;
    name: string;
  } | null;
};
export type text_lesson_word_type = Omit<
  InferSelectModel<typeof text_lesson_words>,
  'id' | 'created_at' | 'updated_at' | 'text_lesson_id'
> & {
  /** Missing until the word is saved. */
  id?: number;
  /** Names the word within the editor: unlike `order` and `id`, never changes while it is open. */
  key: string;
};
/** A word as loaded, before the editor gives it a key. */
export type saved_text_lesson_word_type = Omit<text_lesson_word_type, 'id' | 'key'> & {
  id: number;
};

/** The loaded words with a key, and numbered by their place in the list as every edit does. */
export const withWordKeys = (words: saved_text_lesson_word_type[]): text_lesson_word_type[] =>
  words.map((word, idx) => ({ ...word, order: idx + 1, key: `saved-${word.id}` }));

export const savedImageIds = (
  words: readonly { id?: number; image_id: number | null }[]
): ReadonlyMap<number, number | null> =>
  new Map(words.flatMap(({ id, image_id }) => (id === undefined ? [] : [[id, image_id] as const])));

/**
 * The image to show for a word: the one picked in this editor, else the one loaded for it. None once
 * the editor's word has none, also when the server put one on the saved word meanwhile: saving would
 * take that off again, so it must not look as if it was there.
 */
export function shownImage<T extends { id: number }>(
  image_id: number | null,
  picked: T | null,
  loaded: T | null | undefined
): T | null {
  if (image_id === null) return null;
  return picked?.id === image_id ? picked : (loaded ?? null);
}

let new_word_count = 0;
export const newLessonWord = (order: number): text_lesson_word_type => ({
  key: `new-${++new_word_count}`,
  word: '',
  text_en: '',
  order,
  image_id: null,
  audio_id: null
});
export type image_type = Pick<
  InferSelectModel<typeof image_assets>,
  'id' | 'description' | 's3_key' | 'height' | 'width'
>;
export type audio_type = Pick<
  InferSelectModel<typeof audio_assets>,
  'id' | 'description' | 's3_key'
>;

/** An image the server saved to a word, which made `revision` of its lesson. */
export type saved_word_image = { image: image_type; revision: number };
