import { describe, expect, it } from 'vitest';
import { searchedWeb, searchSources } from './web_search';

/** `parallel_search`'s output: results, or an error. */
type SearchOutput =
  | { results: { url: string; title?: string | null; excerpts?: string[] }[] }
  | { error: string; message: string };

const searchStep = (output: SearchOutput) => ({
  toolResults: [{ toolName: 'parallel_search', output }]
});

describe('web search results', () => {
  it('counts only a parallel_search call that returned results', () => {
    expect(searchedWeb({ steps: [{ toolResults: [] }] })).toBe(false);
    expect(searchedWeb({ steps: [searchStep({ error: 'timeout', message: 'slow' })] })).toBe(false);
    expect(searchedWeb({ steps: [{ toolResults: [] }, searchStep({ results: [] })] })).toBe(true);
  });

  it('takes sources from url sources and search results, once each', () => {
    const sources = searchSources({
      sources: [
        { sourceType: 'url', url: 'https://a.example', title: 'A' },
        { sourceType: 'document', title: 'doc' }
      ],
      steps: [
        searchStep({
          results: [
            { url: 'https://a.example', title: 'A again' },
            { url: 'https://b.example', title: null, excerpts: [] }
          ]
        }),
        searchStep({ results: [{ url: 'https://c.example', title: 'C' }] })
      ]
    });
    expect(sources).toEqual([
      { url: 'https://a.example', title: 'A' },
      { url: 'https://b.example' },
      { url: 'https://c.example', title: 'C' }
    ]);
  });
});
