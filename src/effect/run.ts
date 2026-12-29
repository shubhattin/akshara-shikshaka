import { Cause, Effect, Exit, Option } from 'effect';
import { TRPCError } from '@trpc/server';
import { appRuntime } from './runtime';
import { isKnownError, type KnownError } from './errors';
import { prettyFailureError, reportFailure } from './posthog_error';

/** Domain / config errors with distinct tRPC codes; infra errors share the default. */
// oxlint-disable-next-line anti-slop/no-known-value-widening -- Partial record widening needed for KnownError tag lookup; satisfies loses index signature
const TRPC_CODE_BY_TAG: Partial<Record<KnownError['_tag'], TRPCError['code']>> = {
  NotFoundError: 'NOT_FOUND',
  BadRequestError: 'BAD_REQUEST',
  ConflictError: 'CONFLICT',
  UnauthorizedError: 'UNAUTHORIZED',
  ConfigError: 'INTERNAL_SERVER_ERROR'
};

const toTrpcMessage = (error: KnownError): string => {
  switch (error._tag) {
    case 'NotFoundError':
    case 'BadRequestError':
    case 'ConflictError':
    case 'ConfigError':
      return error.message;
    case 'UnauthorizedError':
      return error.message ?? 'Unauthorized';
    default:
      return 'Unexpected server error';
  }
};

const toTrpcError = (error: KnownError, cause: Error): TRPCError =>
  new TRPCError({
    code: TRPC_CODE_BY_TAG[error._tag] ?? 'INTERNAL_SERVER_ERROR',
    message: toTrpcMessage(error),
    cause
  });

const httpStatusForError = (error: KnownError): number => {
  switch (error._tag) {
    case 'NotFoundError':
      return 404;
    case 'BadRequestError':
      return 400;
    case 'ConflictError':
      return 409;
    case 'UnauthorizedError':
      return 401;
    default:
      return 500;
  }
};

/** Log and report a failure this boundary answers with a 5xx (a 4xx is the caller's own). */
const reportBoundaryFailure = async (
  cause: Cause.Cause<unknown>,
  source: string
): Promise<Error> => {
  const error = prettyFailureError(cause);
  await reportFailure(cause, source, error);
  return error;
};

/**
 * Run an Effect at the tRPC boundary. This is the only place routers should
 * call into the Effect runtime.
 */
export const runTrpcEffect = async <A, E, R>(effect: Effect.Effect<A, E, R>): Promise<A> => {
  const exit = await appRuntime.runPromiseExit(
    // SAFETY: validated at boundary - type assertion is safe based on prior schema check.
    effect.pipe(Effect.annotateLogs({ boundary: 'trpc' })) as Effect.Effect<A, E>
  );

  if (Exit.isSuccess(exit)) {
    return exit.value;
  }

  const failure = Cause.findErrorOption(exit.cause);
  if (Option.isSome(failure) && isKnownError(failure.value)) {
    const error =
      httpStatusForError(failure.value) >= 500
        ? await reportBoundaryFailure(exit.cause, 'trpc')
        : prettyFailureError(exit.cause);
    throw toTrpcError(failure.value, error);
  }

  throw new TRPCError({
    code: 'INTERNAL_SERVER_ERROR',
    message: 'Unexpected server error',
    cause: await reportBoundaryFailure(exit.cause, 'trpc')
  });
};

/**
 * Run an Effect at the route-loader / server-fn boundary.
 * Prefer this over Promise facades around Effect services.
 */
export const runLoaderEffect = async <A, E, R>(effect: Effect.Effect<A, E, R>): Promise<A> => {
  const exit = await appRuntime.runPromiseExit(
    // SAFETY: validated at boundary - type assertion is safe based on prior schema check.
    effect.pipe(Effect.annotateLogs({ boundary: 'loader' })) as Effect.Effect<A, E>
  );
  if (Exit.isSuccess(exit)) return exit.value;
  const failure = Cause.findErrorOption(exit.cause);
  if (
    Option.isSome(failure) &&
    isKnownError(failure.value) &&
    httpStatusForError(failure.value) < 500
  ) {
    throw prettyFailureError(exit.cause);
  }
  throw await reportBoundaryFailure(exit.cause, 'loader');
};

/**
 * Run an Effect that already encodes business failures as success values
 * (e.g. discriminated unions). Unexpected infrastructure errors still map to TRPCError.
 */
export const runTrpcEffectResult = runTrpcEffect;

/**
 * Run an Effect at a server-route boundary and map known errors to a JSON Response.
 */
export const runRouteEffect = async <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  options?: {
    onSuccess?: (value: A) => Response;
  }
): Promise<Response> => {
  const exit = await appRuntime.runPromiseExit(
    // SAFETY: boundary effects reach here with R = never; annotateLogs adds no requirements
    effect.pipe(Effect.annotateLogs({ boundary: 'route' })) as Effect.Effect<A, E>
  );

  if (Exit.isSuccess(exit)) {
    return options?.onSuccess?.(exit.value) ?? Response.json(exit.value);
  }

  const failure = Cause.findErrorOption(exit.cause);
  if (Option.isSome(failure) && isKnownError(failure.value)) {
    const status = httpStatusForError(failure.value);
    if (status >= 500) await reportBoundaryFailure(exit.cause, 'route');
    return Response.json(
      { error: toTrpcMessage(failure.value), tag: failure.value._tag },
      { status }
    );
  }

  await reportBoundaryFailure(exit.cause, 'route');
  return Response.json({ error: 'Unexpected server error' }, { status: 500 });
};

/**
 * QStash retries every non-2xx answer, 4xx included; only 489 with this header stops it (the
 * message goes to the DLQ and its failure callback).
 */
const QSTASH_NON_RETRYABLE_STATUS = 489;

/**
 * Run an Effect at a QStash delivery boundary. Known request errors (bad payload, missing
 * record, conflict) answer 489 non-retryable; infrastructure errors and defects answer 500,
 * which QStash retries.
 */
export const runQstashEffect = async <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  options?: {
    onSuccess?: (value: A) => Response;
  }
): Promise<Response> => {
  const exit = await appRuntime.runPromiseExit(
    // SAFETY: boundary effects reach here with R = never; annotateLogs adds no requirements
    effect.pipe(Effect.annotateLogs({ boundary: 'qstash' })) as Effect.Effect<A, E>
  );

  if (Exit.isSuccess(exit)) {
    return options?.onSuccess?.(exit.value) ?? new Response('OK', { status: 200 });
  }

  const failure = Cause.findErrorOption(exit.cause);
  if (Option.isSome(failure) && isKnownError(failure.value)) {
    const status = httpStatusForError(failure.value);
    const body = { error: toTrpcMessage(failure.value), tag: failure.value._tag };
    if (status >= 500) {
      await reportBoundaryFailure(exit.cause, 'qstash');
      return Response.json(body, { status });
    }
    return Response.json(body, {
      status: QSTASH_NON_RETRYABLE_STATUS,
      headers: { 'Upstash-NonRetryable-Error': 'true' }
    });
  }

  await reportBoundaryFailure(exit.cause, 'qstash');
  return Response.json({ error: 'Unexpected server error' }, { status: 500 });
};
