import { z } from 'zod';
import {
  CLAUDE_OPUS_5_5,
  CLAUDE_SONNET_5_5,
  GEMINI_4_HELIUM,
  GEMINI_4_NEON,
  GPT_6_3_ASTRA,
  GPT_6_LUNA
} from '~/effect/gateway_models';
import type { ImageView } from './gesture_creator/render_images';

/**
 * Models the admin agents can run, all through Vercel AI Gateway (`providerModelId` is the
 * gateway's model ID, declared in `~/effect/gateway_models`): one provider, and every reply
 * reports the actual cost charged (cache discounts included), which the chat adds up.
 */
export const AGENT_MODEL_IDS = [
  'gpt-6-luna',
  'claude-sonnet-5.5',
  'gemini-4-neon',
  'gemini-4-helium',
  'gpt-6.3-astra',
  'claude-opus-5.5'
] as const;

export type AgentModelId = (typeof AGENT_MODEL_IDS)[number];

export type AgentModelConfig = {
  label: string;
  hint: string;
  providerModelId: string;
  /**
   * Reasoning effort of the Gesture Creator on this model (other agents use medium). Medium
   * where an A/B on the same akṣaras traced as well as high for about half the output tokens.
   */
  gestureEffort: 'high' | 'medium';
  /**
   * How the Gesture Creator's images frame the glyph: "crop" (around the ink, 560 px) for models
   * billed by pixels, about half the image tokens; "canvas" (whole canvas, 800 px) for Gemini,
   * which bills every image the same (~1,090 tokens) whatever its size.
   */
  imageView: ImageView;
  /**
   * Gemini only: the image detail it reads (`media_resolution`). Unset keeps the provider's
   * default (~1,090 tokens per image); MEDIUM is about half.
   */
  mediaResolution?: 'MEDIA_RESOLUTION_MEDIUM' | 'MEDIA_RESOLUTION_HIGH';
};

export const AGENT_MODELS = {
  'gemini-4-neon': {
    label: 'Gemini 4 Neon',
    hint: "Google's newest — sharp vision, mid-tier price",
    providerModelId: GEMINI_4_NEON,
    gestureEffort: 'medium',
    imageView: 'canvas'
  },
  'gemini-4-helium': {
    label: 'Gemini 4 Helium',
    hint: 'Default for gestures — matches Hydrogen quality at ~45% lower cost and 2× speed',
    providerModelId: GEMINI_4_HELIUM,
    gestureEffort: 'medium',
    imageView: 'canvas',
    // A/B (2026-12-20, 15 akṣaras incl. loops and knots): same stroke plans, loop directions and
    // scores as the default detail, no extra retraces, ~half the image tokens (~10% per run).
    mediaResolution: 'MEDIA_RESOLUTION_MEDIUM'
  },
  'gpt-6-luna': {
    label: 'GPT-6 Luna',
    hint: 'Default for chats — fast and cheap; weaker gesture drafts',
    providerModelId: GPT_6_LUNA,
    gestureEffort: 'high',
    imageView: 'crop'
  },
  'gpt-6.3-astra': {
    label: 'GPT-6.3 Astra',
    hint: "OpenAI's flagship — fastest gesture runs, but weaker stroke order than Helium",
    providerModelId: GPT_6_3_ASTRA,
    // High effort scored no better on the shared akṣara set and cost ~15% more.
    gestureEffort: 'medium',
    imageView: 'crop'
  },
  'claude-sonnet-5.5': {
    label: 'Claude Sonnet 5.5',
    hint: 'Second choice — strong reasoning and writing',
    providerModelId: CLAUDE_SONNET_5_5,
    gestureEffort: 'medium',
    imageView: 'crop'
  },
  'claude-opus-5.5': {
    label: 'Claude Opus 5.5',
    hint: 'Best quality — heavier analysis',
    providerModelId: CLAUDE_OPUS_5_5,
    gestureEffort: 'high',
    imageView: 'crop'
  }
} as const satisfies Record<AgentModelId, AgentModelConfig>;

export const agent_model_id_schema = z.enum(AGENT_MODEL_IDS);

/** Stored chats can name a model that no longer exists: fall back to the default instead of crashing. */
export function coerceAgentModelId(
  id: string,
  fallback: AgentModelId = AGENT_DEFAULT_MODEL
): AgentModelId {
  const parsed = agent_model_id_schema.safeParse(id);
  return parsed.success ? parsed.data : fallback;
}

/** Model a new chat starts with. */
export const AGENT_DEFAULT_MODEL = 'gpt-6-luna' satisfies AgentModelId;

/** Cheap model for chores: chat titles, web search summaries. */
export const AGENT_UTILITY_MODEL = 'gpt-6-luna' satisfies AgentModelId;
