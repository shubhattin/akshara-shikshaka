import { Context, Effect, Layer, Redacted, Schedule, Schema } from 'effect';
import { AppConfig } from './config';
import { DictError } from './errors';
import { reportSwallowedEffect } from './posthog_error';
import { RedisClient } from './redis';

/**
 * Client of the Sanskrit dictionaries' MCP server (`dict`, `POST /api/mcp`): stateless JSON-RPC,
 * every call a single POST answered with one JSON body.
 */

const REQUEST_TIMEOUT_MS = 15_000;
const MCP_INFO_TIMEOUT_MS = 5_000;
const RETRY_DELAY = '400 millis';
/** Cloudflare may refuse a runtime's default user agent. */
const USER_AGENT = 'akshara-server/1.0';

const FIND_WORDS_CACHE_PREFIX = 'dict:find_words:v1';
const FIND_WORDS_CACHE_TTL_S = 24 * 60 * 60;
const MCP_INFO_CACHE_PREFIX = 'dict:mcp_info:v1';
const MCP_INFO_CACHE_TTL_S = 6 * 60 * 60;
const MCP_INFO_ERROR_CACHE_TTL_S = 60;
const MCP_PROTOCOL_VERSION = '2025-03-26';

// --- Wire schemas --------------------------------------------------------------------------------

const DictLingaSchema = Schema.Literals(['pum', 'stri', 'napumsaka']);
export type DictLinga = typeof DictLingaSchema.Type;

export const FindWordsResponseSchema = Schema.Struct({
  query: Schema.String,
  slp1: Schema.String,
  /** `prefix` | `contains` | `prefix+contains` */
  effective_mode: Schema.String,
  /** `tier1` | `tier1+tier2` | `custom` */
  tier_used: Schema.String,
  total_candidates: Schema.Number,
  /** Best first */
  words: Schema.Array(
    Schema.Struct({
      stem: Schema.String,
      slp1: Schema.String,
      /** Empty for indeclinables, roots and words of unknown gender */
      nominatives: Schema.Array(
        Schema.Struct({
          form: Schema.String,
          /** null: not known, or the same in all genders */
          linga: Schema.NullOr(DictLingaSchema),
          /** `eka`; `dvi` | `bahu` only for a word without a singular */
          vacana: Schema.String,
          /** `ashtadhyayi_shabda` | `apte` | `vidyut` (generated) */
          source: Schema.String
        })
      ),
      match_position: Schema.Literals(['prefix', 'contains']),
      score: Schema.Number,
      commonness: Schema.Number,
      dict_count: Schema.Number,
      in_ashtadhyayi_shabda: Schema.Boolean,
      dicts: Schema.Array(Schema.String),
      glosses: Schema.Array(
        Schema.Struct({ dict: Schema.String, headword: Schema.String, gloss: Schema.String })
      )
    })
  )
});
export type FindWordsResponse = typeof FindWordsResponseSchema.Type;

const SearchResponseSchema = Schema.Struct({
  query: Schema.String,
  mode: Schema.Literals(['sa', 'en']),
  results: Schema.Array(
    Schema.Struct({
      dict: Schema.String,
      dict_name: Schema.String,
      /** All hits in this dictionary; `entries` are the first of them */
      total: Schema.Number,
      entries: Schema.Array(
        Schema.Struct({
          id: Schema.Number,
          headword: Schema.String,
          match: Schema.String,
          text: Schema.String
        })
      )
    })
  ),
  /** Readings of the query as an inflected form */
  forms: Schema.Array(
    Schema.Struct({
      form: Schema.String,
      lemma: Schema.String,
      root: Schema.NullOr(Schema.String),
      analysis: Schema.String
    })
  ),
  did_you_mean: Schema.Array(Schema.String)
});
export type DictSearchResponse = typeof SearchResponseSchema.Type;

const EntrySchema = Schema.Struct({
  id: Schema.Number,
  headword: Schema.String,
  dict: Schema.String,
  dict_name: Schema.String,
  text: Schema.String,
  truncated: Schema.Boolean
});
export type DictEntry = typeof EntrySchema.Type;

