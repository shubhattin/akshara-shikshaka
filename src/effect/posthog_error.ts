import { Cause, Effect, Option, Predicate } from 'effect';
import { currentRequest } from './request_context';

const CAUSE_TEXT_LIMIT = 4_000;
const CAUSE_DEPTH_LIMIT = 8;
const LOG_FRAMES_PER_CAUSE = 8;

const DISTINCT_ID_HEADER = 'x-posthog-distinct-id';
const SESSION_ID_HEADER = 'x-posthog-session-id';

const EXPECTED_TAGS = new Set([
  'NotFound',
  'NotFoundError',
  'BadRequest',
  'BadRequestError',
  'Validation',
  'ValidationError',
  'Unauthorized',
  'UnauthorizedError',
  'Forbidden',
  'ForbiddenError',
  'Conflict',
  'ConflictError'
]);

const EXPECTED_TRPC_CODES = new Set([
  'NOT_FOUND',
  'BAD_REQUEST',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'CONFLICT'
]);

const reportedErrors = new WeakSet<object>();

export type CaptureContext = {
  headerDistinctId?: string;
  sessionId?: string;
  userId?: string;
  method?: string;
  pathname?: string;
};

/** What the failing work was about (ids, never user content). */
export type FailureDetails = Readonly<Record<string, string | number>>;

export type CaptureProperties = {
  source: string;
  details?: string;
  effect_cause: string;
  effect_tag?: string;
  effect_fields?: string;
  $session_id?: string;
  http_status?: number;
  method?: string;
  pathname?: string;
};

export type CapturePlan = {
  readonly error: Error;
  readonly distinctId: string | undefined;
  readonly properties: CaptureProperties;
};

type EffectFields = {
  operation?: string;
  key?: string;
  provider?: string;
  batchId?: string;
  resource?: string;
  causeMessage?: string;
};

/** Fields copied off a thrown Effect error before they are sent to PostHog. */
type FailureFields = {
  readonly _tag?: unknown;
  readonly operation?: unknown;
  readonly key?: unknown;
  readonly provider?: unknown;
  readonly batchId?: unknown;
  readonly batch_id?: unknown;
  readonly resource?: unknown;
  readonly code?: unknown;
  readonly status?: unknown;
  readonly statusCode?: unknown;
  readonly cause?: unknown;
};

const TAG_STATUS = {
  NotFound: 404,
  NotFoundError: 404,
  BadRequest: 400,
  BadRequestError: 400,
  Validation: 400,
  ValidationError: 400,
  Unauthorized: 401,
  UnauthorizedError: 401,
  Forbidden: 403,
  ForbiddenError: 403,
  Conflict: 409,
  ConflictError: 409,
  DatabaseError: 500,
  RedisError: 500,
  CacheError: 500,
  StorageError: 500,
  AiProviderError: 500,
  DictError: 500,
  ImageProcessingError: 500,
  QueueError: 500,
  AuthError: 500,
  ConfigError: 500
} as const;

const isKnownTag = (tag: string): tag is keyof typeof TAG_STATUS => Object.hasOwn(TAG_STATUS, tag);

const clip = (text: string): string =>
  text.length <= CAUSE_TEXT_LIMIT ? text : `${text.slice(0, CAUSE_TEXT_LIMIT)}…`;

