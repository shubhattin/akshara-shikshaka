import type { CodeHighlighterPlugin, HighlightResult } from 'streamdown';
import { isListedLanguage, loadTokenizer } from '~/lib/highlighter';

type Tokenizer = NonNullable<Awaited<ReturnType<typeof loadTokenizer>>>;
type Tokens = ReturnType<Tokenizer>;

/** Finished blocks kept, so a chat that renders again shows them highlighted at once. */
const MAX_CACHED = 200;
const cache = new Map<string, HighlightResult>();

function remember(key: string, result: HighlightResult) {
  cache.set(key, result);
  const oldest = cache.keys().next().value;
  if (cache.size > MAX_CACHED && oldest !== undefined) cache.delete(oldest);
}

/** The complete lines of a streaming block, so each update tokenizes only what is new. */
type StreamedLines = {
  language: string;
  text: string;
  rows: Tokens['tokens'];
  state?: Tokens['grammarState'];
};
let streamed: StreamedLines = { language: '', text: '', rows: [] };

/** Tokens of a block that is still being written, continuing from its last update. */
export function tokenizeStreaming(
  tokenize: Tokenizer,
  language: string,
  code: string
): HighlightResult {
  const resumed = streamed.language === language && code.startsWith(streamed.text);
  let done: StreamedLines = resumed ? streamed : { language, text: '', rows: [] };
  const end = code.lastIndexOf('\n') + 1;
  if (end > done.text.length) {
    const next = tokenize(code.slice(done.text.length, end - 1), done.state);
    done = {
      language,
      text: code.slice(0, end),
      rows: [...done.rows, ...next.tokens],
      state: next.grammarState
    };
  }
  streamed = done;
  const tail = tokenize(code.slice(end), done.state);
  return { ...tail, tokens: [...done.rows, ...tail.tokens] };
}

/**
 * Streamdown's code highlighting on the app's own small Shiki (`~/lib/highlighter`), in place of
 * `@streamdown/code`, which bundles every Shiki language and theme. Blocks in a language not listed
 * there are plain text.
 */
export const codePlugin: CodeHighlighterPlugin = {
  name: 'shiki',
  type: 'code-highlighter',
  getSupportedLanguages: () => [],
  supportsLanguage: isListedLanguage,
  getThemes: () => ['github-light', 'github-dark'],
  highlight({ code, language, isIncomplete = false }, onResult) {
    const key = `${language}\n${code}`;
    const cached = cache.get(key);
    if (cached) return cached;
    loadTokenizer(language)
      .then((tokenize) => {
        if (!tokenize) return;
        if (isIncomplete) {
          onResult?.(tokenizeStreaming(tokenize, language, code));
          return;
        }
        const result = tokenize(code);
        remember(key, result);
        onResult?.(result);
      })
      // the block stays readable as plain text
      .catch((error) => console.error('Could not highlight a code block:', error));
    return null;
  }
};
