import type { LanguageModelUsage, ProviderMetadata, TextStreamPart, ToolSet } from 'ai';
import { describe, expect, it } from 'vitest';
import { createReplyMeter, estimateTokenCost, extractStepCost } from './cost';

type StreamPart = TextStreamPart<ToolSet>;

const startPart = (): StreamPart => ({ type: 'start' });

const usageOf = (input: number, cached: number, output: number): LanguageModelUsage => ({
  inputTokens: input,
  inputTokenDetails: {
    noCacheTokens: input - cached,
    cacheReadTokens: cached,
    cacheWriteTokens: undefined
  },
  outputTokens: output,
  outputTokenDetails: { textTokens: output, reasoningTokens: 0 },
  totalTokens: input + output
});

const step = (
  providerMetadata: ProviderMetadata | undefined,
  input: number,
  cached: number,
  output: number
): StreamPart => ({
  type: 'finish-step',
  response: { id: 'r1', timestamp: new Date(0), modelId: 'test' },
  usage: usageOf(input, cached, output),
  finishReason: 'stop',
  rawFinishReason: undefined,
  providerMetadata
});

const gatewayStep = (cost: string | number, input: number, cached: number, output: number) =>
  step({ gateway: { cost } }, input, cached, output);

const webSearchPart = (cost: number): StreamPart => ({
  type: 'tool-result',
  toolCallId: 'ws1',
  toolName: 'web_search',
  input: { query: 'q' },
  output: { summary: '', sources: [], cost },
  dynamic: true
});

describe('extractStepCost', () => {
  it('reads Vercel AI Gateway’s cost, sent as a numeric string', () => {
    expect(extractStepCost({ gateway: { cost: '0.00030765' } })).toBe(0.00030765);
    expect(extractStepCost({ gateway: { cost: '0.0000038' } })).toBe(0.0000038);
  });

  it('reads Vercel AI Gateway’s cost as a number too', () => {
    expect(extractStepCost({ gateway: { cost: 0.0123 } })).toBe(0.0123);
  });

  it('falls back to OpenRouter’s charged cost', () => {
    expect(extractStepCost({ openrouter: { usage: { cost: 0.0123 } } })).toBe(0.0123);
    expect(extractStepCost({ openrouter: { usage: { cost: '0.5' } } })).toBe(0.5);
  });

  it('estimates from tokens when a direct provider reports no cost', () => {
    // gpt-6-luna: $0.10 / M input, $0.01 / M cached, $0.50 / M output
    const usage = usageOf(1_000_000, 400_000, 100_000);
    const expected = 0.6 * 0.1 + 0.4 * 0.01 + 0.1 * 0.5;
    expect(
      extractStepCost({ openai: { responseId: 'x' } }, 'openai/gpt-6-luna', usage)
    ).toBeCloseTo(expected);
    // a direct provider's bare model name finds the same rates
    expect(extractStepCost(undefined, 'gpt-6-luna', usage)).toBeCloseTo(expected);
  });

  it('prices Anthropic and OpenAI cache writes at their own rates', () => {
    const usage: LanguageModelUsage = {
      ...usageOf(1_000_000, 0, 0),
      inputTokenDetails: { noCacheTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 1_000_000 }
    };
    expect(estimateTokenCost('anthropic/claude-sonnet-5.5', usage)).toBeCloseTo(2.5);
    expect(estimateTokenCost('openai/gpt-6-luna', usage)).toBeCloseTo(0.125);
    expect(estimateTokenCost('openai/gpt-6.3-astra', usage)).toBeCloseTo(10);
    // no write rate in the catalog: writes bill as input
    expect(estimateTokenCost('google/gemini-helium', usage)).toBeCloseTo(1.5);
  });

  it('is 0 when nothing is known', () => {
    expect(extractStepCost({ openai: { responseId: 'x' } })).toBe(0);
    expect(extractStepCost(undefined)).toBe(0);
    expect(extractStepCost(undefined, 'unknown/model', usageOf(1000, 0, 10))).toBe(0);
    expect(extractStepCost({ gateway: { cost: 'n/a' } })).toBe(0);
  });
});

describe('createReplyMeter', () => {
  it('adds up steps and web searches', () => {
    const meter = createReplyMeter('gpt-6-luna');
    expect(meter(startPart())).toEqual({ model: 'gpt-6-luna' });
    meter(gatewayStep('0.01', 1000, 800, 50));
    meter(webSearchPart(0.02));
    const last = meter(gatewayStep(0.005, 1200, 1000, 80));
    expect(last?.cost).toBeCloseTo(0.035);
    expect(last?.usage).toMatchObject({
      inputTokens: 2200,
      cachedInputTokens: 1800,
      outputTokens: 130
    });
  });

  it('estimates a step without a reported cost from the reply model’s rates', () => {
    const meter = createReplyMeter('claude-sonnet-5.5');
    // $2 / M uncached input, $0.10 / M cached, $10 / M output
    const last = meter(step(undefined, 1_000_000, 500_000, 10_000));
    expect(last?.cost).toBeCloseTo(0.5 * 2 + 0.5 * 0.1 + 0.01 * 10);
  });
});
