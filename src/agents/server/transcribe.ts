import { Effect } from 'effect';
import { experimental_transcribe as transcribe, NoTranscriptGeneratedError } from 'ai';
import { AiProvider } from '~/effect/ai';
import { AiProviderError } from '~/effect/errors';
import { TRANSCRIBE_FALLBACK_MODEL, TRANSCRIBE_PRIMARY_MODEL } from '~/effect/gateway_models';

/** Tried in order, through Vercel AI Gateway: the second only when the first fails. */
export const TRANSCRIBE_MODELS = [TRANSCRIBE_PRIMARY_MODEL, TRANSCRIBE_FALLBACK_MODEL] as const;

/** Uploads above this are refused (Vercel caps request bodies at 4.5 MB). */
export const MAX_TRANSCRIBE_BYTES = 4 * 1024 * 1024;

const transcribeWith = (model: string, audio: Uint8Array) =>
  Effect.gen(function* () {
    const ai = yield* AiProvider;
    return yield* Effect.tryPromise({
      try: async () => {
        try {
          const result = await transcribe({
            model: ai.transcriptionModel(model),
            audio,
            abortSignal: AbortSignal.timeout(60_000)
          });
          return result.text.trim();
        } catch (error) {
          // Silence (or nothing intelligible) is an empty transcript, not a failure to retry.
          if (NoTranscriptGeneratedError.isInstance(error)) return '';
          throw error;
        }
      },
      catch: (cause) =>
        AiProviderError.make({ operation: 'transcribeAudio', provider: 'gateway', cause })
    });
  }).pipe(Effect.annotateLogs({ category: 'ai', operation: 'transcribeAudio', model }));

/** Speech → text for the agent chat's voice input (a WAV recorded in the browser). */
export const transcribeAudio = Effect.fn('agents.transcribe_audio')(function* (audio: Blob) {
  const bytes = new Uint8Array(yield* Effect.promise(() => audio.arrayBuffer()));
  const [primary, fallback] = TRANSCRIBE_MODELS;
  const text = yield* transcribeWith(primary, bytes).pipe(
    Effect.catch((error) =>
      Effect.logWarning('Primary transcription model failed, falling back', error).pipe(
        Effect.andThen(transcribeWith(fallback, bytes))
      )
    )
  );
  return { text };
});
