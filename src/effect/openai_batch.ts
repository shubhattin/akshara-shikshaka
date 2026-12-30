import { Context, Effect, Layer, Option, Redacted, Schema } from 'effect';
import type { OpenAiBatchStatus } from '~/agents/image_batch';
import { AppConfig } from './config';
import { AiProviderError, BadRequestError } from './errors';

export type { OpenAiBatchStatus } from '~/agents/image_batch';

/** OpenAI's own model ID. */
export const OPENAI_BATCH_IMAGE_MODEL = 'gpt-image-2.5-sunburst' as const;

/**
 * Most images in one batch. A batch's results come as one file with every image in base64, read
 * into memory whole: more of them would run a Vercel function out of memory.
 */
export const OPENAI_IMAGE_BATCH_CHUNK_SIZE = 40;

export const OPENAI_BATCH_COMPLETION_WINDOW = '24h' as const;

const IMAGE_ENDPOINT = '/v1/images/generations' as const;

// ---------------------------------------------------------------- requests

const openAiImageBatchRequestSchema = Schema.Struct({
  custom_id: Schema.String.check(Schema.isPattern(/\S/)),
  prompt: Schema.String.check(Schema.isPattern(/\S/)),
  size: Schema.optional(Schema.Literals(['1024x1024', '1536x1024', '1024x1536', 'auto'])),
  quality: Schema.optional(Schema.Literals(['low', 'medium', 'high', 'auto'])),
  background: Schema.optional(Schema.Literals(['transparent', 'opaque', 'auto'])),
  output_format: Schema.optional(Schema.Literals(['webp', 'png', 'jpeg'])),
  /** 0–100, webp and jpeg only */
  output_compression: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))
  )
});
/** One image to generate; `custom_id` is how its result is told apart. */
export type OpenAiImageBatchRequest = typeof openAiImageBatchRequestSchema.Type;

export type OpenAiImageBatchLine = {
  custom_id: string;
  method: 'POST';
  url: typeof IMAGE_ENDPOINT;
  body: {
    model: typeof OPENAI_BATCH_IMAGE_MODEL;
    prompt: string;
    size: NonNullable<OpenAiImageBatchRequest['size']>;
    quality: NonNullable<OpenAiImageBatchRequest['quality']>;
    background: NonNullable<OpenAiImageBatchRequest['background']>;
    output_format: NonNullable<OpenAiImageBatchRequest['output_format']>;
    output_compression?: number;
  };
};

const decodeRequest = Schema.decodeUnknownSync(openAiImageBatchRequestSchema);

/** The line of a request in the batch's input file. Throws on a request OpenAI would refuse. */
export function buildImageBatchLine(input: OpenAiImageBatchRequest): OpenAiImageBatchLine {
  const request = decodeRequest(input);
  const background = request.background ?? 'transparent';
  const output_format = request.output_format ?? 'webp';
  if (background === 'transparent' && output_format === 'jpeg') {
    throw new Error(`${request.custom_id}: jpeg has no transparent background`);
  }
  if (request.output_compression !== undefined && output_format === 'png') {
    throw new Error(`${request.custom_id}: output_compression is only for webp and jpeg`);
  }
  return {
    custom_id: request.custom_id,
    method: 'POST',
    url: IMAGE_ENDPOINT,
    body: {
      model: OPENAI_BATCH_IMAGE_MODEL,
      prompt: request.prompt,
      size: request.size ?? '1024x1024',
      quality: request.quality ?? 'medium',
      background,
      output_format,
      // left out of the JSON when undefined
      output_compression: request.output_compression
    }
  };
}

/**
 * The input file of a batch. Throws when it has no request, more than
 * `OPENAI_IMAGE_BATCH_CHUNK_SIZE`, two of the same `custom_id`, or one OpenAI would refuse.
 */
