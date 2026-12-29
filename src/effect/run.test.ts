import { Effect } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestError, DatabaseError } from './errors';
import { wasReported } from './posthog_error';
import { runLoaderEffect, runQstashEffect, runRouteEffect, runTrpcEffect } from './run';

const dbDown = () =>
  Effect.fail(DatabaseError.make({ operation: 'batches.insert', cause: new Error('db down') }));
const badInput = () => Effect.fail(BadRequestError.make({ message: 'Unknown model' }));
const defect = () => Effect.die(new Error('boom'));

const boundaries = [
  ['trpc', runTrpcEffect],
  ['loader', runLoaderEffect],
  ['route', runRouteEffect],
  ['qstash', runQstashEffect]
] as const;

describe('failure logging at the Effect boundaries', () => {
  const log = vi.spyOn(console, 'error');
  beforeEach(() => {
    log.mockReset().mockImplementation(() => undefined);
  });
  afterEach(() => {
    log.mockReset();
  });

  it.each(boundaries)('%s logs a known 5xx error once', async (source, run) => {
    await run(dbDown()).catch(() => undefined);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toContain(`[${source}] DatabaseError: batches.insert: db down`);
  });

  it.each(boundaries)('%s logs a defect once', async (source, run) => {
    await run(defect()).catch(() => undefined);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toContain(`[${source}] boom`);
  });

  it.each(boundaries)('%s leaves a 4xx out of the log', async (_source, run) => {
    await run(badInput()).catch(() => undefined);
    expect(log).not.toHaveBeenCalled();
  });

  it('marks the thrown tRPC error, so the handler does not report it again', async () => {
    const thrown = await runTrpcEffect(dbDown()).catch((cause: unknown) => cause);
    expect(wasReported(thrown)).toBe(true);
  });
});