const DeclensionSchema = Schema.Struct({
  stem: Schema.String,
  linga: DictLingaSchema,
  /** `प्रथमा: रामः | रामौ | रामाः`; alternatives as `a / b`, a missing form as `—` */
  rows: Schema.Array(Schema.String.check(Schema.isPattern(/^[^:|]+:[^|]+\|[^|]+\|[^|]+$/))).check(
    Schema.isMinLength(1)
  )
});

const RpcResponseSchema = Schema.Struct({
  result: Schema.optional(
    Schema.Struct({
      content: Schema.Array(
        Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) })
      ),
      isError: Schema.optional(Schema.Boolean)
    })
  ),
  error: Schema.optional(Schema.Struct({ code: Schema.Number, message: Schema.String }))
});
const McpInitializeResponseSchema = Schema.Struct({
  result: Schema.optional(
    Schema.Struct({
      protocolVersion: Schema.optional(Schema.String),
      serverInfo: Schema.optional(
        Schema.Struct({
          name: Schema.String,
          version: Schema.optional(Schema.String)
        })
      ),
      instructions: Schema.optional(Schema.String)
    })
  ),
  error: Schema.optional(Schema.Struct({ code: Schema.Number, message: Schema.String }))
});
const McpToolSchema = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String)
});
const McpToolsListResponseSchema = Schema.Struct({
  result: Schema.optional(
    Schema.Struct({
      tools: Schema.Array(McpToolSchema)
    })
  ),
  error: Schema.optional(Schema.Struct({ code: Schema.Number, message: Schema.String }))
});
const CachedServerMetadataSchema = Schema.Struct({
  connected: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.String),
  server_name: Schema.optional(Schema.String),
  server_version: Schema.optional(Schema.String),
  instructions: Schema.optional(Schema.String),
  tools: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      description: Schema.String
    })
  )
});
const decodeRpcResponse = Schema.decodeUnknownEffect(Schema.fromJsonString(RpcResponseSchema));
const decodeMcpInitializeResponse = Schema.decodeUnknownEffect(
  Schema.fromJsonString(McpInitializeResponseSchema)
);
const decodeMcpToolsListResponse = Schema.decodeUnknownEffect(
  Schema.fromJsonString(McpToolsListResponseSchema)
);
const decodeHttpError = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ error: Schema.String }))
);
const decodeCachedWords = Schema.decodeUnknownEffect(FindWordsResponseSchema);
const decodeCachedServerMetadata = Schema.decodeUnknownEffect(CachedServerMetadataSchema);

// --- Inputs and results --------------------------------------------------------------------------

export type FindWordsParams = {
  /** Varṇa, akṣara or syllable, in Devanagari or SLP1 */
  readonly q: string;
  readonly mode?: 'prefer_prefix' | 'prefix' | 'contains';
  readonly allow_conjunct?: boolean;
  readonly exclude_jnya?: boolean;
  /** Comma-separated slugs */
  readonly dicts?: string;
  readonly min_len?: number;
  readonly max_len?: number;
  /** Default 25, max 60 */
  readonly limit?: number;
  readonly with_nominative?: boolean;
};

export type SearchDictionariesParams = {
  readonly query: string;
  /** Slugs; all works when left out */
  readonly dicts?: readonly string[];
  readonly mode?: 'sa' | 'en';
  /** Hits per dictionary (default 5, max 20) */
  readonly limit?: number;
};

export type VidyutDeclineParams = { readonly stem: string; readonly linga: DictLinga };

export type CompactWord = {
  readonly stem: string;
  readonly nominatives: readonly { readonly form: string; readonly linga: DictLinga | null }[];
  readonly match_position: 'prefix' | 'contains';
  readonly score: number;
  readonly commonness: number;
  readonly in_ashtadhyayi_shabda: boolean;
  /** Best first: Apte, then Macdonell, then the other English dictionaries */
  readonly glosses: readonly string[];
};