export function buildImageBatchJsonl(requests: readonly OpenAiImageBatchRequest[]): string {
  if (requests.length === 0) throw new Error('An OpenAI batch needs at least one request');
  if (requests.length > OPENAI_IMAGE_BATCH_CHUNK_SIZE) {
    throw new Error(
      `An OpenAI batch takes at most ${OPENAI_IMAGE_BATCH_CHUNK_SIZE} images, not ${requests.length}`
    );
  }
  const seen = new Set<string>();
  for (const { custom_id } of requests) {
    if (seen.has(custom_id))
      throw new Error(`Duplicate custom_id in an OpenAI batch: ${custom_id}`);
    seen.add(custom_id);
  }
  return requests.map((request) => JSON.stringify(buildImageBatchLine(request))).join('\n');
}

// ---------------------------------------------------------------- results

export type OpenAiImageBatchUsage = {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
};

/** What became of one request. */
export type OpenAiImageBatchLineOutcome =
  | {
      ok: true;
      custom_id: string;
      b64_json: string;
      status_code: number;
      request_id?: string;
      usage?: OpenAiImageBatchUsage;
    }
  | {
      ok: false;
      /** Null when the line does not say which request it answers */
      custom_id: string | null;
      status_code?: number;
      error_code: string | null;
      error_message: string;
      request_id?: string;
    };

/**
 * A field that reads as undefined when it is missing, null, or not what we expect: an image is paid
 * for, so nothing around it may cost us the line.
 */
const lenient = <S extends Schema.Constraint>(schema: S) =>
  Schema.optional(
    Schema.NullishOr(schema).pipe(Schema.catchDecoding(() => Effect.succeedSome(undefined)))
  );

const lineErrorSchema = Schema.Struct({
  code: lenient(Schema.String),
  type: lenient(Schema.String),
  message: lenient(Schema.String)
});

/** A line of an output or error file. Unknown fields (`encrypted_edit_state`, …) are ignored. */
const outputLineSchema = Schema.fromJsonString(
  Schema.Struct({
    custom_id: lenient(Schema.String),
    response: lenient(
      Schema.Struct({
        status_code: lenient(Schema.Number),
        request_id: lenient(Schema.String),
        body: lenient(
          Schema.Struct({
            data: lenient(Schema.Array(Schema.Struct({ b64_json: lenient(Schema.String) }))),
            usage: lenient(
              Schema.Struct({
                input_tokens: lenient(Schema.Number),
                output_tokens: lenient(Schema.Number),
                total_tokens: lenient(Schema.Number)
              })
            ),
            error: lenient(lineErrorSchema)
          })
        )
      })
    ),
    error: lenient(lineErrorSchema)
  })
);
const decodeOutputLine = Schema.decodeUnknownOption(outputLineSchema);

type OutputLine = typeof outputLineSchema.Type;
type OutputUsage = NonNullable<NonNullable<NonNullable<OutputLine['response']>['body']>['usage']>;

const usageOf = (usage: OutputUsage): OpenAiImageBatchUsage => ({
  input_tokens: usage.input_tokens ?? undefined,
  output_tokens: usage.output_tokens ?? undefined,
  total_tokens: usage.total_tokens ?? undefined
});

/** Why a line without an image has none. */
function failureOf(line: OutputLine) {
  const status = line.response?.status_code;
  const error = line.response?.body?.error ?? line.error;
  const fallback =
    status == null
      ? 'OpenAI gave neither a response nor an error'
      : status >= 400
        ? `OpenAI answered with HTTP ${status}`
        : 'OpenAI answered without an image';
  return {
    error_code: error?.code ?? error?.type ?? null,
    error_message: error?.message || fallback
  };
}

function parseOutputLine(text: string): OpenAiImageBatchLineOutcome {
  const decoded = decodeOutputLine(text);
  if (Option.isNone(decoded)) {
    return {
      ok: false,
      custom_id: null,
      error_code: 'malformed_line',
      error_message: 'A line of the OpenAI batch results is not a JSON object'
    };
  }
  const line = decoded.value;
  const custom_id = line.custom_id || null;
  const status_code = line.response?.status_code ?? undefined;
  const request_id = line.response?.request_id ?? undefined;
  const body = line.response?.body;
  const b64_json = body?.data?.find((image) => image.b64_json)?.b64_json;

  if (custom_id === null) {
    return {
      ok: false,
      custom_id,
      status_code,
      error_code: 'missing_custom_id',
      error_message: 'A line of the OpenAI batch results has no custom_id',
      request_id
    };
  }
  if (b64_json && status_code !== undefined && status_code < 400) {
    return {
      ok: true,
      custom_id,
      b64_json,
      status_code,
      request_id,
      usage: body?.usage ? usageOf(body.usage) : undefined
    };
  }
  return { ok: false, custom_id, status_code, ...failureOf(line), request_id };
}

