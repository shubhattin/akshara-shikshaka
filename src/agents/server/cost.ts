import type { LanguageModelUsage, ProviderMetadata, TextStreamPart, ToolSet } from 'ai';
import { z } from 'zod';
import { AGENT_MODELS, type AgentModelId } from '~/agents/models';
import type { AgentMessageMetadata, AgentUIMessage } from '~/agents/ui_message';
import {
  CLAUDE_OPUS_5_5,
  CLAUDE_SONNET_5_5,
  GEMINI_4_HELIUM,
  GEMINI_4_NEON,
  GPT_6_3_ASTRA,
  GPT_6_LUNA
} from '~/effect/gateway_models';

/** A USD amount as providers report it: a number, or (Vercel AI Gateway) a numeric string. */
const usd = z
  .union([z.number(), z.string().trim().min(1)])
  .transform(Number)
  .pipe(z.number().nonnegative());

const gateway_cost_schema = z.object({ gateway: z.object({ cost: usd }) });
const openrouter_cost_schema = z.object({
  openrouter: z.object({ usage: z.object({ cost: usd }) })
});

/** List prices in USD per million tokens, for providers that report no cost of their own. */
type TokenRates = { input: number; output: number; cacheRead: number; cacheWrite?: number };

/**
 * Vercel AI Gateway's list prices (2026-12), keyed by gateway model ID. `cacheWrite` where the
 * catalog prices cache writes apart from input (Anthropic and OpenAI); else they bill as input.
 */
const TOKEN_RATES = {
  [GEMINI_4_NEON]: { input: 3, output: 15, cacheRead: 0.15 },
  [GEMINI_4_HELIUM]: { input: 1.5, output: 7.5, cacheRead: 0.075 },
  [GPT_6_LUNA]: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  [GPT_6_3_ASTRA]: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
  [CLAUDE_SONNET_5_5]: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  [CLAUDE_OPUS_5_5]: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }
} satisfies Record<string, TokenRates>;

/** Rates of a model by its gateway ID, or by its bare name when called on a direct provider. */
const ratesOf = (modelId: string): TokenRates | undefined =>
  Object.entries(TOKEN_RATES).find(([id]) => id === modelId || id.split('/')[1] === modelId)?.[1];

/** Tokens × list price; cache reads and writes at their own rates. */
export function estimateTokenCost(modelId: string, usage: LanguageModelUsage): number {
  const rates = ratesOf(modelId);
  if (!rates) return 0;
  const input = usage.inputTokens ?? 0;
  const cacheRead = usage.inputTokenDetails?.cacheReadTokens ?? 0;
  const cacheWrite = usage.inputTokenDetails?.cacheWriteTokens ?? 0;
  const uncached = usage.inputTokenDetails?.noCacheTokens ?? input - cacheRead - cacheWrite;
  const output = usage.outputTokens ?? 0;
  const dollars =
    Math.max(0, uncached) * rates.input +
    cacheRead * rates.cacheRead +
    cacheWrite * (rates.cacheWrite ?? rates.input) +
    output * rates.output;
  return dollars / 1_000_000;
}

/**
 * What one model call cost, in USD, whichever provider served it: Vercel AI Gateway's charged
 * `cost` (a numeric string), else OpenRouter's (its credits are dollars), both with cache reads
 * and writes at their real rates; else, for a direct provider that reports no cost, an estimate
 * from the step's tokens and the model's list price. 0 when none of these is known.
 */
export function extractStepCost(
  metadata: ProviderMetadata | undefined,
  modelId?: string,
  usage?: LanguageModelUsage
): number {
  const gateway = gateway_cost_schema.safeParse(metadata);
  if (gateway.success) return gateway.data.gateway.cost;
  const openrouter = openrouter_cost_schema.safeParse(metadata);
  if (openrouter.success) return openrouter.data.openrouter.usage.cost;
  return modelId && usage ? estimateTokenCost(modelId, usage) : 0;
}

/** USD every reply of a chat cost so far. */
export const chatCost = (messages: readonly AgentUIMessage[]) =>
  messages.reduce((sum, message) => sum + (message.metadata?.cost ?? 0), 0);

type Usage = NonNullable<AgentMessageMetadata['usage']>;

const addUsage = (a: Usage | undefined, b: Usage): Usage => ({
  inputTokens: (a?.inputTokens ?? 0) + (b.inputTokens ?? 0),
  outputTokens: (a?.outputTokens ?? 0) + (b.outputTokens ?? 0),
  cachedInputTokens: (a?.cachedInputTokens ?? 0) + (b.cachedInputTokens ?? 0),
  reasoningTokens: (a?.reasoningTokens ?? 0) + (b.reasoningTokens ?? 0)
});

const searchCost = z.object({ cost: z.number() });

/**
 * Running cost and token totals of one reply, for `messageMetadata`. Totals are emitted after
 * every step, so a stopped reply still records what it cost.
 */
export function createReplyMeter(model: AgentModelId) {
  const providerModelId = AGENT_MODELS[model].providerModelId;
  let cost = 0;
  let usage: AgentMessageMetadata['usage'];
  return (part: TextStreamPart<ToolSet>): AgentMessageMetadata | undefined => {
    if (part.type === 'start') return { model };
    if (part.type === 'tool-result' && part.toolName === 'web_search') {
      const parsed = searchCost.safeParse(part.output);
      if (parsed.success) cost += parsed.data.cost;
      return undefined;
    }
    if (part.type === 'finish-step') {
      cost += extractStepCost(part.providerMetadata, providerModelId, part.usage);
      usage = addUsage(usage, {
        inputTokens: part.usage.inputTokens,
        outputTokens: part.usage.outputTokens,
        cachedInputTokens: part.usage.inputTokenDetails?.cacheReadTokens,
        reasoningTokens: part.usage.outputTokenDetails?.reasoningTokens
      });
      return { model, cost, usage };
    }
    if (part.type === 'finish') return { model, cost, usage };
    return undefined;
  };
}
