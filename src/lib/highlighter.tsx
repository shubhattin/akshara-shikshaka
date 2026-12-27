import * as React from 'react';
import { createIsomorphicFn } from '@tanstack/react-start';
import type { GrammarState, HighlighterCore } from 'shiki/core';

// Add the languages you need. Each one loads the first time it is used.
const languages = {
  bash: () => import('shiki/langs/shellscript.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  typescript: () => import('shiki/langs/typescript.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs')
};

const aliases = new Map<string, keyof typeof languages>([
  ['js', 'javascript'],
  ['md', 'markdown'],
  ['py', 'python'],
  ['sh', 'bash'],
  ['shell', 'bash'],
  ['shellscript', 'bash'],
  ['ts', 'typescript'],
  ['yml', 'yaml'],
  ['zsh', 'bash']
]);

const THEMES = { light: 'github-light', dark: 'github-dark' } as const;

let highlighter: Promise<HighlighterCore> | undefined;

// Shiki itself is loaded with the first highlighted block, not with the page that may show one.
function getHighlighter() {
  highlighter ??= Promise.all([import('shiki/core'), import('shiki/engine/javascript')])
    .then(([{ createHighlighterCore }, { createJavaScriptRegexEngine }]) =>
      createHighlighterCore({
        themes: [import('shiki/themes/github-light.mjs'), import('shiki/themes/github-dark.mjs')],
        langs: [],
        engine: createJavaScriptRegexEngine({ forgiving: true })
      })
    )
    .catch((error) => {
      // a failed download is retried by the next block
      highlighter = undefined;
      throw error;
    });

  return highlighter;
}

// Highlighting runs in effects, so it is browser only: these two do nothing on the server, whose
// build then leaves Shiki and its grammars out.
const getLanguage = createIsomorphicFn()
  .server((_language: string) => null)
  .client((language: string) => {
    const name = language.toLowerCase();

    if (name === 'ansi') {
      return name;
    }

    if (name in languages) {
      // SAFETY: the `in` check above proves `name` is a key of `languages`
      return name as keyof typeof languages;
    }

    return aliases.get(name) ?? null;
  });

type LoadedLanguage = NonNullable<ReturnType<typeof getLanguage>> | 'text';

// The highlighter with a language loaded.
const loadShiki = createIsomorphicFn()
  .server(async (_lang: LoadedLanguage) => null)
  .client(async (lang: LoadedLanguage) => {
    const shiki = await getHighlighter();

    if (lang !== 'ansi' && lang !== 'text' && !shiki.getLoadedLanguages().includes(lang)) {
      await shiki.loadLanguage(languages[lang]);
    }

    return shiki;
  });

// Loads a language and returns a highlighter for it, or null for a language
// that is not listed.
export async function loadHighlighter(language: string) {
  const lang = getLanguage(language);
  const shiki = lang && (await loadShiki(lang));

  if (!shiki) {
    return null;
  }

  return {
    // Returns one React node per line, and the grammar state after the last
    // line. Pass that state back to continue where the code left off.
    highlight(code: string, state?: GrammarState) {
      const tokenize = (text: string) =>
        shiki.codeToTokens(text, {
          lang,
          themes: THEMES,
          defaultColor: false,
          grammarState: state
        }).tokens;

      // ANSI has no grammar state, so each line is tokenized on its own and
      // gets the same colors whether it arrives in one piece or streams.
      const tokens =
        lang === 'ansi' ? code.split('\n').flatMap((line) => tokenize(line)) : tokenize(code);

      return {
        lines: tokens.map((line) =>
          line.map((token, index) => (
            <span
              key={index}
              // SAFETY: shiki's htmlStyle is a CSS property → value record, which is what `style` takes
              style={token.htmlStyle as React.CSSProperties}
              className="text-(--shiki-light) dark:text-(--shiki-dark)"
            >
              {token.content}
            </span>
          ))
        ),
        state: shiki.getLastGrammarState(tokens)
      };
    }
  };
}

// Returns one React node per line, or null for a language that is not listed.
export async function highlightCode(code: string, language: string) {
  const highlighter = await loadHighlighter(language);

  return highlighter ? highlighter.highlight(code).lines : null;
}

export const isListedLanguage = (language: string) => getLanguage(language) !== null;

// Loads a language and returns a function from code to Shiki tokens (light color, dark as a CSS
// variable), or null on the server. A language that is not listed is plain text in the theme's
// colors. Pass `grammarState` of a result to continue after its last line.
export async function loadTokenizer(language: string) {
  const lang = getLanguage(language) ?? 'text';
  const shiki = await loadShiki(lang);

  if (!shiki) {
    return null;
  }

  return (code: string, state?: GrammarState) =>
    shiki.codeToTokens(code, { lang, themes: THEMES, grammarState: state });
}
