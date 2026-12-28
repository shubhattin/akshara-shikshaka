import { Context, Effect, Layer, Redacted } from 'effect';
import { createOpenAI, type OpenAIImageModelGenerationOptions } from '@ai-sdk/openai';
import { createGateway, gateway as defaultGateway } from '@ai-sdk/gateway';
import type { LanguageModel, TranscriptionModel } from 'ai';
import { z } from 'zod';
import { AppConfig } from './config';
import { PROMPT_METADATA_MODEL } from './gateway_models';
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

const promptFileMetaSchema = z.object({
  file_name: z
    .string()
    .describe(
      'A 3-4 word max file name for the image, preferrable 2-3 words. It should not contain any spaces. Do not add any file extension. These files are only for debugging purposes and not actual file names displayed to users. ' +
        'Words should be in lowercase, separated by underscores and no extra special characters. Eg: good_apple_image, cute_cat_image, etc. '
    ),
  description: z
    .string()
    .describe(
      'A short description of the image in English in a few words (max 4-5 words, preferrable 3 words). This will be used for searching, so keep it short and concise.'
    )
});

const promptMetadataSchema = promptFileMetaSchema.extend({
  image_prompt: z.string().describe('Image prompt for the word in English')
});

export type PromptMetadata = z.infer<typeof promptMetadataSchema>;

const EXISTING_PROMPT_SYSTEM =
  'Generate a file name and description for the image prompt provided' as const;

const IMAGE_PROMPT_SYSTEM = `
You have to generate an image prompt, file name and description for the word provided. 
The word comes with its English meaning. The meaning decides what the image shows: draw exactly that sense, and not any other sense the word can have. 
If there are several comma separated meanings, draw the first one and use the others only to make it clearer. Base the file name and description on the meaning too. 
Keep the image prompt, file names and description in Indian context even if in English. Use Indian concepts and Visualizations for the Words provided for respective Indian Languages. 
Only include references to Hindu Dharma, lifestyle, cities, culture, traditions, kings, etc and Indian culture in the image prompt. 
If the image shows a male person or deity (eg: ईश्वरः, रामः, ऋषिः), he must look clearly male, with a masculine face, build, clothes and ornaments, as the image model often makes male deities look feminine. State this in the image prompt too. A female person or deity must look clearly female in the same way. 
There can be helping objects in the image alongside with the image describing the main word, But the focus should be only the main word's image 
The image should be in picture book style, image used for illustations in books. 
No text should be added to the image: no letters, words or digits of any script, also not on books, boards, signs or in the background, as the image model often draws Indian letters wrong. State this in the image prompt too. 
If the meaning is itself a letter or a sound, show a teacher or a child reciting it aloud, and never writing, slates, books or paper. 
If the meaning is abstract (eg: this, alone, truth), show one simple scene which makes it clear. 
So Generate an image prompt and a file name for the provided word which we can then feed into the GPT-Image-2.5 model to generate the image. 
As the model GPT-Image-2.5 can understand the details well, so also include the deatils provided here in the image prompt alongside the prompt generated. 
Generate the image prompt, file name and description for the word as per the details provided above. These are the word details
` as const;

const imagePromptUserMessage = (input: {
  word: string;
  textEn: string;
  lang: string;
  wordScript: string;
}) =>
  `The word is "${input.word}" in the language ${input.lang}, the word provided is written in script ${input.wordScript}. Its meaning in English is "${input.textEn}".`;

export type GeneratePromptMetadataInput =
  | { readonly existingImagePrompt: string }
  | {
      readonly word: string;
      /** English meaning of the word (`text_lesson_words.text_en`): what the image shows. */
      readonly textEn: string;
      readonly lang: string;
      readonly wordScript: string;
    };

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
    readonly generatePromptMetadata: (
      input: GeneratePromptMetadataInput
    ) => Effect.Effect<PromptMetadata, AiProviderError>;
    readonly generateImage: (input: {
      prompt: string;
      size?: `${number}x${number}`;
      aspectRatio?: `${number}:${number}`;
      quality?: 'low' | 'medium' | 'high';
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

        generatePromptMetadata: (input) =>
          tryAi('generatePromptMetadata', 'gateway', async () => {
            const { generateText, Output } = await import('ai');
            if ('existingImagePrompt' in input) {
              const response = await generateText({
                model: gateway(PROMPT_METADATA_MODEL),
                output: Output.object({ schema: promptFileMetaSchema }),
                system: EXISTING_PROMPT_SYSTEM,
                prompt: input.existingImagePrompt
              });
              if (!response.output) {
                throw new Error('Empty prompt metadata response');
              }
              return {
                file_name: response.output.file_name,
                description: response.output.description,
                image_prompt: input.existingImagePrompt
              };
            }

            const response = await generateText({
              model: gateway(PROMPT_METADATA_MODEL),
              output: Output.object({ schema: promptMetadataSchema }),
              system: IMAGE_PROMPT_SYSTEM,
              prompt: imagePromptUserMessage(input)
            });
            if (!response.output) {
              throw new Error('Empty prompt metadata response');
            }
            return response.output;
          }),

        generateImage: (input) =>
          tryAi('generateImage', 'openai', async () => {
            const { generateImage } = await import('ai');
            const generated = await generateImage({
              model: openai.imageModel(IMAGE_MODEL),
              prompt: input.prompt,
              size: input.size ?? '1024x1024',
              aspectRatio: input.aspectRatio ?? '1:1',
              providerOptions: {
                openai: {
                  quality: input.quality ?? 'medium'
                } satisfies OpenAIImageModelGenerationOptions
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
