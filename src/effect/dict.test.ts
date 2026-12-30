import { Effect, Layer, Redacted, Schema } from 'effect';
import { describe, expect, it } from '@effect/vitest';
import { afterEach, beforeEach, vi } from 'vitest';
import { AppConfig, type AppConfigValues } from './config';
import {
  compactDictEntry,
  compactDictSearchResponse,
  compactFindWordsResponse,
  DictClient,
  formatCompactCandidatesForPrompt,
  type DictSearchResponse,
  type FindWordsResponse
} from './dict';
import { isKnownError, RedisError } from './errors';
import { RedisClient } from './redis';

const API_KEY = 'tsc_test_key';

/** The dictionaries' real answer for क, cut to three words. */
const FIND_WORDS: FindWordsResponse = {
  query: 'क',
  slp1: 'ka',
  effective_mode: 'prefix',
  tier_used: 'tier1',
  total_candidates: 5485,
  words: [
    {
      stem: 'कथा',
      slp1: 'kaTA',
      nominatives: [
        { form: 'कथा', linga: 'stri', vacana: 'eka', source: 'ashtadhyayi_shabda' },
        { form: 'कथा', linga: 'stri', vacana: 'eka', source: 'apte' }
      ],
      match_position: 'prefix',
      score: 14.77,
      commonness: 0.59,
      dict_count: 6,
      in_ashtadhyayi_shabda: true,
      dicts: ['mw', 'apte', 'macdonell', 'shabda-sagara', 'amarakosha', 'indowordnet'],
      glosses: [
        {
          dict: 'mw',
          headword: 'कथा',
          gloss:
            '1. f. (for 2. See col. 3) conversation, speech, talking together, ĀśvGṛ.; MBh.; Mn. &c. talk, mention ( [with gen. or more commonly with loc. and sometimes with ], what should one say of? how should one speak of? e.g., e…'
        },
        {
          dict: 'indowordnet',
          headword: 'कथा',
          gloss:
            'narrative, narration, story, tale — a message that tells the particulars of an act or occurrence or course of events; presented in writing or drama or cinema or as a radio or television program; "his narrative was intere…'
        },
        {
          dict: 'macdonell',
          headword: 'कथा',
          gloss:
            '1. ka-thā́, inter. ad. how? whence? why? uáthā kathā́ ca, howsoever. 2. kath-ā, f. conversation, talk, discussion about (lc., —˚); story, tale (about g. or —˚); mention, statement; Story ( personified); kā kathā, it is n…'
        },
        {
          dict: 'apte',
          headword: 'कथा',
          gloss:
            'A tale, story; U. 4 historical knowledge. 2 A fable, feigned story; H. Pr. 8. 3 An account, allusion, mention; Śi. 2. 40. 4 Talk, conversation, speech; Ś. 4. 1. 5 A variety of prose composition, often distinguished from;…'
        }
      ]
    },
    {
      stem: 'कटु',
      slp1: 'kawu',
      nominatives: [
        { form: 'कटु', linga: 'napumsaka', vacana: 'eka', source: 'ashtadhyayi_shabda' },
        { form: 'कटुः', linga: 'pum', vacana: 'eka', source: 'ashtadhyayi_shabda' },
        { form: 'कटुः', linga: 'stri', vacana: 'eka', source: 'ashtadhyayi_shabda' },
        { form: 'कट्वी', linga: 'stri', vacana: 'eka', source: 'vidyut' }
      ],
      match_position: 'prefix',
      score: 14.4,
      commonness: 0.47,
      dict_count: 6,
      in_ashtadhyayi_shabda: true,
      dicts: ['mw', 'apte', 'macdonell', 'shabda-sagara', 'amarakosha', 'indowordnet'],
      glosses: [
        {
          dict: 'amarakosha',
          headword: 'कटु',
          gloss:
            'तुवरस्तु कषायोऽस्त्री मधुरो लवणः कटुः । तिक्तोऽम्लश्च रसाः पुंसि तद्वत्सु षडमी त्रिषु ॥ कटुः, कटु, अकार्यम्, मत्सरः, तीक्ष्णः — रसभेदः, अकार्यम्, मत्सरः, तीक्ष्णः इत्यर्थेषु प्रयुज्यते'
        },
        {
          dict: 'shabda-sagara',
          headword: 'कटु',
          gloss:
            'mfn. (-टुः -टुः or -ट्वी -टु) 1. Pungent. 2. Fragrant. 3. Ill-scented. 4. Envious. 5. Fierce, impetuous, hot. 6. Displeasing, disagreeable. m. (-टुः) Pungency, a pungent or acrid taste. f. (-टुः or -ट्वी) 1. A medicinal pl…'
        }
      ]
    },
    {
      stem: 'किम्',
      slp1: 'kim',
      nominatives: [],
      match_position: 'contains',
      score: 9,
      commonness: 0.8,
      dict_count: 1,
      in_ashtadhyayi_shabda: false,
      dicts: ['amarakosha'],
      glosses: [{ dict: 'amarakosha', headword: 'किम्', gloss: 'किम् — प्रश्ने' }]
    }
  ]
};

