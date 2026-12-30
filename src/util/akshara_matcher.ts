/**
 * Splits a word of a Brahmic script into orthographic akṣaras (a consonant cluster with its vowel
 * sign and marks) and finds the ones a lesson teaches. Pure: runs in the browser and on the server.
 *
 * Words are compared in NFC, so every index and cluster returned is of the NFC form.
 */

const ZWNJ = '\u200c';
const ZWJ = '\u200d';

/** Viramas that join the consonants around them into one conjunct. */
const JOINING_VIRAMAS = new Set(
  [
    0x094d, 0x09cd, 0x0a4d, 0x0acd, 0x0b4d, 0x0c4d, 0x0ccd, 0x0d4d, 0x1b44, 0xa9c0, 0x11046,
    0x110b9, 0x111c0, 0x11235, 0x112ea, 0x1134d, 0x11442, 0x114c2, 0x115bf, 0x1163f, 0x116b6,
    0x119e0, 0x11c3f
  ].map((code) => String.fromCodePoint(code))
);
const TAMIL_VIRAMA = '\u0bcd';
const SINHALA_VIRAMA = '\u0dca';
/** Tamil stacks nothing but these: க்ஷ, ஶ்ரீ, ஸ்ரீ. */
const TAMIL_CONJUNCT_STARTS = new Set(['கஷ', 'ஶர', 'ஸர']);
const isVirama = (char: string) =>
  JOINING_VIRAMAS.has(char) || char === TAMIL_VIRAMA || char === SINHALA_VIRAMA;

/** Letters written on their own that carry no vowel: avagrahas, ৎ and the Malayalam chillus. */
const VOWELLESS_LETTER =
  /[\u093d\u09bd\u0abd\u0b3d\u0c3d\u0cbd\u0d3d\u09ce\u0d54-\u0d56\u0d7a-\u0d7f]/;
/** Signs that follow a letter though Unicode does not call them marks: ஃ and Tamil's க² க³ க⁴. */
const TAMIL_TRAILING_SIGN = /[\u0b83\u00b2\u00b3\u2074]/;

/**
 * The blocks from Devanagari to Malayalam put the same letter at the same offset, so one table
 * reads them all. Null for other characters.
 */
const indicOffset = (char: string): number | null => {
  const code = char.codePointAt(0) ?? 0;
  return code >= 0x0900 && code <= 0x0d7f ? code & 0x7f : null;
};
const NUKTA = 0x3c;
const isIndependentVowel = (char: string) => {
  const offset = indicOffset(char);
  return offset !== null && ((offset >= 0x04 && offset <= 0x14) || [0x60, 0x61].includes(offset));
};
/** Candrabindu, anusvāra, visarga: they close the syllable and leave its letter as it is. */
const isModifier = (char: string) => {
  const offset = indicOffset(char);
  return offset !== null && offset <= 0x03 && /\p{M}/u.test(char);
};
/** Vedic accents: how a syllable is sung, not which one it is. */
const isAccent = (char: string) => /[\u0951-\u0954\u1cd0-\u1cf9\ua8e0-\ua8f1]/.test(char);

const joinsNext = (cluster: readonly string[], next: string): boolean => {
  const hasJoiner = cluster.at(-1) === ZWJ;
  const letters = cluster.filter((char) => char !== ZWJ);
  const last = letters.at(-1) ?? '';
  if (!/\p{L}/u.test(next) || isIndependentVowel(next)) return false;
  if (last === TAMIL_VIRAMA) return TAMIL_CONJUNCT_STARTS.has(`${letters.at(-2) ?? ''}${next}`);
  if (last === SINHALA_VIRAMA) return hasJoiner;
  return JOINING_VIRAMAS.has(last);
};

/**
 * The akṣaras of a word, in order: `पञ्चमः` → `प`, `ञ्च`, `मः`. A final consonant without a vowel is
 * one of its own (`कमलम्` → `क`, `म`, `ल`, `म्`), and so is every other character (hyphen, space).
 * Joined, they give the word back (in NFC). None can be split without breaking its shape.
 */
