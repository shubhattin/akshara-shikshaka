import type { generateText } from 'ai';

type ProviderOptions = NonNullable<Parameters<typeof generateText>[0]['providerOptions']>;

export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high';

export type GatewayCallOptions = {
  /** How hard the model thinks; `none` turns reasoning off where the provider allows it. */
  effort?: ReasoningEffort;
  /** Gemini only: the image detail it reads (`media_resolution`); unset keeps the default. */
  mediaResolution?: 'MEDIA_RESOLUTION_MEDIUM' | 'MEDIA_RESOLUTION_HIGH';
};

/**
 * Per-call options for a model reached through Vercel AI Gateway, by its gateway ID: the gateway
 * caches prompts automatically (Anthropic, OpenAI and Google alike, no manual breakpoints), and
 * the reasoning effort goes to the model's own provider in the shape that provider reads.
 * Reasoning summaries are requested so the chat can show what the model thought.
 */
export function gatewayProviderOptions(
  providerModelId: string,
  { effort, mediaResolution }: GatewayCallOptions = {}
): ProviderOptions {
  const options: ProviderOptions = { gateway: { caching: 'auto' } };
  const provider = providerModelId.split('/')[0];
  if (provider === 'openai') {
    if (effort) {
      options.openai =
        effort === 'none'
          ? { reasoningEffort: 'none' }
          : { reasoningEffort: effort, reasoningSummary: 'auto' };
    }
  } else if (provider === 'anthropic') {
    // Claude 5.5 always thinks adaptively; `effort` sets how much.
    if (effort && effort !== 'none') {
      options.anthropic = { thinking: { type: 'adaptive', display: 'summarized' }, effort };
    }
  } else if (provider === 'google') {
    const google: Record<string, string | { thinkingLevel: string; includeThoughts: boolean }> = {};
    if (effort && effort !== 'none') {
      google.thinkingConfig = { thinkingLevel: effort, includeThoughts: true };
    }
    if (mediaResolution) google.mediaResolution = mediaResolution;
    if (Object.keys(google).length > 0) options.google = google;
  }
  return options;
}
