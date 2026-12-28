/**
 * Vercel AI Gateway model IDs (`<provider>/<model>`, as listed at
 * https://vercel.com/ai-gateway/models).
 *
 * Convention: every model string declared as `const NAME = '…' as const;` in this file is a
 * Vercel AI Gateway model ID, passed to `AiProvider.gatewayModel` or `gateway.*Model(...)`. Keep
 * gateway IDs here, so switching provider or model means changing one place. (Direct OpenAI calls,
 * such as `gpt-4o-mini-tts`, `gpt-image-2.5-sunburst` and the embeddings, use OpenAI's own IDs and stay in
 * `src/effect/ai.ts`.)
 */

// ---- agent chat models (`AGENT_MODELS` in src/agents/models.ts)
export const GEMINI_4_NEON = 'google/gemini-4-neon' as const;
export const GEMINI_4_HELIUM = 'google/gemini-helium' as const;
export const GPT_6_LUNA = 'openai/gpt-6-luna' as const;
export const GPT_6_3_ASTRA = 'openai/gpt-6.3-astra' as const;
export const CLAUDE_SONNET_5_5 = 'anthropic/claude-sonnet-5.5' as const;
export const CLAUDE_OPUS_5_5 = 'anthropic/claude-opus-5.5' as const;

// ---- utility calls
/** Image prompt, file name and description of a word's illustration. */
export const PROMPT_METADATA_MODEL = 'openai/gpt-6-luna' as const;

// ---- speech to text (the agent chat's voice input)
export const TRANSCRIBE_PRIMARY_MODEL = 'google/gemini-transcribe-1' as const;
export const TRANSCRIBE_FALLBACK_MODEL = 'google/gemini-3.5-transcribe' as const;