export type CompactFindWordsResult = {
  readonly query: string;
  readonly effective_mode: string;
  readonly tier_used: string;
  readonly total_candidates: number;
  readonly words: readonly CompactWord[];
};

export type CompactDictSearchResult = DictSearchResponse & {
  /** Dictionaries that have hits too, left out for length: search them by slug */
  readonly more_dicts: readonly string[];
};

export type DeclensionRow = {
  /** Devanagari case name, `प्रथमा` first */
  readonly vibhakti: string;
  /** Alternative forms; empty when there is none */
  readonly eka: readonly string[];
  readonly dvi: readonly string[];
  readonly bahu: readonly string[];
};

export type Declension = {
  readonly stem: string;
  readonly linga: DictLinga;
  readonly rows: readonly DeclensionRow[];
};

export type DictMcpTool = {
  readonly name: string;
  readonly description: string;
};

export type DictMcpServerInfo = {
  readonly endpoint: string;
  readonly configured: boolean;
  readonly connected: boolean;
  readonly error?: string;
  readonly server_name?: string;
  readonly server_version?: string;
  readonly instructions?: string;
  readonly tools: readonly DictMcpTool[];
};

// --- Compaction ----------------------------------------------------------------------------------

const MAX_NOMINATIVES = 3;
const MAX_GLOSSES = 2;
const GLOSS_CHARS = 120;
/** The prompt block shows one gloss per word, shorter than the compact result's. */
const PROMPT_GLOSS_CHARS = 80;
const SEARCH_TEXT_CHARS = 400;
const SEARCH_MAX_DICTS = 8;
const SEARCH_MAX_FORMS = 8;
const ENTRY_TEXT_CHARS = 3_000;

/** Dictionaries that explain in English, best for a short gloss first. */
const ENGLISH_DICTS = ['apte', 'macdonell', 'mw', 'indowordnet', 'shabda-sagara', 'bhsd'];

/** At most `max` characters, `…` included, cut between words where there is a space to cut at. */
const truncateText = (text: string, max: number): string => {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const cut = trimmed.slice(0, max - 1);
  // the cut may already fall between two words
  const lastSpace = /\s/.test(trimmed.charAt(max - 1)) ? cut.length : cut.search(/\s\S*$/);
  const kept = lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut;
  return `${kept.replace(/[\s,;:([\uD800-\uDBFF]+$/, '')}…`;
};

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/**
 * Where Apte quotes a sense from: `; Śi. 1. 45`, `; H. Pr. 8. 3`, `[ Uṇ. 4. 2 ]`. Only after such
 * punctuation: in `3 Copper. 4 Water` the same shape is a meaning and the next sense's number.
 */
