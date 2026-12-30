import { createStore } from 'jotai';
import { describe, expect, it } from 'vitest';
import {
  revision_atom,
  saved_image_ids_atom,
  savedImageIds,
  shownImage,
  withWordKeys,
  words_atom,
  type image_type
} from './lesson_add_edit_state';
import { take_saved_image_atom } from './take_saved_image';

const image: image_type = { id: 9, s3_key: 'a.webp', description: '', width: 512, height: 512 };
const saved = [
  { id: 1, word: 'गजः', text_en: 'Elephant', order: 1, image_id: null, audio_id: null },
  { id: 2, word: 'गौः', text_en: 'Cow', order: 2, image_id: 5, audio_id: null }
];

function editor() {
  const store = createStore();
  store.set(revision_atom, 3);
  store.set(saved_image_ids_atom, savedImageIds(saved));
  // an edit not saved yet
  store.set(
    words_atom,
    withWordKeys(saved).map((word) => (word.id === 2 ? { ...word, text_en: 'Ox' } : word))
  );
  return store;
}

describe('an image saved on the server', () => {
  it('goes into the editor beside unsaved edits, at the new revision', () => {
    const store = editor();
    expect(store.set(take_saved_image_atom, { word_id: 1, image, revision: 4 })).toBe(true);
    expect(store.get(revision_atom)).toBe(4);
    expect(store.get(words_atom)).toMatchObject([
      { id: 1, image_id: 9 },
      { id: 2, image_id: 5, text_en: 'Ox' }
    ]);
    expect(store.get(saved_image_ids_atom)).toEqual(
      new Map([
        [1, 9],
        [2, 5]
      ])
    );
  });

  it('is refused when the lesson changed in other ways too, so a save still conflicts', () => {
    const store = editor();
    expect(store.set(take_saved_image_atom, { word_id: 1, image, revision: 5 })).toBe(false);
    expect(store.get(revision_atom)).toBe(3);
    expect(store.get(words_atom)[0]?.image_id).toBeNull();
  });
});

describe('shownImage', () => {
  it('shows what a save would keep', () => {
    const picked = { id: 9 };
    const loaded = { id: 5 };
    expect(shownImage(9, picked, loaded)).toBe(picked);
    expect(shownImage(5, picked, loaded)).toBe(loaded);
    expect(shownImage(5, null, undefined)).toBeNull();
    // saved to the word in the background: not in the editor yet
    expect(shownImage(null, null, loaded)).toBeNull();
  });
});