const SEARCH: DictSearchResponse = {
  query: 'रामेण',
  mode: 'sa',
  results: [
    {
      dict: 'apte',
      dict_name: 'Apte',
      total: 7,
      entries: [
        { id: 1968591, headword: 'राम', match: 'form', text: 'Pleasing, delighting. '.repeat(50) }
      ]
    }
  ],
  forms: [{ form: 'रामेण', lemma: 'राम', root: null, analysis: 'पुमान् · तृतीया · एकः' }],
  did_you_mean: []
};

const RpcRequestSchema = Schema.fromJsonString(
  Schema.Struct({
    jsonrpc: Schema.Literal('2.0'),
    id: Schema.Number,
    method: Schema.Literal('tools/call'),
    params: Schema.Struct({
      name: Schema.String,
      arguments: Schema.Record(Schema.String, Schema.Unknown)
    })
  })
);

const fetchMock = vi.fn<typeof fetch>();

const answerText = (text: string, isError?: boolean) =>
  fetchMock.mockImplementation(async () =>
    Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }], isError } })
  );

const sentRequest = () => {
  const [url, init] = fetchMock.mock.calls[0] ?? [];
  return {
    url,
    headers: new Headers(init?.headers),
    ...Schema.decodeUnknownSync(RpcRequestSchema)(init?.body)
  };
};

const config = (dictMcpApiKey: AppConfigValues['dictMcpApiKey']) =>
  Layer.succeed(AppConfig)({
    dbUrl: Redacted.make(''),
    upstashRedisUrl: '',
    upstashRedisToken: Redacted.make(''),
    awsRegion: '',
    awsAccessKeyId: '',
    awsSecretAccessKey: Redacted.make(''),
    awsS3BucketName: '',
    openaiApiKey: Redacted.make(''),
    aiGatewayApiKey: undefined,
    turnstileSecretKey: undefined,
    betterAuthUrl: '',
    qstashUrl: undefined,
    qstashToken: Redacted.make(''),
    qstashCurrentSigningKey: Redacted.make(''),
    qstashNextSigningKey: Redacted.make(''),
    siteUrl: undefined,
    dictMcpApiKey,
    dictBaseUrl: 'https://dict.test',
    isQstashEnabled: false,
    isDev: false,
    isProd: false
  });

/** Redis as Upstash's client shows it: JSON in, parsed JSON out. */
const store = new Map<string, string>();
const writes: { key: string; ex: number | undefined }[] = [];
const MemoryRedis = Layer.succeed(RedisClient)({
  get: (key) => Effect.sync(() => JSON.parse(store.get(key) ?? 'null')),
  set: (key, value, options) =>
    Effect.sync(() => {
      writes.push({ key, ex: options?.ex });
      store.set(key, JSON.stringify(value));
    }),
  del: () => Effect.succeed(0)
});
const BrokenRedis = Layer.succeed(RedisClient)({
  get: () => Effect.fail(RedisError.make({ operation: 'get', cause: new Error('redis down') })),
  set: () => Effect.fail(RedisError.make({ operation: 'set', cause: new Error('redis down') })),
  del: () => Effect.succeed(0)
});

