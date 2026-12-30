import { Schema } from 'effect';

export class DatabaseError extends Schema.TaggedError<DatabaseError>()('DatabaseError', {
  operation: Schema.String,
  cause: Schema.Unknown
}) {}

export class RedisError extends Schema.TaggedError<RedisError>()('RedisError', {
  operation: Schema.String,
  cause: Schema.Unknown
}) {}

export class CacheError extends Schema.TaggedError<CacheError>()('CacheError', {
  operation: Schema.String,
  key: Schema.optional(Schema.String),
  cause: Schema.Unknown
}) {}

export class StorageError extends Schema.TaggedError<StorageError>()('StorageError', {
  operation: Schema.String,
  key: Schema.optional(Schema.String),
  cause: Schema.Unknown
}) {}

export class AiProviderError extends Schema.TaggedError<AiProviderError>()('AiProviderError', {
  operation: Schema.String,
  provider: Schema.optional(Schema.String),
  cause: Schema.Unknown
}) {}

export class ImageProcessingError extends Schema.TaggedError<ImageProcessingError>()(
  'ImageProcessingError',
  {
    operation: Schema.String,
    cause: Schema.Unknown
  }
) {}

export class QueueError extends Schema.TaggedError<QueueError>()('QueueError', {
  operation: Schema.String,
  cause: Schema.Unknown
}) {}

export class AuthError extends Schema.TaggedError<AuthError>()('AuthError', {
  operation: Schema.String,
  cause: Schema.Unknown
}) {}

/**
 * A dictionary (`dict` MCP) call that gave no usable answer; never stands for "nothing found".
 * `reason` and `httpStatus` are not named `code` / `status`: failure reporting reads those, and
 * would take a refused key or a 404 from upstream for the caller's own mistake and drop it.
 */
export class DictError extends Schema.TaggedError<DictError>()('DictError', {
  /** MCP tool name */
  operation: Schema.String,
  reason: Schema.Literals([
    /** `DICT_MCP_API_KEY` is not set */
    'NOT_CONFIGURED',
    /** 401: the key is invalid, expired or disabled */
    'UNAUTHORIZED',
    /** 403: the key lacks `dict:mcp` */
    'FORBIDDEN',
    /** 429 */
    'RATE_LIMITED',
    /** 502 / 503 / 504 */
    'UNAVAILABLE',
    /** Any other non-2xx status */
    'HTTP_ERROR',
    'NETWORK',
    'TIMEOUT',
    /** The answer is not what the contract says */
    'INVALID_RESPONSE',
    /** JSON-RPC protocol error (an unknown tool, …) */
    'RPC_ERROR',
    /** The tool itself refused (bad input, no such entry); `message` tells an agent why */
    'TOOL_ERROR'
  ]),
  message: Schema.String,
  httpStatus: Schema.optional(Schema.Number),
  cause: Schema.optional(Schema.Unknown)
}) {}

export class ConfigError extends Schema.TaggedError<ConfigError>()('ConfigError', {
  message: Schema.String,
  cause: Schema.optional(Schema.Unknown)
}) {}

export class NotFoundError extends Schema.TaggedError<NotFoundError>()('NotFoundError', {
  resource: Schema.String,
  message: Schema.String
}) {}

export class BadRequestError extends Schema.TaggedError<BadRequestError>()('BadRequestError', {
  message: Schema.String
}) {}

/** The record changed since the caller read it (an optimistic-concurrency check failed). */
export class ConflictError extends Schema.TaggedError<ConflictError>()('ConflictError', {
  message: Schema.String
}) {}

export class UnauthorizedError extends Schema.TaggedError<UnauthorizedError>()(
  'UnauthorizedError',
  {
    message: Schema.optional(Schema.String)
  }
) {}

/** All application tagged errors — single source for boundary recognition. */
export const KnownErrorSchema = Schema.Union([
  DatabaseError,
  RedisError,
  CacheError,
  StorageError,
  AiProviderError,
  ImageProcessingError,
  QueueError,
  AuthError,
  DictError,
  ConfigError,
  NotFoundError,
  BadRequestError,
  ConflictError,
  UnauthorizedError
]);

export type KnownError = typeof KnownErrorSchema.Type;

export const isKnownError = Schema.is(KnownErrorSchema);