const APTE_CITATION = /(?<=[;,[]\s*)(?:\p{Lu}\p{L}*\.\s*)+\d+(?:[.,]\s*\d+)*\.?/gu;

/** One line of meaning; Apte's citations go, with the brackets and separators they leave. */
const cleanGloss = (dict: string, gloss: string): string =>
  dict === 'apte'
    ? oneLine(
        gloss
          .replace(APTE_CITATION, '')
          .replace(/[[(][\s,;.]*[\])]/g, '')
          .replace(/[;,](?:\s*[;,])+/g, ';')
      ).replace(/^[\s,;.]+|[\s,;:]+$/g, '')
    : oneLine(gloss);

/** English glosses, best dictionary first; those in other languages only when there is no English. */
const pickGlosses = (glosses: FindWordsResponse['words'][number]['glosses']): string[] => {
  const usable = glosses
    .map(({ dict, gloss }) => ({ dict, gloss: cleanGloss(dict, gloss) }))
    .filter(({ gloss }) => gloss.length > 0);
  const english = ENGLISH_DICTS.flatMap((dict) => usable.filter((gloss) => gloss.dict === dict));
  return (english.length > 0 ? english : usable)
    .slice(0, MAX_GLOSSES)
    .map(({ gloss }) => truncateText(gloss, GLOSS_CHARS));
};

/** The word finder's answer without what a model has no use for. */
export const compactFindWordsResponse = (response: FindWordsResponse): CompactFindWordsResult => ({
  query: response.query,
  effective_mode: response.effective_mode,
  tier_used: response.tier_used,
  total_candidates: response.total_candidates,
  words: response.words.map((word) => ({
    stem: word.stem,
    nominatives: word.nominatives
      .filter(
        ({ form, linga }, index, all) =>
          all.findIndex((other) => other.form === form && other.linga === linga) === index
      )
      .slice(0, MAX_NOMINATIVES)
      .map(({ form, linga }) => ({ form, linga })),
    match_position: word.match_position,
    score: word.score,
    commonness: word.commonness,
    in_ashtadhyayi_shabda: word.in_ashtadhyayi_shabda,
    glosses: pickGlosses(word.glosses)
  }))
});

const LINGA_LABEL = { pum: 'm', stri: 'f', napumsaka: 'n' } as const satisfies Record<
  DictLinga,
  string
>;

/** The candidates as a block of tab-separated lines for a prompt, one word per line. */
export const formatCompactCandidatesForPrompt = (result: CompactFindWordsResult): string => {
  if (result.words.length === 0) return `No dictionary candidates for ${result.query}.`;
  const rows = result.words.map((word) =>
    [
      word.stem,
      word.nominatives
        .map(({ form, linga }) => (linga ? `${form} ${LINGA_LABEL[linga]}` : form))
        .join(', ') || '-',
      word.match_position === 'prefix' ? 'start' : 'inside',
      word.score.toFixed(1),
      word.commonness.toFixed(2),
      word.in_ashtadhyayi_shabda ? 'y' : '-',
      truncateText(word.glosses[0] ?? '-', PROMPT_GLOSS_CHARS)
    ].join('\t')
  );
  return [
    `Dictionary candidates for ${result.query}: ${result.words.length} of ${result.total_candidates}, best first (${result.effective_mode}, ${result.tier_used})`,
    ['stem', 'nominative', 'match', 'score', 'commonness', 'curated', 'gloss'].join('\t'),
    ...rows
  ].join('\n');
};

/** Search hits with their articles shortened; `getEntry` has the longer text. */
export const compactDictSearchResponse = (
  response: DictSearchResponse
): CompactDictSearchResult => ({
  ...response,
  results: response.results.slice(0, SEARCH_MAX_DICTS).map((group) => ({
    ...group,
    entries: group.entries.map((entry) => ({
      ...entry,
      text: truncateText(entry.text, SEARCH_TEXT_CHARS)
    }))
  })),
  forms: response.forms.slice(0, SEARCH_MAX_FORMS),
  more_dicts: response.results.slice(SEARCH_MAX_DICTS).map(({ dict }) => dict)
});

export const compactDictEntry = (entry: DictEntry): DictEntry => ({
  ...entry,
  text: truncateText(entry.text, ENTRY_TEXT_CHARS),
  truncated: entry.truncated || entry.text.trim().length > ENTRY_TEXT_CHARS
});

const parseForms = (cell = ''): string[] =>
  cell
    .split('/')
    .map((form) => form.trim())
    .filter((form) => form.length > 0 && form !== '—');

const parseDeclensionRow = (row: string): DeclensionRow => {
  const [vibhakti = '', cells = ''] = row.split(':');
  const [eka, dvi, bahu] = cells.split('|');
  return {
    vibhakti: vibhakti.trim(),
    eka: parseForms(eka),
    dvi: parseForms(dvi),
    bahu: parseForms(bahu)
  };
};

// --- Transport -----------------------------------------------------------------------------------

const reasonForStatus = (status: number): DictError['reason'] => {
  switch (status) {
    case 401:
      return 'UNAUTHORIZED';
    case 403:
      return 'FORBIDDEN';
    case 429:
      return 'RATE_LIMITED';
    case 502:
    case 503:
    case 504:
      return 'UNAVAILABLE';
    default:
      return 'HTTP_ERROR';
  }
};

/** A timeout is not retried: the caller has waited long enough. */
const isTransient = (error: DictError): boolean =>
  error.reason === 'UNAVAILABLE' || error.reason === 'NETWORK';

const invalidResponse = (tool: string) => (cause: Schema.SchemaError) =>
  DictError.make({
    operation: tool,
    reason: 'INVALID_RESPONSE',
    message: `The dictionary's answer to ${tool} is not in the expected format`,
    cause
  });

const makeToolCaller = (config: {
  readonly dictMcpApiKey: Redacted.Redacted<string> | undefined;
  readonly dictBaseUrl: string;
}) => {
  const requireApiKey = Effect.fn('DictClient.requireApiKey')(function* (tool: string) {
    if (config.dictMcpApiKey) return config.dictMcpApiKey;
    return yield* DictError.make({
      operation: tool,
      reason: 'NOT_CONFIGURED',
      message: 'DICT_MCP_API_KEY is not set: the Sanskrit dictionaries cannot be used'
    });
  });

  const post = Effect.fn('DictClient.post')(function* (
    tool: string,
    body: string,
    timeoutMs = REQUEST_TIMEOUT_MS
  ) {
    const apiKey = yield* requireApiKey(tool);
    const response = yield* Effect.tryPromise({
      try: async (signal) => {
        const res = await fetch(`${config.dictBaseUrl}/api/mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${Redacted.value(apiKey)}`,
            'User-Agent': USER_AGENT
          },
          body,
          signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
        });
        return { ok: res.ok, status: res.status, text: await res.text() };
      },
      catch: (cause) => {
        const timedOut = cause instanceof Error && cause.name === 'TimeoutError';
        return DictError.make({
          operation: tool,
          reason: timedOut ? 'TIMEOUT' : 'NETWORK',
          message: timedOut
            ? `The dictionary did not answer ${tool} in ${timeoutMs / 1000} s`
            : `The dictionary could not be reached for ${tool}`,
          cause
        });
      }
    });
    if (response.ok) return response.text;

    // a proxy's error page has no such field
    const detail = yield* decodeHttpError(response.text).pipe(
      Effect.map(({ error }) => `: ${truncateText(oneLine(error), 200)}`),
      Effect.orElseSucceed(() => '')
    );
    return yield* DictError.make({
      operation: tool,
      reason: reasonForStatus(response.status),
      message: `The dictionary refused ${tool} (HTTP ${response.status}${detail})`,
      httpStatus: response.status
    });
  });

  /** Runs a tool and decodes the JSON in its text block. */
  const callTool = Effect.fn('DictClient.callTool')(function* <A>(
    tool: string,
    args:
      | FindWordsParams
      | SearchDictionariesParams
      | VidyutDeclineParams
      | { readonly id: number },
    schema: Schema.ConstraintDecoder<A>
  ) {
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: tool, arguments: args }
    });
    const text = yield* post(tool, body).pipe(
      Effect.retry({ while: isTransient, times: 1, schedule: Schedule.spaced(RETRY_DELAY) })
    );
    const { result, error } = yield* decodeRpcResponse(text).pipe(
      Effect.mapError(invalidResponse(tool))
    );
    if (error) {
      return yield* DictError.make({
        operation: tool,
        reason: 'RPC_ERROR',
        message: `The dictionary refused ${tool} (${error.code}: ${error.message})`
      });
    }
    const output = result?.content.find(({ type }) => type === 'text')?.text;
    if (result?.isError) {
      return yield* DictError.make({
        operation: tool,
        reason: 'TOOL_ERROR',
        message: output || `${tool} failed`
      });
    }
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(output).pipe(
      Effect.mapError(invalidResponse(tool))
    );
  });

  const fetchServerMetadata = Effect.fn('DictClient.fetchServerMetadata')(function* () {
    const initBody = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'akshara', version: '1.0' }
      }
    });
    const listBody = JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {}
    });
    const [initText, listText] = yield* Effect.all(
      [
        post('initialize', initBody, MCP_INFO_TIMEOUT_MS),
        post('tools/list', listBody, MCP_INFO_TIMEOUT_MS)
      ],
      { concurrency: 'unbounded' }
    );
    const initRpc = yield* decodeMcpInitializeResponse(initText).pipe(
      Effect.mapError(invalidResponse('initialize'))
    );
    if (initRpc.error) {
      return yield* DictError.make({
        operation: 'initialize',
        reason: 'RPC_ERROR',
        message: `The dictionary refused initialize (${initRpc.error.code}: ${initRpc.error.message})`
      });
    }
    const listRpc = yield* decodeMcpToolsListResponse(listText).pipe(
      Effect.mapError(invalidResponse('tools/list'))
    );
    if (listRpc.error) {
      return yield* DictError.make({
        operation: 'tools/list',
        reason: 'RPC_ERROR',
        message: `The dictionary refused tools/list (${listRpc.error.code}: ${listRpc.error.message})`
      });
    }
    return {
      server_name: initRpc.result?.serverInfo?.name,
      server_version: initRpc.result?.serverInfo?.version,
      instructions: initRpc.result?.instructions,
      tools: (listRpc.result?.tools ?? []).map((t) => ({
        name: t.name,
        description: t.description ?? ''
      }))
    };
  });

  return { requireApiKey, callTool, fetchServerMetadata };
};

