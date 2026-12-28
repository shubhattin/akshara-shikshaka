import { Context, Effect, Layer, Redacted } from 'effect';
import { createOpenAI, type OpenAIImageModelGenerationOptions } from '@ai-sdk/openai';
import { createGateway, gateway as defaultGateway } from '@ai-sdk/gateway';
import type { LanguageModel, TranscriptionModel } from 'ai';
import { z } from 'zod';
import { AppConfig } from './config';
import { AiProviderError } from './errors';

const VOICE_TYPE_LIST = [
  'alloy',
  'ash',
  'ballad',
  'coral',
  'echo',
  'fable',
  'nova',
  'onyx',
  'sage',
  'shimmer'
] as const;

export type VoiceType = (typeof VOICE_TYPE_LIST)[number];
export const VoiceTypeEnum = z.enum(VOICE_TYPE_LIST);

/** OpenAI's own model ID. */
const IMAGE_MODEL = 'gpt-image-2.5-sunburst' as const;

const tryAi = <A>(operation: string, provider: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => AiProviderError.make({ operation, provider, cause })
  }).pipe(Effect.annotateLogs({ category: 'ai', operation, provider }));

export class AiProvider extends Context.Service<
  AiProvider,
  {
    /** Direct OpenAI (Responses API) model. */
    readonly openaiModel: (modelId: string) => LanguageModel;
    /** A model through Vercel AI Gateway, by its gateway ID (see `./gateway_models`). */
    readonly gatewayModel: (modelId: string) => LanguageModel;
    /** A speech-to-text model through Vercel AI Gateway, by its gateway ID. */
    readonly transcriptionModel: (modelId: string) => TranscriptionModel;
    readonly generateSpeech: (input: {
      text: string;
      instructions: string;
      voice: VoiceType;
    }) => Effect.Effect<{ fileBuffer: Buffer; fileType: 'opus' }, AiProviderError>;
    readonly generateImage: (input: {
      prompt: string;
      size?: `${number}x${number}`;
      quality?: 'low' | 'medium' | 'high';
      background?: 'transparent' | 'opaque' | 'auto';
      outputFormat?: 'png' | 'webp' | 'jpeg';
    }) => Effect.Effect<{ base64: string }, AiProviderError>;
    readonly embedText: (input: {
      value: string;
      model: string;
      dimensions: number;
    }) => Effect.Effect<number[], AiProviderError>;
  }
>()('AiProvider') {
  static readonly Live = Layer.effect(AiProvider)(
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const openaiKey = Redacted.value(config.openaiApiKey);
      const openai = createOpenAI({ apiKey: openaiKey });
      // A key when one is set (local / non-Vercel); otherwise the default provider, which reads
      // AI_GATEWAY_API_KEY or, deployed on Vercel, the OIDC token.
      const gateway = config.aiGatewayApiKey
        ? createGateway({ apiKey: Redacted.value(config.aiGatewayApiKey) })
        : defaultGateway;

      return {
        openaiModel: (modelId) => openai(modelId),
        gatewayModel: (modelId) => gateway(modelId),
        transcriptionModel: (modelId) => gateway.transcriptionModel(modelId),
        generateSpeech: (input) =>
          tryAi('generateSpeech', 'openai', async () => {
            // The SDKs are loaded by the calls that use them, not by every tRPC cold start.
            const { default: OpenAI } = await import('openai');
            const openaiSdk = new OpenAI({ apiKey: openaiKey });
            const audio = await openaiSdk.audio.speech.create({
              model: 'gpt-4o-mini-tts',
              voice: input.voice,
              input: input.text,
              instructions: input.instructions,
              response_format: 'opus'
            });
            const buffer = Buffer.from(await audio.arrayBuffer());
            return { fileBuffer: buffer, fileType: 'opus' as const };
          }),

        generateImage: (input) =>
          tryAi('generateImage', 'openai', async () => {
            const { generateImage } = await import('ai');
            const openaiOptions: OpenAIImageModelGenerationOptions = {
              quality: input.quality ?? 'medium'
            };
            if (input.background) {
              openaiOptions.background = input.background;
            }
            if (input.outputFormat) {
              openaiOptions.outputFormat = input.outputFormat;
            }
            const generated = await generateImage({
              model: openai.imageModel(IMAGE_MODEL),
              prompt: input.prompt,
              size: input.size ?? '1024x1024',
              providerOptions: {
                openai: openaiOptions
              }
            });
            return { base64: generated.image.base64 };
          }),

        embedText: (input) =>
          tryAi('embedText', 'openai', async () => {
            const { embed } = await import('ai');
            const { embedding } = await embed({
              model: openai.embeddingModel(
                // SAFETY: validated at boundary - type assertion is safe based on prior schema check.
                input.model as Parameters<typeof openai.textEmbeddingModel>[0]
              ),
              value: input.value,
              providerOptions: {
                openai: {
                  dimensions: input.dimensions
                }
              }
            });
            return embedding;
          })
      };
    })
  );
}