const client = (
  redis = MemoryRedis,
  apiKey: AppConfigValues['dictMcpApiKey'] = Redacted.make(API_KEY)
) => DictClient.Live.pipe(Layer.provide(Layer.merge(redis, config(apiKey))));

beforeEach(() => {
  fetchMock.mockReset();
  store.clear();
  writes.length = 0;
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const findKa = Effect.gen(function* () {
  const dict = yield* DictClient;
  return yield* dict.findWordsByAkshara({ q: 'क', limit: 25 });
});

describe('DictClient calls', () => {
  it.effect('fails as NOT_CONFIGURED without a key, and sends nothing', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(findKa);
      expect(error.reason).toBe('NOT_CONFIGURED');
      expect(isKnownError(error)).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    }).pipe(
      Effect.provide(
        DictClient.Live.pipe(Layer.provide(Layer.merge(MemoryRedis, config(undefined))))
      )
    )
  );

  it.effect('findWordsByAkshara posts a tools/call and decodes the words', () =>
    Effect.gen(function* () {
      answerText(JSON.stringify(FIND_WORDS));
      expect(yield* findKa).toEqual(FIND_WORDS);

      const request = sentRequest();
      expect(request.url).toBe('https://dict.test/api/mcp');
      expect(request.headers.get('authorization')).toBe(`Bearer ${API_KEY}`);
      expect(request.headers.get('accept')).toBe('application/json, text/event-stream');
      expect(request.headers.get('content-type')).toBe('application/json');
      expect(request.headers.get('user-agent')).toBe('akshara-server/1.0');
      expect(request.params).toEqual({
        name: 'find_words_by_akshara',
        arguments: { q: 'क', limit: 25 }
      });
    }).pipe(Effect.provide(client()))
  );

  it.effect('searchDictionaries shortens the articles', () =>
    Effect.gen(function* () {
      answerText(JSON.stringify({ ...SEARCH, slp1: ['rAmeRa'], searched: ['apte'] }));
      const dict = yield* DictClient;
      const found = yield* dict.searchDictionaries({ query: 'रामेण', dicts: ['apte'] });
      expect(found.results[0]?.entries[0]?.id).toBe(1968591);
      expect(found.results[0]?.entries[0]?.text.length).toBeLessThanOrEqual(400);
      expect(found.forms[0]?.lemma).toBe('राम');
      expect(sentRequest().params).toEqual({
        name: 'search_dictionaries',
        arguments: { query: 'रामेण', dicts: ['apte'] }
      });
    }).pipe(Effect.provide(client()))
  );

  it.effect('getEntry gives the article', () =>
    Effect.gen(function* () {
      const entry = {
        id: 7,
        headword: 'कमल',
        dict: 'mw',
        dict_name: 'MW',
        text: 'a lotus',
        truncated: false
      };
      answerText(JSON.stringify({ ...entry, sutra_id: null, dhatu_id: null }));
      const dict = yield* DictClient;
      expect(yield* dict.getEntry(7)).toEqual(entry);
      expect(sentRequest().params).toEqual({ name: 'get_entry', arguments: { id: 7 } });
    }).pipe(Effect.provide(client()))
  );

  it.effect('vidyutDecline splits the rows into forms', () =>
    Effect.gen(function* () {
      answerText(
        JSON.stringify({
          stem: 'अक्षि',
          linga: 'napumsaka',
          columns: 'eka | dvi | bahu',
          rows: ['प्रथमा: अक्षि | अक्षिणी | —', 'सम्बोधनम्: अक्षे / अक्षि | अक्षिणी | अक्षीणि'],
          page: '/vidyut/nama'
        })
      );
      const dict = yield* DictClient;
      expect(yield* dict.vidyutDecline({ stem: 'अक्षि', linga: 'napumsaka' })).toEqual({
        stem: 'अक्षि',
        linga: 'napumsaka',
        rows: [
          { vibhakti: 'प्रथमा', eka: ['अक्षि'], dvi: ['अक्षिणी'], bahu: [] },
          { vibhakti: 'सम्बोधनम्', eka: ['अक्षे', 'अक्षि'], dvi: ['अक्षिणी'], bahu: ['अक्षीणि'] }
        ]
      });
    }).pipe(Effect.provide(client()))
  );
});

