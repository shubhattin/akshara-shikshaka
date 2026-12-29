import { Effect, Layer } from 'effect';
import { drizzle } from 'drizzle-orm/pg-proxy';
import * as schema from '~/db/schema';
import { Database, type DbTransaction } from '~/effect/database';

/** Test doubles of the database; no test reaches a real one. */

/**
 * A `Database` answering each operation (the name given to `dbRun`) with these rows; an operation
 * without an answer is a defect, so a test sees every query it did not expect.
 */
export const answeringDatabase = (answers: Readonly<Record<string, readonly unknown[]>>) => {
  const answer = (operation: string) =>
    operation in answers
      ? // SAFETY: each test gives the rows its operation returns; `never` fits any result type.
        Effect.succeed(answers[operation] as never)
      : Effect.die(new Error(`Unexpected database operation ${operation}`));
  return Layer.succeed(Database)({ run: answer, transaction: answer });
};

export type RecordedQuery = { sql: string; params: unknown[] };

/** A transaction that finds nothing and records every query, to check what is written where. */
export function recordingTransaction() {
  const queries: RecordedQuery[] = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      return { rows: [] };
    },
    { schema }
  );
  // SAFETY: the proxy driver has the same Postgres query builder; only its transport differs.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- proxy driver standing in for postgres.js
  return { tx: db as unknown as DbTransaction, queries };
}

/**
 * A `Database` running each operation's query builder for real, recording the SQL it sends and
 * answering with these positional rows (one array per row, columns in select order).
 */
export function recordingDatabase(rows: Readonly<Record<string, readonly unknown[][]>> = {}) {
  const queries: (RecordedQuery & { operation: string })[] = [];
  const clientFor = (operation: string) =>
    drizzle(
      async (sql, params) => {
        queries.push({ operation, sql, params });
        return { rows: [...(rows[operation] ?? [])] };
      },
      { schema }
    );
  const run = <A>(operation: string, query: (client: never) => A | PromiseLike<A>) =>
    Effect.promise(async () => {
      // SAFETY: the proxy driver has the same Postgres query builder; only its transport differs.
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- proxy driver standing in for postgres.js
      return await query(clientFor(operation) as unknown as never);
    });
  return { layer: Layer.succeed(Database)({ run, transaction: run }), queries };
}
