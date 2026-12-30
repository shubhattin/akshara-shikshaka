import { Effect, Layer, Redacted, Schema } from 'effect';
import { describe, expect, it, layer } from '@effect/vitest';
import { afterEach, beforeEach, vi } from 'vitest';
import { OPENAI_BATCH_STATUSES } from '~/agents/image_batch';
import { AppConfig } from './config';
import {
  buildImageBatchJsonl,
  buildImageBatchLine,
  isOpenAiBatchTerminal,
  nextOpenAiPollDelaySeconds,
  OPENAI_BATCH_IMAGE_MODEL,
  OPENAI_IMAGE_BATCH_CHUNK_SIZE,
  OpenAiBatchClient,
  type OpenAiImageBatchRequest,
  parseImageBatchOutputJsonl
} from './openai_batch';

const request = (custom_id: string) => ({ custom_id, prompt: 'A red lotus' });
const requests = (count: number) => Array.from({ length: count }, (_, i) => request(`job-${i}`));

const jsonl = (...lines: object[]) => lines.map((line) => JSON.stringify(line)).join('\n');

const imageLine = (custom_id: string, b64_json = 'aW1n') => ({
  id: `batch_req_${custom_id}`,
  custom_id,
  response: {
    status_code: 200,
    request_id: `req_${custom_id}`,
    body: {
      created: 1,
      data: [{ b64_json }],
      usage: { input_tokens: 50, output_tokens: 1000, total_tokens: 1050 }
    }
  },
  error: null
});
const imageOutcome = (custom_id: string) => ({
  ok: true,
  custom_id,
  b64_json: 'aW1n',
  status_code: 200,
  request_id: `req_${custom_id}`,
  usage: { input_tokens: 50, output_tokens: 1000, total_tokens: 1050 }
});
const expiredLine = (custom_id: string) => ({
  id: `batch_req_${custom_id}`,
  custom_id,
  response: null,
  error: { code: 'batch_expired', message: 'This request could not be executed in time.' }
});
const expiredOutcome = (custom_id: string) => ({
  ok: false,
  custom_id,
  error_code: 'batch_expired',
  error_message: 'This request could not be executed in time.'
});

describe('buildImageBatchLine', () => {
  it('asks for a transparent medium-quality webp square by default', () => {
    expect(buildImageBatchLine(request('job-1'))).toEqual({
      custom_id: 'job-1',
      method: 'POST',
      url: '/v1/images/generations',
      body: {
        model: OPENAI_BATCH_IMAGE_MODEL,
        prompt: 'A red lotus',
        size: '1024x1024',
        quality: 'medium',
        background: 'transparent',
        output_format: 'webp'
      }
    });
  });

  it('takes other settings', () => {
    const settings = {
      size: '1536x1024',
      quality: 'high',
      background: 'opaque',
      output_format: 'jpeg',
      output_compression: 0
    } as const;
    expect(buildImageBatchLine({ ...request('job-1'), ...settings }).body).toMatchObject(settings);
  });

  it('refuses what OpenAI would refuse', () => {
    const build = (patch: Partial<OpenAiImageBatchRequest>) => () =>
      buildImageBatchLine({ ...request('job-1'), ...patch });
    expect(build({ custom_id: '' })).toThrow('custom_id');
    expect(build({ prompt: ' \n' })).toThrow('prompt');
    expect(build({ output_compression: 101 })).toThrow('output_compression');
    expect(build({ output_compression: 80, output_format: 'png' })).toThrow('webp and jpeg');
    expect(build({ output_format: 'jpeg' })).toThrow('transparent');
  });
});

describe('buildImageBatchJsonl', () => {
  it('writes one line per request, whatever the prompt holds', () => {
    const lines = buildImageBatchJsonl([
      { custom_id: 'a', prompt: 'कमल\n"lotus"' },
      request('b')
    ]).split('\n');
    expect(lines.map((line) => JSON.parse(line).custom_id)).toEqual(['a', 'b']);
    expect(JSON.parse(lines[0] ?? '').body.prompt).toBe('कमल\n"lotus"');
    expect(lines[0]).not.toContain('output_compression');
  });

  it('refuses none, too many, and repeated ids', () => {
    expect(() => buildImageBatchJsonl([])).toThrow('at least one');
    expect(() => buildImageBatchJsonl([request('a'), request('a')])).toThrow('Duplicate');
    expect(() => buildImageBatchJsonl(requests(OPENAI_IMAGE_BATCH_CHUNK_SIZE + 1))).toThrow(
      'at most 40'
    );
    expect(buildImageBatchJsonl(requests(OPENAI_IMAGE_BATCH_CHUNK_SIZE)).split('\n')).toHaveLength(
      OPENAI_IMAGE_BATCH_CHUNK_SIZE
    );
  });
});

