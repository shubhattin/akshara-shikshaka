import { useEffect, useState } from 'react';
import { transliterate } from 'lipilekhika';
import type { AudioStudioItem } from '~/agents/server/audio_studio';
import { get_script_from_id } from '~/state/lang_list';
import type { RomanTexts } from './audio_studio_state';

const NONE: RomanTexts = new Map();

/** Every text once per script, transliterated in one go (one text a line). */
async function romanize(items: readonly AudioStudioItem[]): Promise<RomanTexts> {
  const byScript = new Map<number, Set<string>>();
  for (const { base_word_script_id, text, kind } of items) {
    if (kind !== 'word') continue;
    const texts = byScript.get(base_word_script_id) ?? new Set();
    byScript.set(base_word_script_id, texts.add(text));
  }
  const roman = new Map<string, string>();
  for (const [scriptId, texts] of byScript) {
    const lines = [...texts];
    const out = await transliterate(lines.join('\n'), get_script_from_id(scriptId), 'Normal');
    out.split('\n').forEach((line, index) => {
      const text = lines[index];
      if (text !== undefined) roman.set(text, line.toLowerCase());
    });
  }
  return roman;
}

/** The items' words in Latin letters, to search them that way; made once a search starts. */
export function useRomanTexts(items: readonly AudioStudioItem[], enabled: boolean): RomanTexts {
  const [roman, setRoman] = useState(NONE);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    romanize(items)
      .then((texts) => {
        if (!cancelled) setRoman(texts);
      })
      // words are still found by their own script and meaning
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [items, enabled]);
  return roman;
}
