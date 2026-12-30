import type { FindWordsResponse } from '~/effect/dict';

const nfc = (text: string) => text.trim().normalize('NFC');

/**
 * What the dictionary has shown during one reply (candidates found before it, and every tool
 * call since), so a proposal can be checked against it. Kept on the server: never in a prompt.
 */
export type DictEvidence = {
  /** The dictionary answered at least once, even if it had no word to give */
  consulted: () => boolean;
  addCandidates: (response: Pick<FindWordsResponse, 'words'>) => void;
  /** Headwords and inflected forms a lookup or a declension gave */
  addForms: (forms: Iterable<string>) => void;
  /** The word is a form, stem or headword seen, or the plain nominative of a headword seen */
  has: (word: string) => boolean;
  /**
   * When the word is only the stem of a candidate that has nominatives: those nominatives (कमल →
   * कमलम्, कमलः). Null for a proper nominative (कथा) or an indeclinable (अत्र).
   */
  nominativesOfBareStem: (word: string) => string[] | null;
};

export function createDictEvidence(): DictEvidence {
  let consulted = false;
  const forms = new Set<string>();
  const nominatives = new Set<string>();
  /** By stem; empty for a stem any candidate gives as is (indeclinable, unknown gender) */
  const nominativesByStem = new Map<string, string[]>();

  return {
    consulted: () => consulted,
    addCandidates: ({ words }) => {
      consulted = true;
      for (const candidate of words) {
        const stem = nfc(candidate.stem);
        const own = candidate.nominatives.map(({ form }) => nfc(form));
        const known = nominativesByStem.get(stem);
        const usableAsIs = own.length === 0 || known?.length === 0;
        nominativesByStem.set(stem, usableAsIs ? [] : [...new Set([...(known ?? []), ...own])]);
        forms.add(stem);
        for (const form of own) {
          forms.add(form);
          nominatives.add(form);
        }
      }
    },
    addForms: (added) => {
      consulted = true;
      for (const form of added) forms.add(nfc(form));
    },
    has: (word) => {
      const form = nfc(word);
      // dictionaries list stems: अग्नि vouches for अग्निः, कमल for कमलम्
      return forms.has(form) || (/(ः|म्)$/.test(form) && forms.has(form.replace(/(ः|म्)$/, '')));
    },
    nominativesOfBareStem: (word) => {
      const form = nfc(word);
      const own = nominativesByStem.get(form) ?? [];
      return own.length > 0 && !nominatives.has(form) ? own : null;
    }
  };
}