/** Same key for the same search and origin, however its parameters are ordered or spelled. */
const findWordsCacheKey = (baseUrl: string, params: FindWordsParams): string =>
  `${FIND_WORDS_CACHE_PREFIX}:${baseUrl}:${JSON.stringify([
    params.q,
    params.mode ?? null,
    params.allow_conjunct ?? null,
    params.exclude_jnya ?? null,
    params.dicts ?? null,
    params.min_len ?? null,
    params.max_len ?? null,
    params.limit ?? null,
    params.with_nominative ?? null
  ])}`;

export class DictClient extends Context.Service<
  DictClient,
  {
    /**
     * Common words that show a varṇa, akṣara or syllable. Kept in Redis for a day.
     * For a model, pass it through `compactFindWordsResponse`.
     */
    readonly findWordsByAkshara: (
      params: FindWordsParams
    ) => Effect.Effect<FindWordsResponse, DictError>;
    /** Dictionary lookup, articles shortened. */
    readonly searchDictionaries: (
      params: SearchDictionariesParams
    ) => Effect.Effect<CompactDictSearchResult, DictError>;
    /** One article by the id a search gave; an unknown id is a `TOOL_ERROR`. */
    readonly getEntry: (id: number) => Effect.Effect<DictEntry, DictError>;
    /** All forms of a stem in one gender, generated by the grammar. */
    readonly vidyutDecline: (params: VidyutDeclineParams) => Effect.Effect<Declension, DictError>;
    /** MCP server metadata (name, prompt/instructions, all tools) for the Context inspector. */
    readonly getServerInfo: () => Effect.Effect<DictMcpServerInfo>;
  }