export function segmentAksharas(word: string): string[] {
  const clusters: string[][] = [];
  for (const char of word.normalize('NFC')) {
    const cluster = clusters.at(-1);
    const attaches =
      cluster !== undefined &&
      (/\p{M}/u.test(char) ||
        char === ZWJ ||
        char === ZWNJ ||
        TAMIL_TRAILING_SIGN.test(char) ||
        joinsNext(cluster, char));
    if (attaches) cluster.push(char);
    else clusters.push([char]);
  }
  return clusters.map((chars) => chars.join(''));
}

/**
 * Syllables as written: the akṣaras that carry a vowel, so not a final consonant (`खम्` is 1), an
 * avagraha or punctuation. Letters of alphabets (Latin) are not counted.
 */
export function countSyllables(word: string): number {
  return segmentAksharas(word).filter((cluster) => {
    const chars = [...cluster].filter((char) => char !== ZWJ && char !== ZWNJ && !isAccent(char));
    const [first = ''] = chars;
    return (
      /\p{L}/u.test(first) &&
      !/\p{Script=Latin}/u.test(first) &&
      !VOWELLESS_LETTER.test(first) &&
      !isVirama(chars.at(-1) ?? '')
    );
  }).length;
}

type AksharaParts = {
  /** Its letters, nuktas included: the consonants of a conjunct, or one independent vowel. */
  letters: string[];
  /** Vowel sign, empty for the inherent `a` (or none, see `dead`). */
  vowelSign: string;
  /** Candrabindu, anusvāra, visarga. */
  modifiers: string;
  /** Ends in a virama: a consonant without a vowel. */
  dead: boolean;
};

const partsOf = (cluster: string): AksharaParts => {
  const parts: AksharaParts = { letters: [], vowelSign: '', modifiers: '', dead: false };
  for (const char of cluster) {
    if (char === ZWJ || char === ZWNJ || isAccent(char)) continue;
    if (isVirama(char)) parts.dead = true;
    else if (isModifier(char)) parts.modifiers += char;
    else if (indicOffset(char) === NUKTA) parts.letters.push(`${parts.letters.pop() ?? ''}${char}`);
    else if (/\p{M}/u.test(char)) parts.vowelSign += char;
    else {
      parts.letters.push(char);
      parts.dead = false;
    }
  }
  return parts;
};

const sameLetter = (a: AksharaParts, b: AksharaParts) =>
  a.letters.join() === b.letters.join() && a.vowelSign === b.vowelSign && a.dead === b.dead;

/** ङ ञ ण ळ: hardly any word starts with one or has one bare, so they are taught inside conjuncts. */
const CONJUNCT_LETTER_OFFSETS = [0x19, 0x1e, 0x23, 0x33];
const JA = 0x1c;
const NYA = 0x1e;

/** Does the akṣara contain the lesson's consonants, with its vowel sign / virama if it has one? */
const containsLetters = (akshara: AksharaParts, lesson: AksharaParts): boolean => {
  const size = lesson.letters.length;
  return akshara.letters.some((letter, start) => {
    const end = start + size;
    if (akshara.letters.slice(start, end).join() !== lesson.letters.join()) return false;
    // ज्ञ is a letter of its own, not a ञ
    const previous = akshara.letters[start - 1];
    if (size === 1 && indicOffset(letter) === NYA && previous && indicOffset(previous) === JA) {
      return false;
    }
    const isLast = end === akshara.letters.length;
    if (lesson.dead) return !isLast || akshara.dead;
    if (lesson.vowelSign) return isLast && akshara.vowelSign === lesson.vowelSign;
    return true;
  });
};

/** ॠ ऌ ॡ → ॄ ॢ ॣ, by offset: no everyday word starts with these vowels. */
const RARE_VOWEL_SIGN_OFFSETS = new Map([
  [0x60, 0x44],
  [0x0c, 0x62],
  [0x61, 0x63]
]);
const A = 0x05;

