import { gateway } from '@ai-sdk/gateway';
import { generateText, stepCountIs, tool, type LanguageModel } from 'ai';
import { z } from 'zod';
import { extractStepCost } from '~/agents/server/cost';
import { gatewayProviderOptions } from '~/agents/server/provider_options';
import type { WebSearchInput, WebSearchOutput } from '~/agents/ui_message';

export type WebSearchOptions = {
  /** Results per search (1–20). */
  maxResults?: number;
  /** Searches allowed per reply; later calls are refused without cost. */
  maxCalls?: number;
};

/** Model calls of one search: search, read the results, answer. */
const SEARCH_STEPS = 3;

const SEARCH_SYSTEM =
  'Search the web and report what you find: key facts, names and dates, concisely, in Markdown. Note disagreements between sources. Do not speculate beyond the sources.';

/** What `parallel_search` returns per call (its errors have no `results`). */
const parallel_search_output = z.object({
  results: z.array(z.object({ url: z.string(), title: z.string().nullish() }))
});

type Source = WebSearchOutput['sources'][number];

type SearchSteps = {
  steps: readonly { toolResults: readonly { toolName: string; output: unknown }[] }[];
};

/** Whether any step got results back from `parallel_search` (not skipped, not an error). */
export function searchedWeb(result: SearchSteps): boolean {
  return result.steps.some((step) =>
    step.toolResults.some(
      (toolResult) =>
        toolResult.toolName === 'parallel_search' &&
        parallel_search_output.safeParse(toolResult.output).success
    )
  );
}

export const NOT_SEARCHED_SUMMARY =
  'No web search was performed or it failed; do not treat this as sourced.';

/** The search call's sources: AI SDK `url` sources and every `parallel_search` result, once each. */
export function searchSources(
  result: SearchSteps & {
    sources: readonly { sourceType: string; url?: string; title?: string }[];
  }
): Source[] {
  const seen = new Set<string>();
  const sources: Source[] = [];
  const add = (url: string, title: string | null | undefined) => {
    if (seen.has(url)) return;
    seen.add(url);
    sources.push(title ? { url, title } : { url });
  };
  for (const source of result.sources) {
    if (source.sourceType === 'url' && source.url) add(source.url, source.title);
  }
  for (const toolResult of result.steps.flatMap((step) => step.toolResults)) {
    if (toolResult.toolName !== 'parallel_search') continue;
    const parsed = parallel_search_output.safeParse(toolResult.output);
    if (!parsed.success) continue;
    for (const found of parsed.data.results) add(found.url, found.title);
  }
  return sources;
}

/**
 * Web search for every agent, whatever its model: the utility model searches through Vercel AI
 * Gateway's Parallel search tool and returns a summary with sources, plus what the search cost
 * (every step of it) so the chat total includes it. One tool per request, so `maxCalls` counts
 * the searches of one reply.
 */
export function createWebSearchTool(
  searchModel: LanguageModel,
  /** The search model's gateway ID (its reasoning options and, if unreported, its cost). */
  searchModelId: string,
  options: WebSearchOptions = {}
) {
  const { maxResults = 6, maxCalls } = options;
  let calls = 0;
  return tool<WebSearchInput, WebSearchOutput>({
    description:
      'Search the web. Returns a factual summary of what was found, with source URLs. Ask a specific question.',
    inputSchema: z.object({
      query: z.string().describe('What to look up, as a specific question or search query')
    }),
    execute: async ({ query }, { abortSignal }) => {
      if (maxCalls !== undefined && calls >= maxCalls) {
        return {
          summary: `Not searched: only ${maxCalls} web search per reply. Work from what you already found and the style guide.`,
          sources: []
        };
      }
      calls++;
      const result = await generateText({
        model: searchModel,
        // A capped tool also keeps each lookup to one search (each one is billed).
        system:
          maxCalls === undefined
            ? SEARCH_SYSTEM
            : `${SEARCH_SYSTEM} Call parallel_search at most once.`,
        prompt: query,
        tools: { parallel_search: gateway.tools.parallelSearch({ mode: 'fast', maxResults }) },
        stopWhen: stepCountIs(SEARCH_STEPS),
        providerOptions: gatewayProviderOptions(searchModelId, { effort: 'low' }),
        abortSignal
      });
      const cost = result.steps.reduce(
        (sum, step) => sum + extractStepCost(step.providerMetadata, searchModelId, step.usage),
        0
      );
      // An answer without any search behind it is the model's memory: don't pass it off as found.
      if (!searchedWeb(result)) return { summary: NOT_SEARCHED_SUMMARY, sources: [], cost };
      return { summary: result.text, sources: searchSources(result), cost };
    }
  });
}