describe('DictClient failures', () => {
  // it.live: the retry waits on the real clock
  it.live.each([
    [401, 'UNAUTHORIZED', 1],
    [403, 'FORBIDDEN', 1],
    [429, 'RATE_LIMITED', 1],
    [400, 'HTTP_ERROR', 1],
    [404, 'HTTP_ERROR', 1],
    [502, 'UNAVAILABLE', 2],
    [503, 'UNAVAILABLE', 2],
    [504, 'UNAVAILABLE', 2]
  ] as const)('HTTP %s is %s after %s request(s), and is not cached', ([status, reason, calls]) =>
    Effect.gen(function* () {
      fetchMock.mockImplementation(async () => Response.json({ error: 'no access' }, { status }));
      const error = yield* Effect.flip(findKa);
      expect(error).toMatchObject({
        _tag: 'DictError',
        operation: 'find_words_by_akshara',
        reason,
        httpStatus: status
      });
      expect(error.message).toContain('no access');
      expect(fetchMock).toHaveBeenCalledTimes(calls);
      expect(writes).toEqual([]);
    }).pipe(Effect.provide(client()))
  );

  it.live('a second try gets past a passing outage', () =>
    Effect.gen(function* () {
      answerText(JSON.stringify(FIND_WORDS));
      fetchMock.mockImplementationOnce(async () => new Response('<html>', { status: 503 }));
      expect((yield* findKa).words).toHaveLength(3);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    }).pipe(Effect.provide(client()))
  );

  it.live('retries a network failure once', () =>
    Effect.gen(function* () {
      fetchMock.mockRejectedValue(new TypeError('fetch failed'));
      expect((yield* Effect.flip(findKa)).reason).toBe('NETWORK');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    }).pipe(Effect.provide(client()))
  );

  it.effect('does not retry a timeout', () =>
    Effect.gen(function* () {
      fetchMock.mockRejectedValue(new DOMException('timed out', 'TimeoutError'));
      expect((yield* Effect.flip(findKa)).reason).toBe('TIMEOUT');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }).pipe(Effect.provide(client()))
  );

  it.effect('isError is a TOOL_ERROR with the reason of the tool', () =>
    Effect.gen(function* () {
      answerText('entry not found', true);
      const dict = yield* DictClient;
      const error = yield* Effect.flip(dict.getEntry(1));
      expect(error).toMatchObject({ reason: 'TOOL_ERROR', message: 'entry not found' });
    }).pipe(Effect.provide(client()))
  );

  it.effect('a JSON-RPC error is an RPC_ERROR', () =>
    Effect.gen(function* () {
      fetchMock.mockImplementation(async () =>
        Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'unknown tool' } })
      );
      const error = yield* Effect.flip(findKa);
      expect(error.reason).toBe('RPC_ERROR');
      expect(error.message).toContain('unknown tool');
    }).pipe(Effect.provide(client()))
  );

  it.effect.each([
    ['a page that is not JSON', async () => new Response('<html>')],
    [
      'no text block',
      async () => Response.json({ jsonrpc: '2.0', id: 1, result: { content: [] } })
    ],
    [
      'other JSON than the contract',
      async () => Response.json({ result: { content: [{ type: 'text', text: '{"words":[]}' }] } })
    ]
  ] as const)('%s is an INVALID_RESPONSE, and is not cached', ([, respond]) =>
    Effect.gen(function* () {
      fetchMock.mockImplementation(respond);
      expect((yield* Effect.flip(findKa)).reason).toBe('INVALID_RESPONSE');
      expect(writes).toEqual([]);
    }).pipe(Effect.provide(client()))
  );
});