const nonEmptyString = (cause: unknown): string | undefined => {
  if (!Predicate.isString(cause)) return undefined;
  const trimmed = cause.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toFailureFields = (cause: unknown): FailureFields | undefined => {
  if (!Predicate.isObject(cause)) return undefined;
  return {
    _tag: cause._tag,
    operation: cause.operation,
    key: cause.key,
    provider: cause.provider,
    batchId: cause.batchId,
    batch_id: cause.batch_id,
    resource: cause.resource,
    code: cause.code,
    status: cause.status,
    statusCode: cause.statusCode,
    cause: cause.cause
  };
};

const readString = (
  value: FailureFields,
  key: '_tag' | 'operation' | 'key' | 'provider' | 'batchId' | 'batch_id' | 'resource' | 'code'
): string | undefined => {
  switch (key) {
    case '_tag':
      return nonEmptyString(value._tag);
    case 'operation':
      return nonEmptyString(value.operation);
    case 'key':
      return nonEmptyString(value.key);
    case 'provider':
      return nonEmptyString(value.provider);
    case 'batchId':
      return nonEmptyString(value.batchId);
    case 'batch_id':
      return nonEmptyString(value.batch_id);
    case 'resource':
      return nonEmptyString(value.resource);
    case 'code':
      return nonEmptyString(value.code);
  }
};

const readStatus = (value: FailureFields): number | undefined => {
  if (Predicate.isNumber(value.status)) return value.status;
  if (Predicate.isNumber(value.statusCode)) return value.statusCode;
  return undefined;
};

type CauseLink = {
  readonly name: string;
  readonly message: string | undefined;
  readonly frames: readonly string[];
  /** Drizzle's "Failed query: …" around the driver's error, which holds the actual reason */
  readonly wrapsQuery: boolean;
};

/** Drizzle appends the bound values to its message: those are user content. */
const withoutQueryParams = (message: string): string =>
  message.startsWith('Failed query:') ? message.split('\nparams:', 1)[0]! : message;

const stackFrames = ({ stack }: { readonly stack?: unknown }): string[] =>
  Predicate.isString(stack)
    ? stack
        .split('\n')
        .filter((line) => /^\s+at /.test(line))
        .slice(0, LOG_FRAMES_PER_CAUSE)
    : [];

/** An error and everything under its `cause`, outermost first. */
const causeChain = (cause: unknown): CauseLink[] => {
  const links: CauseLink[] = [];
  let current = cause;
  while (links.length < CAUSE_DEPTH_LIMIT) {
    const asText = nonEmptyString(current);
    if (asText) {
      links.push({ name: 'Error', message: asText, frames: [], wrapsQuery: false });
      break;
    }
    if (!Predicate.isObject(current)) break;
    const message = 'message' in current ? nonEmptyString(current.message) : undefined;
    const next: unknown = 'cause' in current ? current.cause : undefined;
    links.push({
      name: ('name' in current ? nonEmptyString(current.name) : undefined) ?? 'Error',
      message: message && withoutQueryParams(message),
      frames: 'stack' in current ? stackFrames(current) : [],
      wrapsQuery: message?.startsWith('Failed query:') === true && next !== undefined
    });
    current = next;
  }
  return links;
};

const nestedCauseMessage = (value: FailureFields): string | undefined => {
  if (!('cause' in value)) return undefined;
  const messages: string[] = [];
  for (const { message, wrapsQuery } of causeChain(value.cause)) {
    if (message && !wrapsQuery && !messages.includes(message)) messages.push(message);
  }
  return messages.length > 0 ? clip(messages.join(': ')) : undefined;
};

const effectMessage = (value: FailureFields): string | undefined => {
  const tag = readString(value, '_tag');
  const operation = readString(value, 'operation');
  const causeMessage = nestedCauseMessage(value);
  const parts: string[] = [];
  if (tag) parts.push(tag);
  if (operation) parts.push(operation);
  if (causeMessage) parts.push(causeMessage);
  return parts.length > 0 ? parts.join(': ') : undefined;
};

const rewriteStackHeadline = (error: Error) => {
  if (!Predicate.isString(error.stack) || error.stack.length === 0) return;
  const lines = error.stack.split('\n');
  lines[0] = `${error.name}: ${error.message}`;
  error.stack = lines.join('\n');
};

const failureObject = (cause: Cause.Cause<unknown>, error: Error): FailureFields => {
  const found = Cause.findErrorOption(cause);
  if (Option.isSome(found)) {
    const fields = toFailureFields(found.value);
    if (fields) return fields;
  }
  return toFailureFields(error) ?? {};
};

const statusForTag = (tag: string | undefined): number | undefined => {
  if (!tag || !isKnownTag(tag)) return undefined;
  return TAG_STATUS[tag];
};

const statusForTrpcCode = (code: string | undefined): number | undefined => {
  switch (code) {
    case 'NOT_FOUND':
      return 404;
    case 'BAD_REQUEST':
      return 400;
    case 'UNAUTHORIZED':
      return 401;
    case 'FORBIDDEN':
      return 403;
    case 'CONFLICT':
      return 409;
    case 'INTERNAL_SERVER_ERROR':
      return 500;
    default:
      return undefined;
  }
};

const httpStatus = (value: FailureFields): number | undefined =>
  statusForTag(readString(value, '_tag')) ??
  statusForTrpcCode(readString(value, 'code')) ??
  readStatus(value);

export const isExpectedFailureValue = (cause: unknown): boolean => {
  let current = toFailureFields(cause);
  let depth = 0;
  while (current && depth < 8) {
    const tag = readString(current, '_tag');
    if (tag && EXPECTED_TAGS.has(tag)) return true;
    // our own infrastructure error: a 404 it wraps (a provider's, S3's) does not excuse it
    if (statusForTag(tag) === 500) return false;
    const code = readString(current, 'code');
    if (code && EXPECTED_TRPC_CODES.has(code)) return true;
    if (readStatus(current) === 404) return true;
    current = toFailureFields(current.cause);
    depth += 1;
  }
  return false;
};

const effectFields = (value: FailureFields): EffectFields => {
  const fields: EffectFields = {};
  const operation = readString(value, 'operation');
  const key = readString(value, 'key');
  const provider = readString(value, 'provider');
  const batchId = readString(value, 'batchId') ?? readString(value, 'batch_id');
  const resource = readString(value, 'resource');
  const causeMessage = nestedCauseMessage(value);
  if (operation) fields.operation = operation;
  if (key) fields.key = key;
  if (provider) fields.provider = provider;
  if (batchId) fields.batchId = batchId;
  if (resource) fields.resource = resource;
  if (causeMessage) fields.causeMessage = causeMessage;
  return fields;
};

const readHeader = (request: Request, name: string): string | undefined =>
  nonEmptyString(request.headers.get(name));

const pathnameOf = (request: Request): string | undefined => {
  try {
    return new URL(request.url).pathname;
  } catch {
    return undefined;
  }
};

export const markReported = (cause: unknown) => {
  if (!Predicate.isObject(cause)) return;
  reportedErrors.add(cause);
};

export const wasReported = (cause: unknown): boolean => {
  let current = cause;
  let depth = 0;
  while (Predicate.isObject(current) && depth < 8) {
    if (reportedErrors.has(current)) return true;
    if (!('cause' in current)) return false;
    current = current.cause;
    depth += 1;
  }
  return false;
};

/** Error PostHog should show, with the Effect tag, operation, and nested cause filled in. */
export const prettyFailureError = (cause: Cause.Cause<unknown>): Error => {
  const rendered = Cause.prettyErrors(cause, { includeCauseInStack: true });
  const error = rendered[0] ?? new Error('Unexpected server error');
  const message = effectMessage(failureObject(cause, error));
  if (error.message.length === 0 && message) {
    error.message = message;
    rewriteStackHeadline(error);
  }
  return error;
};

export const contextFromRequest = (request: Request, userId?: string): CaptureContext => {
  const context: CaptureContext = {};
  const headerDistinctId = readHeader(request, DISTINCT_ID_HEADER);
  const sessionId = readHeader(request, SESSION_ID_HEADER);
  const pathname = pathnameOf(request);
  if (headerDistinctId) context.headerDistinctId = headerDistinctId;
  if (sessionId) context.sessionId = sessionId;
  if (userId) context.userId = userId;
  if (request.method.length > 0) context.method = request.method;
  if (pathname) context.pathname = pathname;
  return context;
};

const isReportable = (cause: Cause.Cause<unknown>, error: Error): boolean => {
  if (error.name === 'InterruptError') return false;
  const source = failureObject(cause, error);
  if (isExpectedFailureValue(source) || isExpectedFailureValue(error)) return false;
  if (httpStatus(source) === 404 || httpStatus(error) === 404) return false;
  return true;
};

export const describeCapture = (
  cause: Cause.Cause<unknown>,
  error: Error,
  source: string,
  context: CaptureContext,
  details?: FailureDetails
): CapturePlan | undefined => {
  if (!isReportable(cause, error)) return undefined;

  const failure = failureObject(cause, error);
  const properties: CaptureProperties = {
    source,
    effect_cause: clip(Cause.pretty(cause))
  };
  const tag = readString(failure, '_tag');
  if (tag) properties.effect_tag = tag;
  const fields = JSON.stringify(effectFields(failure));
  if (fields !== '{}') properties.effect_fields = fields;
  const status = httpStatus(failure);
  if (status !== undefined && status !== 404) properties.http_status = status;
  if (context.sessionId) properties.$session_id = context.sessionId;
  if (context.method) properties.method = context.method;
  if (context.pathname) properties.pathname = context.pathname;
  if (details) properties.details = JSON.stringify(details);

  const headerDistinctId = nonEmptyString(context.headerDistinctId);
  const userId = nonEmptyString(context.userId);
  return {
    error,
    distinctId: headerDistinctId ?? userId,
    properties
  };
};

export const isPosthogServerEnabled = (): boolean => {
  if (import.meta.env.PROD !== true || import.meta.env.SSR !== true) return false;
  const key = import.meta.env.VITE_POSTHOG_KEY;
  const host = import.meta.env.VITE_POSTHOG_URL;
  return Predicate.isString(key) && key.length > 0 && Predicate.isString(host) && host.length > 0;
};

/** The failure as one log entry: reason first, then the request, then every cause's stack. */
export const describeForLog = (
  error: Error,
  source: string,
  context: CaptureContext,
  details?: FailureDetails
): string => {
  const [top, ...causes] = causeChain(error);
  const lines = [`[${source}] ${clip(top?.message ?? error.name)}`];
  const where = [context.method, context.pathname].filter(Predicate.isString).join(' ');
  if (where) lines.push(`request: ${where}`);
  if (details) lines.push(`details: ${JSON.stringify(details)}`);
  if (top) lines.push(...top.frames);
  for (const link of causes) {
    lines.push(`caused by ${link.name}: ${clip(link.message ?? '(no message)')}`, ...link.frames);
  }
  return lines.join('\n');
};

/**
 * The one way a server failure is recorded: always in the function's log (Vercel), then in
 * PostHog when it is set up. Logged first, so a failing PostHog request can't lose it.
 */
export const reportFailure = async (
  cause: Cause.Cause<unknown>,
  source: string,
  error: Error,
  details?: FailureDetails
): Promise<void> => {
  const request = currentRequest();
  console.error(describeForLog(error, source, request ? contextFromRequest(request) : {}, details));
  markReported(error);
  if (!isPosthogServerEnabled()) return;
  try {
    const { deliverPrepared } = await import('./report_server_error');
    await deliverPrepared(cause, source, error, details);
  } catch (cause: unknown) {
    console.error('[posthog] exception capture failed', cause);
  }
};

/** Record a failure the caller recovers from, or that has no response left to carry it. */
export const reportSwallowedFailure = async (
  cause: unknown,
  source: string,
  details?: FailureDetails
): Promise<void> => {
  try {
    const effectCause = Cause.fail(cause);
    await reportFailure(effectCause, source, prettyFailureError(effectCause), details);
    markReported(cause);
  } catch (cause: unknown) {
    console.error('[posthog] exception capture failed', cause);
  }
};

export const reportSwallowedEffect = (cause: unknown, source: string, details?: FailureDetails) =>
  Effect.promise(() => reportSwallowedFailure(cause, source, details));