describe('parseImageBatchOutputJsonl', () => {
  it('reads images, ignoring fields it does not know', () => {
    const line = imageLine('a');
    const extended = {
      ...line,
      added: true,
      response: {
        ...line.response,
        body: {
          ...line.response.body,
          data: [{ b64_json: 'aW1n', encrypted_edit_state: 'x' }],
          output_format: 'webp'
        }
      }
    };
    expect(parseImageBatchOutputJsonl(`${jsonl(extended, imageLine('b'))}\r\n\n`)).toEqual([
      imageOutcome('a'),
      imageOutcome('b')
    ]);
  });

  it('keeps an image whose other fields are not as expected', () => {
    const [outcome] = parseImageBatchOutputJsonl(
      jsonl({
        custom_id: 'a',
        response: {
          status_code: 200,
          request_id: 7,
          body: { data: [{ b64_json: 'aW1n' }], usage: { input_tokens: 'many', output_tokens: 9 } }
        },
        error: 'none'
      })
    );
    expect(outcome).toEqual({
      ok: true,
      custom_id: 'a',
      b64_json: 'aW1n',
      status_code: 200,
      usage: { output_tokens: 9 }
    });
  });

  it('reads the refused requests of an output file', () => {
    const refused = (custom_id: string, body: Schema.Json) => ({
      custom_id,
      response: { status_code: 400, request_id: 'req_1', body },
      error: null
    });
    expect(
      parseImageBatchOutputJsonl(
        jsonl(
          refused('a', { error: { code: 'moderation_blocked', message: 'Rejected', param: null } }),
          refused('b', { error: { code: null, type: 'server_error', message: 'Oops' } }),
          refused('c', '<html>')
        )
      )
    ).toEqual([
      {
        ok: false,
        custom_id: 'a',
        status_code: 400,
        error_code: 'moderation_blocked',
        error_message: 'Rejected',
        request_id: 'req_1'
      },
      {
        ok: false,
        custom_id: 'b',
        status_code: 400,
        error_code: 'server_error',
        error_message: 'Oops',
        request_id: 'req_1'
      },
      {
        ok: false,
        custom_id: 'c',
        status_code: 400,
        error_code: null,
        error_message: 'OpenAI answered with HTTP 400',
        request_id: 'req_1'
      }
    ]);
  });

  it('reads the lines of an error file', () => {
    expect(parseImageBatchOutputJsonl(jsonl(expiredLine('a')))).toEqual([expiredOutcome('a')]);
  });

  it('fails only the lines it cannot read', () => {
    const { custom_id: _id, ...anonymous } = imageLine('x');
    const outcomes = parseImageBatchOutputJsonl(
      [
        jsonl(imageLine('a')),
        '{"custom_id":"cut',
        'null',
        '[]',
        jsonl(anonymous),
        jsonl({ custom_id: 'empty', response: { status_code: 200, body: { data: [] } } }),
        jsonl({ custom_id: 'bare' }),
        jsonl(imageLine('z'))
      ].join('\n')
    );
    expect(outcomes.map((o) => [o.ok, o.custom_id, o.ok ? null : o.error_code])).toEqual([
      [true, 'a', null],
      [false, null, 'malformed_line'],
      [false, null, 'malformed_line'],
      [false, null, 'malformed_line'],
      [false, null, 'missing_custom_id'],
      [false, 'empty', null],
      [false, 'bare', null],
      [true, 'z', null]
    ]);
  });

  it('is empty for an empty file', () => {
    expect(parseImageBatchOutputJsonl('\n')).toEqual([]);
  });
});

describe('polling', () => {
  it('ends with a terminal status', () => {
    expect(OPENAI_BATCH_STATUSES.filter(isOpenAiBatchTerminal)).toEqual([
      'completed',
      'failed',
      'expired',
      'cancelled'
    ]);
  });

  it('slows down from 3 to 10 to 30 minutes, then stops', () => {
    expect([0, 4, 5, 12, 13, 95, 96].map(nextOpenAiPollDelaySeconds)).toEqual([
      180,
      180,
      600,
      600,
      1800,
      1800,
      null
    ]);
  });

  it('outlasts the 24h window', () => {
    let seconds = 0;
    for (let attempt = 0; ; attempt++) {
      const delay = nextOpenAiPollDelaySeconds(attempt);
      if (delay === null) break;
      seconds += delay;
    }
    expect(seconds).toBeGreaterThan(42 * 3600);
  });
});