describe('findWordsByAkshara cache', () => {
  it.effect('answers the same search again without a request, for a day', () =>
    Effect.gen(function* () {
      answerText(JSON.stringify(FIND_WORDS));
      const dict = yield* DictClient;
      yield* dict.findWordsByAkshara({ q: 'क', limit: 25 });
      expect(yield* dict.findWordsByAkshara({ limit: 25, q: ' क ' })).toEqual(FIND_WORDS);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(writes).toHaveLength(1);
      expect(writes[0]?.key).toMatch(/^dict:find_words:v1:https:\/\/dict\.test:/);
      expect(writes[0]?.ex).toBe(86_400);

      yield* dict.findWordsByAkshara({ q: 'क', limit: 10 });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    }).pipe(Effect.provide(client()))
  );

  it.effect('does not cache empty word lists for 24h', () =>
    Effect.gen(function* () {
      answerText(JSON.stringify({ ...FIND_WORDS, total_candidates: 0, words: [] }));
      const dict = yield* DictClient;
      yield* dict.findWordsByAkshara({ q: 'कॣ', limit: 25 });
      expect(writes).toEqual([]);
    }).pipe(Effect.provide(client()))
  );

  it.effect('works while Redis is down', () =>
    Effect.gen(function* () {
      answerText(JSON.stringify(FIND_WORDS));
      expect(yield* findKa).toEqual(FIND_WORDS);
    }).pipe(Effect.provide(client(BrokenRedis)))
  );

  it.effect('takes an unreadable cached value for a miss and replaces it', () =>
    Effect.gen(function* () {
      answerText(JSON.stringify(FIND_WORDS));
      yield* findKa;
      const key = writes[0]?.key ?? '';
      store.set(key, '{"old":"format"}');
      expect(yield* findKa).toEqual(FIND_WORDS);
      expect(JSON.parse(store.get(key) ?? 'null')).toEqual(FIND_WORDS);
    }).pipe(Effect.provide(client()))
  );
});

describe('compaction', () => {
  const compact = compactFindWordsResponse(FIND_WORDS);

  it('prefers Apte, then Macdonell, whatever their order', () => {
    const [apte, macdonell, ...rest] = compact.words[0]?.glosses ?? [];
    expect(apte).toMatch(/^A tale, story/);
    expect(macdonell).toMatch(/^1\. ka-thā́/);
    expect(rest).toEqual([]);
  });

  it('falls back to other English works, and to other languages only without English', () => {
    expect(compact.words[1]?.glosses).toHaveLength(1);
    expect(compact.words[1]?.glosses[0]).toContain('Pungent');
    expect(compact.words[2]?.glosses).toEqual(['किम् — प्रश्ने']);
  });

  it('keeps glosses to 120 characters, cut between words, without citations', () => {
    const glosses = compact.words.flatMap((word) => word.glosses);
    expect(Math.max(...glosses.map((gloss) => gloss.length))).toBeLessThanOrEqual(120);
    expect(glosses[0]).toMatch(/\p{L}…$/u);
    expect(glosses[0]).not.toMatch(/U\. 4|H\. Pr\.|Śi\./);
  });

  it('does not take a one-word meaning for a citation', () => {
    const [word] = FIND_WORDS.words;
    const glosses = [
      { dict: 'apte', headword: 'x', gloss: '1 Water; Ś. 1. 24. 3 Copper. 4 A drug.' },
      { dict: 'shabda-sagara', headword: 'x', gloss: '1. Pungent. 2. Fragrant.' }
    ];
    const words = word ? [{ ...word, glosses }] : [];
    expect(compactFindWordsResponse({ ...FIND_WORDS, words }).words[0]?.glosses).toEqual([
      '1 Water; Copper. 4 A drug.',
      '1. Pungent. 2. Fragrant.'
    ]);
  });

  it('gives up to 3 distinct nominatives', () => {
    expect(compact.words[0]?.nominatives).toEqual([{ form: 'कथा', linga: 'stri' }]);
    expect(compact.words[1]?.nominatives).toHaveLength(3);
  });

  it('is much smaller than the raw answer', () => {
    const raw = JSON.stringify(FIND_WORDS).length;
    expect(JSON.stringify(compact).length).toBeLessThan(raw * 0.4);
    expect(formatCompactCandidatesForPrompt(compact).length).toBeLessThan(raw * 0.3);
  });

  it('formats one line per word', () => {
    const lines = formatCompactCandidatesForPrompt(compact).split('\n');
    expect(lines).toHaveLength(5);
    expect(lines[0]).toContain('3 of 5485');
    expect(lines[2]?.split('\t').slice(0, 6)).toEqual([
      'कथा',
      'कथा f',
      'start',
      '14.8',
      '0.59',
      'y'
    ]);
    expect(lines[3]).toContain('कटु n, कटुः m, कटुः f');
    expect(lines[4]?.split('\t')).toEqual(['किम्', '-', 'inside', '9.0', '0.80', '-', 'किम् — प्रश्ने']);
  });

  it('says so when there are no words', () => {
    expect(formatCompactCandidatesForPrompt({ ...compact, words: [] })).toBe(
      'No dictionary candidates for क.'
    );
  });

  it('names the dictionaries it leaves out of a search', () => {
    const results = Array.from({ length: 10 }, (_, i) => ({
      dict: `d${i}`,
      dict_name: `D${i}`,
      total: 1,
      entries: []
    }));
    const search = compactDictSearchResponse({ ...SEARCH, results });
    expect(search.results).toHaveLength(8);
    expect(search.more_dicts).toEqual(['d8', 'd9']);
  });

  it('marks an entry it shortens as truncated', () => {
    const entry = { id: 1, headword: 'क', dict: 'mw', dict_name: 'MW', truncated: false };
    const long = compactDictEntry({ ...entry, text: 'word '.repeat(2_000) });
    expect(long.truncated).toBe(true);
    expect(long.text.length).toBeLessThanOrEqual(3_000);
    expect(compactDictEntry({ ...entry, text: 'short' })).toEqual({ ...entry, text: 'short' });
  });
});

