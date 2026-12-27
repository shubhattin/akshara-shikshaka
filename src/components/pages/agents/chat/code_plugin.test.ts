import { createHighlighterCore, type GrammarState } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import { describe, expect, it } from 'vitest';
import { tokenizeStreaming } from './code_plugin';

const CODE = `/* a comment
   over two lines */
const text = \`template \${1 +
  2} end\`;

export type Row = { id: string };
`;

describe('tokenizeStreaming', () => {
  it('gives a streamed block the tokens it has when tokenized whole', async () => {
    const shiki = await createHighlighterCore({
      themes: [import('shiki/themes/github-light.mjs'), import('shiki/themes/github-dark.mjs')],
      langs: [import('shiki/langs/typescript.mjs')],
      engine: createJavaScriptRegexEngine({ forgiving: true })
    });
    const tokenize = (code: string, grammarState?: GrammarState) =>
      shiki.codeToTokens(code, {
        lang: 'typescript',
        themes: { light: 'github-light', dark: 'github-dark' },
        grammarState
      });
    const look = (lines: { content: string; htmlStyle?: object }[][]) =>
      lines.map((line) => line.map(({ content, htmlStyle }) => ({ content, htmlStyle })));

    for (const step of [1, 7, 40]) {
      // another block in between: the next one starts over
      tokenizeStreaming(tokenize, 'typescript', 'let x');
      for (let end = step; end < CODE.length + step; end += step) {
        const part = CODE.slice(0, end);
        const streamed = tokenizeStreaming(tokenize, 'typescript', part);
        expect(look(streamed.tokens)).toEqual(look(tokenize(part).tokens));
      }
    }
  });
});
