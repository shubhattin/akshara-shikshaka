import { useEffect, useState } from 'react';
import type { script_list_type } from '~/state/lang_list';
import { searchWords, type SearchToken } from './batch_search';

/**
 * The search words with the akṣara keys they stand for. Plain Roman words are typed through
 * Lipi Lekhika (so `ghaa`, `koo` read as घा, कू, as the typing tool would write them) and turned
 * into their Normal-script `text_key`; native words are read in the typing script. Keys load
 * asynchronously (Lipi Lekhika's script data), so until then words match titles and native text.
 */

const isAscii = (value: string) => /^[\u0020-\u007e]*$/.test(value);

type DevanagariTyper = (keys: string) => string;
let typerPromise: Promise<DevanagariTyper> | null = null;

/** Key strokes as the Devanagari typing tool turns them into text. */
function devanagariTyper(): Promise<DevanagariTyper> {
  typerPromise ??= import('lipilekhika/typing').then(async ({ createTypingContext }) => {
    const ctx = createTypingContext('Devanagari', { autoContextClearTimeMs: Infinity });
    await ctx.ready;
    return (keys: string) => {
      ctx.clearContext();
      let out = '';
      for (const key of keys) {
        const diff = ctx.takeKeyInput(key);
        out = out.slice(0, out.length - diff.to_delete_chars_count) + diff.diff_add_text;
      }
      ctx.clearContext();
      return out;
    };
  });
  return typerPromise;
}

const keyCache = new Map<string, readonly string[]>();

async function keysOf(word: string, script: script_list_type | null): Promise<readonly string[]> {
  const cacheKey = `${script ?? ''}|${word}`;
  const cached = keyCache.get(cacheKey);
  if (cached) return cached;
  const { transliterate } = await import('lipilekhika');
  let keys: string[] = [];
  if (isAscii(word)) {
    const typed = (await devanagariTyper())(word);
    keys = [await transliterate(typed, 'Devanagari', 'Normal'), word];
  } else if (script) {
    keys = [await transliterate(word, script, 'Normal')];
  }
  const unique = [...new Set(keys.filter(Boolean))];
  keyCache.set(cacheKey, unique);
  return unique;
}

/** One array for every empty search, so that what depends on the tokens keeps its memo. */
const NO_TOKENS: SearchToken[] = [];

export function useSearchTokens(
  query: string,
  /** The script typed in (Lipi Lekhika on), for reading native words */
  script: script_list_type | null
): SearchToken[] {
  const words = searchWords(query);
  const signature = `${script ?? ''}|${words.join(' ')}`;
  const [resolved, setResolved] = useState<{ signature: string; tokens: SearchToken[] } | null>(
    null
  );

  useEffect(() => {
    if (words.length === 0) return;
    let cancelled = false;
    void Promise.all(words.map((word) => keysOf(word, script).catch(() => [])))
      .then((keys) => {
        if (cancelled) return;
        setResolved({
          signature,
          tokens: words.map((raw, index) => ({ raw, keys: keys[index] ?? [] }))
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // `signature` stands for `words` and `script`
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  if (words.length === 0) return NO_TOKENS;
  if (resolved?.signature === signature) return resolved.tokens;
  return words.map((raw) => ({ raw, keys: [] }));
}