// ---------------------------------------------------------------- service

const TestConfig = Layer.effect(AppConfig)(
  Effect.gen(function* () {
    const config = yield* AppConfig;
    return { ...config, openaiApiKey: Redacted.make('sk_batch_test') };
  })
).pipe(Layer.provide(AppConfig.Live));

const fetchMock = vi.fn<typeof fetch>();

/** Answers by `METHOD /path`; anything else is a 404. */
const answer = (routes: Record<string, () => Response>) =>
  fetchMock.mockImplementation(async (input, init) => {
    const { method, pathname } = callOf(input, init);
    return routes[`${method} ${pathname}`]?.() ?? new Response('no route', { status: 404 });
  });

const callOf = (...[input, init]: Parameters<typeof fetch>) => ({
  method: (init?.method ?? 'GET').toUpperCase(),
  pathname: new URL(input instanceof Request ? input.url : input).pathname
});
/** What was sent to OpenAI, without the `data:` URL the SDK fetches to test for uploads. */
const sent = () =>
  fetchMock.mock.calls
    .map(([input, init]) => ({ ...callOf(input, init), init }))
    .filter(({ pathname }) => pathname.startsWith('/v1/'));
const calls = () => sent().map(({ method, pathname }) => `${method} ${pathname}`);

const batch = {
  id: 'batch_1',
  object: 'batch',
  endpoint: '/v1/images/generations',
  input_file_id: 'file_in',
  completion_window: '24h',
  created_at: 1,
  status: 'validating'
};

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