>()('DictClient') {
  static readonly Live = Layer.effect(DictClient)(
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const redis = yield* RedisClient;
      const { requireApiKey, callTool, fetchServerMetadata } = makeToolCaller(config);
      const endpoint = `${config.dictBaseUrl}/api/mcp`;
      const serverInfoCacheKey = `${MCP_INFO_CACHE_PREFIX}:${config.dictBaseUrl}`;

      /** A cache that fails, or holds an older format, is a miss. */
      const readCachedWords = (key: string) =>
        redis.get(key).pipe(
          Effect.flatMap((cached) =>
            cached === null ? Effect.succeed(null) : decodeCachedWords(cached)
          ),
          Effect.catch((error) =>
            reportSwallowedEffect(error, 'dict.cache_get').pipe(Effect.as(null))
          )
        );

      const writeCachedWords = (key: string, words: FindWordsResponse) =>
        redis.set(key, words, { ex: FIND_WORDS_CACHE_TTL_S }).pipe(
          Effect.catch((error) => reportSwallowedEffect(error, 'dict.cache_set')),
          Effect.asVoid
        );

      const readCachedServerInfo = () =>
        redis.get(serverInfoCacheKey).pipe(
          Effect.flatMap((cached) =>
            cached === null ? Effect.succeed(null) : decodeCachedServerMetadata(cached)
          ),
          Effect.catch((error) =>
            reportSwallowedEffect(error, 'dict.mcp_info_cache_get').pipe(Effect.as(null))
          )
        );

      const writeCachedServerInfo = (
        meta: typeof CachedServerMetadataSchema.Type,
        ttlSeconds = MCP_INFO_CACHE_TTL_S
      ) =>
        redis.set(serverInfoCacheKey, meta, { ex: ttlSeconds }).pipe(
          Effect.catch((error) => reportSwallowedEffect(error, 'dict.mcp_info_cache_set')),
          Effect.asVoid
        );

      return {
        findWordsByAkshara: Effect.fn('DictClient.findWordsByAkshara')(function* (
          input: FindWordsParams
        ) {
          const tool = 'find_words_by_akshara';
          yield* requireApiKey(tool);
          const params = { ...input, q: input.q.trim().normalize('NFC') };
          const key = findWordsCacheKey(config.dictBaseUrl, params);
          const cached = yield* readCachedWords(key);
          if (cached !== null) return cached;
          const words = yield* callTool(tool, params, FindWordsResponseSchema);
          // Empty results are not cached for 24h in case a dictionary or query rule is updated.
          if (words.words.length > 0) yield* writeCachedWords(key, words);
          return words;
        }),
        searchDictionaries: Effect.fn('DictClient.searchDictionaries')(function* (
          params: SearchDictionariesParams
        ) {
          const response = yield* callTool('search_dictionaries', params, SearchResponseSchema);
          return compactDictSearchResponse(response);
        }),
        getEntry: Effect.fn('DictClient.getEntry')(function* (id: number) {
          return compactDictEntry(yield* callTool('get_entry', { id }, EntrySchema));
        }),
        vidyutDecline: Effect.fn('DictClient.vidyutDecline')(function* (
          params: VidyutDeclineParams
        ) {
          const { stem, linga, rows } = yield* callTool('vidyut_decline', params, DeclensionSchema);
          return { stem, linga, rows: rows.map(parseDeclensionRow) };
        }),
        getServerInfo: Effect.fn('DictClient.getServerInfo')(function* () {
          if (!config.dictMcpApiKey) {
            return {
              endpoint,
              configured: false,
              connected: false,
              error: 'DICT_MCP_API_KEY is not set',
              tools: []
            } satisfies DictMcpServerInfo;
          }
          const cached = yield* readCachedServerInfo();
          if (cached !== null) {
            return {
              endpoint,
              configured: true,
              connected: cached.connected ?? true,
              error: cached.error,
              server_name: cached.server_name,
              server_version: cached.server_version,
              instructions: cached.instructions,
              tools: cached.tools
            } satisfies DictMcpServerInfo;
          }
          return yield* fetchServerMetadata().pipe(
            Effect.tap((meta) => writeCachedServerInfo({ connected: true, ...meta })),
            Effect.map((meta): DictMcpServerInfo => ({
              endpoint,
              configured: true,
              connected: true,
              ...meta
            })),
            Effect.catch((error) =>
              writeCachedServerInfo(
                { connected: false, error: error.message, tools: [] },
                MCP_INFO_ERROR_CACHE_TTL_S
              ).pipe(
                Effect.as({
                  endpoint,
                  configured: true,
                  connected: false,
                  error: error.message,
                  tools: []
                } satisfies DictMcpServerInfo)
              )
            )
          );
        })
      };
    })
  );
}