/**
 * For letters that words do not start with, the akṣara that shows the same sound: `अं` / `अः` in an
 * inherent `a` with that mark (`शंकरः`, `रामः`), `ऌ` in its vowel sign (`कॢप्तः`).
 */
const showsSound = (akshara: AksharaParts, lesson: AksharaParts): boolean => {
  const [letter] = lesson.letters;
  if (lesson.letters.length !== 1 || !letter || lesson.vowelSign || lesson.dead) return false;
  const [first] = akshara.letters;
  if (!first || isIndependentVowel(first) || akshara.dead) return false;
  const offset = indicOffset(letter);
  if (offset === A && lesson.modifiers) {
    return akshara.vowelSign === '' && akshara.modifiers === lesson.modifiers;
  }
  const signOffset = offset === null ? undefined : RARE_VOWEL_SIGN_OFFSETS.get(offset);
  return (
    signOffset !== undefined &&
    [...akshara.vowelSign].some((sign) => indicOffset(sign) === signOffset) &&
    (lesson.modifiers === '' || akshara.modifiers === lesson.modifiers)
  );
};

export type AksharaMatch = {
  matched: boolean;
  /** `prefix`: the word starts with the lesson's akṣara. */
  position: 'prefix' | 'contains' | null;
  /** Every matching akṣara, as indices into `clusters`. */
  matchedIndices: number[];
  /** `segmentAksharas(word)` */
  clusters: string[];
};

/**
 * The akṣaras of `word` that show the akṣara a lesson teaches. Both must be in the same script.
 *
 * Without `allowConjunct` the whole akṣara must be the lesson's: `क` is in `कमलम्`, not in `काकः`
 * (`का`) or `क्त`. Anusvāra and visarga are part of a lesson that has one (`कः` is only `कः`); a
 * lesson without prefers akṣaras without, and takes one with a mark only when the word has no
 * other (`इ` in `इंद्रधनुः`, `क` in `एकः`): the letter is written the same.
 *
 * With `allowConjunct` any akṣara containing the lesson's consonant counts, as a whole: `ङ` is in
 * the `ङ्गा` of `गङ्गा`. This is the default for ङ ञ ण ळ and for a lesson ending in a virama, which
 * needs the consonant without its vowel (`म्` is the last akṣara of `कमलम्`, not its second).
 */
const defaultAllowConjunct = (lesson: AksharaParts, letter: string): boolean => {
  if (lesson.dead) return true;
  if (lesson.vowelSign || lesson.modifiers) return false;
  // ङ ञ ण ळ are taught inside conjuncts; multi-consonant bare conjunct lessons (क्ष, ज्ञ, त्र, श्र)
  // allow vowel signs on that conjunct (क्षीरम्, ज्ञानम्, त्रिशूलम्, श्रीः).
  return lesson.letters.length > 1 || CONJUNCT_LETTER_OFFSETS.includes(indicOffset(letter) ?? -1);
};