/**
 * The outcomes in an output or an error file, in the file's order (not that of the requests). Never
 * throws: a line that cannot be read is a failed outcome of its own.
 */
export const parseImageBatchOutputJsonl = (
  jsonlText: string
): readonly OpenAiImageBatchLineOutcome[] =>
  jsonlText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map(parseOutputLine);

// ---------------------------------------------------------------- polling

/** The batch will not change any more. Any of these may have results: see `downloadBatchResults`. */
export const isOpenAiBatchTerminal = (status: OpenAiBatchStatus): boolean =>
  status === 'completed' || status === 'failed' || status === 'expired' || status === 'cancelled';

/**
 * Seconds to wait before poll number `pollAttempt` (from 0), or null to stop polling. At most 96
 * QStash messages over 43 hours: past the 24h window, and well under the free plan's 1,000 a day.
 */
export function nextOpenAiPollDelaySeconds(pollAttempt: number): number | null {
  if (pollAttempt < 5) return 180;
  if (pollAttempt < 13) return 600;
  if (pollAttempt < 96) return 1800;
  return null;
}

// ---------------------------------------------------------------- service

export type OpenAiCreatedBatch = {
  batch_id: string;
  input_file_id: string;
  status: OpenAiBatchStatus;
};

export type OpenAiBatchSnapshot = {
  batch_id: string;
  status: OpenAiBatchStatus;
  input_file_id: string;
  output_file_id: string | null;
  error_file_id: string | null;
  request_counts: { total: number; completed: number; failed: number } | null;
  /** Why OpenAI refused the batch as a whole, one reason after another */
  errors: string | null;
};

type BatchErrorEntry = { code?: string; message?: string; line?: number | null };

const batchErrorsText = (errors: readonly BatchErrorEntry[] | undefined): string | null => {
  if (!errors || errors.length === 0) return null;
  return errors
    .map(({ code, message, line }) => {
      const text = [code, message].filter(Boolean).join(': ') || 'Unknown error';
      return line == null ? text : `${text} (line ${line})`;
    })
    .join('; ');
};

const tryOpenAi = <A>(operation: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => AiProviderError.make({ operation, provider: 'openai', cause })
  }).pipe(Effect.annotateLogs({ category: 'ai', operation, provider: 'openai' }));

/** Image generation through OpenAI's Batch API: half the price, done within 24 hours. */
export class OpenAiBatchClient extends Context.Service<
  OpenAiBatchClient,
  {
    /**
     * Start a batch of at most `OPENAI_IMAGE_BATCH_CHUNK_SIZE` images. A `BadRequestError` means
     * nothing was sent. `metadata` is kept with the batch at OpenAI (at most 16 keys).
     */
    readonly createImageBatch: (input: {
      requests: readonly OpenAiImageBatchRequest[];
      metadata?: Readonly<Record<string, string>>;
    }) => Effect.Effect<OpenAiCreatedBatch, AiProviderError | BadRequestError>;
    readonly retrieveBatch: (
      openaiBatchId: string
    ) => Effect.Effect<OpenAiBatchSnapshot, AiProviderError>;
    /**
     * The batch started with this `akshara_local_batch_id` in its metadata, looked for among the 50
     * newest; null when it is not one of them.
     */
    readonly findBatchByLocalId: (
      localBatchId: string
    ) => Effect.Effect<OpenAiCreatedBatch | null, AiProviderError>;
    /** Ask for a cancel: the batch is `cancelling` for up to 10 minutes. */
    readonly cancelBatch: (
      openaiBatchId: string
    ) => Effect.Effect<{ batch_id: string; status: OpenAiBatchStatus }, AiProviderError>;
    /**
     * The outcomes in the batch's files, whatever its status: an expired or cancelled batch still
     * has the images finished (and billed) before that. `outputs` may hold failed outcomes too.
     * A request that never ran may be in neither.
     */
    readonly downloadBatchResults: (
      snapshot: Pick<OpenAiBatchSnapshot, 'batch_id' | 'output_file_id' | 'error_file_id'>
    ) => Effect.Effect<
      {
        outputs: readonly OpenAiImageBatchLineOutcome[];
        errors: readonly OpenAiImageBatchLineOutcome[];
      },
      AiProviderError
    >;
  }
