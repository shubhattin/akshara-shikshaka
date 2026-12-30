import { atom } from 'jotai';
import {
  revision_atom,
  saved_image_ids_atom,
  words_atom,
  type saved_word_image
} from './lesson_add_edit_state';

/**
 * Puts an image that the server saved to a word into the open editor, which keeps its unsaved edits
 * and saves on top of the lesson's new revision. Refused (false) when that is not the very next
 * revision: the lesson changed in other ways too, and the next save would silently undo those.
 */
export const take_saved_image_atom = atom(
  null,
  (get, set, { word_id, image, revision }: saved_word_image & { word_id: number }): boolean => {
    if (revision !== get(revision_atom) + 1) return false;
    set(revision_atom, revision);
    set(saved_image_ids_atom, (prev) => new Map(prev).set(word_id, image.id));
    set(words_atom, (prev) =>
      prev.map((word) => (word.id === word_id ? { ...word, image_id: image.id } : word))
    );
    return true;
  }
);