describe('DictClient.getServerInfo', () => {
  it.effect('reports not configured when DICT_MCP_API_KEY is unset', () =>
    Effect.gen(function* () {
      const dict = yield* DictClient;
      const info = yield* dict.getServerInfo();
      expect(info).toEqual({
        endpoint: 'https://dict.test/api/mcp',
        configured: false,
        connected: false,
        error: 'DICT_MCP_API_KEY is not set',
        tools: []
      });
      expect(fetchMock).not.toHaveBeenCalled();
    }).pipe(
      Effect.provide(
        DictClient.Live.pipe(Layer.provide(Layer.merge(MemoryRedis, config(undefined))))
      )
    )
  );

  it.effect('fetches initialize + tools/list and caches the metadata', () =>
    Effect.gen(function* () {
      fetchMock.mockImplementation(async (_url, init) => {
        const raw = String(init?.body ?? '{}');
        if (raw.includes('"initialize"')) {
          return Response.json({
            jsonrpc: '2.0',
            id: 1,
            result: {
              protocolVersion: '2025-03-26',
              serverInfo: { name: 'sans-dict', version: '0.4.0' },
              instructions: 'Sanskrit dictionaries and grammar.'
            }
          });
        }
        return Response.json({
          jsonrpc: '2.0',
          id: 2,
          result: {
            tools: [
              { name: 'find_words_by_akshara', description: 'Find words' },
              { name: 'vidyut_meter', description: 'Identify meter' }
            ]
          }
        });
      });

      const dict = yield* DictClient;
      const first = yield* dict.getServerInfo();
      expect(first).toEqual({
        endpoint: 'https://dict.test/api/mcp',
        configured: true,
        connected: true,
        server_name: 'sans-dict',
        server_version: '0.4.0',
        instructions: 'Sanskrit dictionaries and grammar.',
        tools: [
          { name: 'find_words_by_akshara', description: 'Find words' },
          { name: 'vidyut_meter', description: 'Identify meter' }
        ]
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);

      const second = yield* dict.getServerInfo();
      expect(second).toEqual(first);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    }).pipe(Effect.provide(client()))
  );

  it.effect('returns connected=false cleanly when the server refuses auth', () =>
    Effect.gen(function* () {
      fetchMock.mockImplementation(
        async () => new Response(JSON.stringify({ error: 'invalid key' }), { status: 401 })
      );
      const dict = yield* DictClient;
      const info = yield* dict.getServerInfo();
      expect(info.configured).toBe(true);
      expect(info.connected).toBe(false);
      expect(info.error).toContain('HTTP 401');
      expect(info.tools).toEqual([]);
    }).pipe(Effect.provide(client()))
  );
});