layer(OpenAiBatchClient.Live.pipe(Layer.provide(TestConfig)))('OpenAiBatchClient', (it) => {
  it.effect('uploads the requests, then starts a batch of them', () =>
    Effect.gen(function* () {
      answer({
        'POST /v1/files': () => Response.json({ id: 'file_in' }),
        'POST /v1/batches': () => Response.json(batch)
      });
      const client = yield* OpenAiBatchClient;
      const created = yield* client.createImageBatch({
        requests: requests(2),
        metadata: { local_batch_id: '7' }
      });
      expect(created).toEqual({
        batch_id: 'batch_1',
        input_file_id: 'file_in',
        status: 'validating'
      });
      expect(calls()).toEqual(['POST /v1/files', 'POST /v1/batches']);

      const [upload, create] = sent().map(({ init }) => init);
      expect(new Headers(create?.headers).get('authorization')).toBe('Bearer sk_batch_test');
      const form = Schema.decodeUnknownSync(Schema.instanceOf(FormData))(upload?.body);
      expect(form.get('purpose')).toBe('batch');
      const file = Schema.decodeUnknownSync(Schema.instanceOf(File))(form.get('file'));
      expect(yield* Effect.promise(() => file.text())).toBe(buildImageBatchJsonl(requests(2)));
      expect(JSON.parse(String(create?.body))).toEqual({
        input_file_id: 'file_in',
        endpoint: '/v1/images/generations',
        completion_window: '24h',
        metadata: { local_batch_id: '7' }
      });
    })
  );

  it.effect('sends nothing when a request is wrong', () =>
    Effect.gen(function* () {
      const client = yield* OpenAiBatchClient;
      for (const wrong of [[], [request('a'), request('a')], [{ custom_id: 'a', prompt: '' }]]) {
        const error = yield* Effect.flip(client.createImageBatch({ requests: wrong }));
        expect(error._tag).toBe('BadRequestError');
        expect(error.message).not.toBe('');
      }
      expect(fetchMock).not.toHaveBeenCalled();
    })
  );

  it.effect('does not try again to start a batch, which could be paid for twice', () =>
    Effect.gen(function* () {
      answer({
        'POST /v1/files': () => Response.json({ id: 'file_in' }),
        'POST /v1/batches': () => new Response('down', { status: 503 })
      });
      const client = yield* OpenAiBatchClient;
      const error = yield* Effect.flip(client.createImageBatch({ requests: requests(1) }));
      expect(error).toMatchObject({
        _tag: 'AiProviderError',
        operation: 'createImageBatch',
        provider: 'openai'
      });
      expect(calls()).toEqual(['POST /v1/files', 'POST /v1/batches']);
    })
  );

  it.effect('reads where a batch stands', () =>
    Effect.gen(function* () {
      const client = yield* OpenAiBatchClient;
      answer({ 'GET /v1/batches/batch_1': () => Response.json(batch) });
      expect(yield* client.retrieveBatch('batch_1')).toEqual({
        batch_id: 'batch_1',
        status: 'validating',
        input_file_id: 'file_in',
        output_file_id: null,
        error_file_id: null,
        request_counts: null,
        errors: null
      });

      const request_counts = { total: 3, completed: 2, failed: 1 };
      answer({
        'GET /v1/batches/batch_1': () =>
          Response.json({
            ...batch,
            status: 'failed',
            output_file_id: 'file_out',
            error_file_id: 'file_err',
            request_counts,
            errors: {
              object: 'list',
              data: [{ code: 'invalid_json', message: 'Bad line', line: 2 }, { message: 'Other' }]
            }
          })
      });
      expect(yield* client.retrieveBatch('batch_1')).toMatchObject({
        status: 'failed',
        output_file_id: 'file_out',
        error_file_id: 'file_err',
        request_counts,
        errors: 'invalid_json: Bad line (line 2); Other'
      });
    })
  );

  it.effect('finds the batch started with one of our ids, if there is one', () =>
    Effect.gen(function* () {
      const other = { ...batch, id: 'batch_0', metadata: { akshara_local_batch_id: 'local-0' } };
      const ours = {
        ...batch,
        id: 'batch_7',
        input_file_id: 'file_7',
        status: 'in_progress',
        metadata: { akshara_local_batch_id: 'local-7' }
      };
      answer({
        'GET /v1/batches': () =>
          Response.json({
            object: 'list',
            // made elsewhere, without metadata
            data: [{ ...batch, metadata: null }, other, ours],
            has_more: true
          })
      });
      const client = yield* OpenAiBatchClient;
      expect(yield* client.findBatchByLocalId('local-7')).toEqual({
        batch_id: 'batch_7',
        input_file_id: 'file_7',
        status: 'in_progress'
      });
      const [listed] = fetchMock.mock.calls.map(([input]) =>
        String(input instanceof Request ? input.url : input)
      );
      expect(listed).toMatch(/\/v1\/batches\?limit=50$/);
      expect(yield* client.findBatchByLocalId('local-8')).toBeNull();
      expect(calls()).toEqual(['GET /v1/batches', 'GET /v1/batches']);
    })
  );

  it.effect('cancels a batch', () =>
    Effect.gen(function* () {
      answer({
        'POST /v1/batches/batch_1/cancel': () => Response.json({ ...batch, status: 'cancelling' })
      });
      const client = yield* OpenAiBatchClient;
      expect(yield* client.cancelBatch('batch_1')).toEqual({
        batch_id: 'batch_1',
        status: 'cancelling'
      });
    })
  );

  it.effect('downloads the images an expired batch did finish, and its errors', () =>
    Effect.gen(function* () {
      answer({
        'GET /v1/files/file_out/content': () => new Response(jsonl(imageLine('a'))),
        'GET /v1/files/file_err/content': () => new Response(jsonl(expiredLine('b')))
      });
      const client = yield* OpenAiBatchClient;
      const results = yield* client.downloadBatchResults({
        batch_id: 'batch_1',
        output_file_id: 'file_out',
        error_file_id: 'file_err'
      });
      expect(results).toEqual({ outputs: [imageOutcome('a')], errors: [expiredOutcome('b')] });
    })
  );

  it.effect('downloads only the files there are', () =>
    Effect.gen(function* () {
      const client = yield* OpenAiBatchClient;
      const none = { batch_id: 'batch_1', output_file_id: null, error_file_id: null };
      expect(yield* client.downloadBatchResults(none)).toEqual({ outputs: [], errors: [] });
      expect(fetchMock).not.toHaveBeenCalled();

      answer({ 'GET /v1/files/file_err/content': () => new Response(jsonl(expiredLine('b'))) });
      expect(yield* client.downloadBatchResults({ ...none, error_file_id: 'file_err' })).toEqual({
        outputs: [],
        errors: [expiredOutcome('b')]
      });
    })
  );

  it.effect('fails when a file cannot be downloaded, rather than report it empty', () =>
    Effect.gen(function* () {
      answer({});
      const client = yield* OpenAiBatchClient;
      const error = yield* Effect.flip(
        client.downloadBatchResults({
          batch_id: 'batch_1',
          output_file_id: 'file_out',
          error_file_id: null
        })
      );
      expect(error).toMatchObject({ _tag: 'AiProviderError', operation: 'downloadBatchOutput' });
    })
  );
});