export function matchLessonAkshara(
  word: string,
  lessonText: string,
  options: { allowConjunct?: boolean } = {}
): AksharaMatch {
  const clusters = segmentAksharas(word);
  const lessonClusters = segmentAksharas(lessonText.trim());
  const [lessonCluster] = lessonClusters;
  const none: AksharaMatch = { matched: false, position: null, matchedIndices: [], clusters };
  // a lesson teaches one akṣara; anything longer has no single akṣara to match
  if (!lessonCluster || lessonClusters.length > 1) return none;

  const lesson = partsOf(lessonCluster);
  const [letter] = lesson.letters;
  if (!letter) return none;
  const allowConjunct = options.allowConjunct ?? defaultAllowConjunct(lesson, letter);

  const aksharas = clusters.map(partsOf);
  const indicesOf = (test: (akshara: AksharaParts) => boolean) =>
    aksharas.flatMap((akshara, idx) => (test(akshara) ? [idx] : []));
  const found = (matchedIndices: number[], position?: 'contains'): AksharaMatch => ({
    matched: true,
    position: position ?? (matchedIndices[0] === 0 ? 'prefix' : 'contains'),
    matchedIndices,
    clusters
  });

  if (allowConjunct && !isIndependentVowel(letter)) {
    const containing = indicesOf(
      (akshara) =>
        containsLetters(akshara, lesson) &&
        (lesson.modifiers === '' || akshara.modifiers === lesson.modifiers)
    );
    return containing.length > 0 ? found(containing) : none;
  }

  const exact = indicesOf(
    (akshara) => sameLetter(akshara, lesson) && akshara.modifiers === lesson.modifiers
  );
  if (exact.length > 0) return found(exact);
  if (lesson.modifiers === '') {
    const marked = indicesOf((akshara) => sameLetter(akshara, lesson));
    if (marked.length > 0) return found(marked);
  }
  const sounding = indicesOf((akshara) => showsSound(akshara, lesson));
  return sounding.length > 0 ? found(sounding, 'contains') : none;
}

export type HighlightPart = { text: string; highlighted: boolean };

/** The word in another script, whole and akṣara by akṣara (`segmentAksharas(word)`, in order). */
export type ShownWord = { word: string; clusters: readonly string[] };

/** Can `word` be cut into these pieces without cutting through one of its own akṣaras? */
const isCleanSplit = (word: string, pieces: readonly string[]): boolean => {
  if (pieces.join('') !== word) return false;
  const endsOf = (parts: readonly string[]) => {
    let end = 0;
    return parts.map((part) => (end += part.length));
  };
  const allowed = new Set(endsOf(segmentAksharas(word)));
  return endsOf(pieces).every((end) => allowed.has(end));
};

/**
 * The word as shown, cut into runs that are highlighted or not, never through an akṣara. The match
 * is made on `word` and `lessonText` in the lesson's own script; `shown` is the word in the
 * script on screen. When its akṣaras do not add up to it (a script that merges or reorders across
 * them), the whole word comes back without a highlight.
 */
export function highlightAksharaClusters(
  word: string,
  lessonText: string,
  shown?: ShownWord
): HighlightPart[] {
  const strict = matchLessonAkshara(word, lessonText);
  const { clusters, matchedIndices } =
    strict.matchedIndices.length > 0
      ? strict
      : matchLessonAkshara(word, lessonText, { allowConjunct: true });
  const pieces = shown ? shown.clusters.map((cluster) => cluster.normalize('NFC')) : clusters;
  const text = (shown?.word ?? word).normalize('NFC');
  if (
    matchedIndices.length === 0 ||
    pieces.length !== clusters.length ||
    !isCleanSplit(text, pieces)
  ) {
    return [{ text: shown?.word ?? word, highlighted: false }];
  }
  const matched = new Set(matchedIndices);
  const parts: HighlightPart[] = [];
  pieces.forEach((piece, idx) => {
    const highlighted = matched.has(idx);
    const last = parts.at(-1);
    if (last && last.highlighted === highlighted) last.text += piece;
    else parts.push({ text: piece, highlighted });
  });
  return parts;
}

/**
 * Transliterate words whole and akṣara by akṣara in one call, for `highlightAksharaClusters`.
 * `transliterateAll` answers with one text per text given.
 */
export async function transliterateWordClusters(
  words: readonly string[],
  transliterateAll: (texts: string[]) => string[] | Promise<string[]>
): Promise<ShownWord[]> {
  const clusters = words.map(segmentAksharas);
  const out = await transliterateAll([...words, ...clusters.flat()]);
  let next = words.length;
  return words.map((word, idx) => {
    const start = next;
    next += clusters[idx]?.length ?? 0;
    return { word: out[idx] ?? word, clusters: out.slice(start, next) };
  });
}