>()('OpenAiBatchClient') {
  static readonly Live = Layer.effect(OpenAiBatchClient)(
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const apiKey = Redacted.value(config.openaiApiKey);

      // The SDK is loaded by the calls that use it, not by every cold start.
      const loadSdk = async () => {
        const { default: OpenAI, toFile } = await import('openai');
        return { openai: new OpenAI({ apiKey }), toFile };
      };

      const downloadOutcomes = (operation: string, fileId: string | null) =>
        fileId === null
          ? Effect.succeed([])
          : tryOpenAi(operation, async () => {
              const { openai } = await loadSdk();
              const response = await openai.files.content(fileId);
              return parseImageBatchOutputJsonl(await response.text());
            });

      return {
        createImageBatch: Effect.fn('OpenAiBatchClient.createImageBatch')(function* ({
          requests,
          metadata
        }) {
          const jsonl = yield* Effect.try({
            try: () => buildImageBatchJsonl(requests),
            catch: (cause) =>
              BadRequestError.make({
                message: cause instanceof Error ? cause.message : 'Invalid image batch request'
              })
          });
          const file = yield* tryOpenAi('uploadBatchInput', async () => {
            const { openai, toFile } = await loadSdk();
            return openai.files.create({
              file: await toFile(Buffer.from(jsonl), 'image-batch.jsonl', {
                type: 'application/jsonl'
              }),
              purpose: 'batch'
            });
          });
          const batch = yield* tryOpenAi('createImageBatch', async () => {
            const { openai } = await loadSdk();
            return openai.batches.create(
              {
                input_file_id: file.id,
                endpoint: IMAGE_ENDPOINT,
                completion_window: OPENAI_BATCH_COMPLETION_WINDOW,
                metadata
              },
              // The SDK would send this again after a timeout or a 5xx, with no idempotency key: a
              // batch made by the first try would then be paid for twice, and never read.
              { maxRetries: 0 }
            );
          });
          return { batch_id: batch.id, input_file_id: file.id, status: batch.status };
        }),

        retrieveBatch: (openaiBatchId) =>
          tryOpenAi('retrieveBatch', async () => {
            const { openai } = await loadSdk();
            const batch = await openai.batches.retrieve(openaiBatchId);
            const counts = batch.request_counts;
            return {
              batch_id: batch.id,
              status: batch.status,
              input_file_id: batch.input_file_id,
              output_file_id: batch.output_file_id ?? null,
              error_file_id: batch.error_file_id ?? null,
              request_counts: counts
                ? { total: counts.total, completed: counts.completed, failed: counts.failed }
                : null,
              errors: batchErrorsText(batch.errors?.data)
            };
          }),

        findBatchByLocalId: (localBatchId) =>
          tryOpenAi('findBatchByLocalId', async () => {
            const { openai } = await loadSdk();
            const page = await openai.batches.list({ limit: 50 });
            const batch = page.data.find(
              ({ metadata }) => metadata?.akshara_local_batch_id === localBatchId
            );
            return batch
              ? { batch_id: batch.id, input_file_id: batch.input_file_id, status: batch.status }
              : null;
          }),

        cancelBatch: (openaiBatchId) =>
          tryOpenAi('cancelBatch', async () => {
            const { openai } = await loadSdk();
            const batch = await openai.batches.cancel(openaiBatchId);
            return { batch_id: batch.id, status: batch.status };
          }),

        downloadBatchResults: ({ output_file_id, error_file_id }) =>
          Effect.all(
            {
              outputs: downloadOutcomes('downloadBatchOutput', output_file_id),
              errors: downloadOutcomes('downloadBatchErrors', error_file_id)
            },
            { concurrency: 2 }
          )
      };
    })
  );
}
