import { tool } from 'ai';
import { z } from 'zod';
import { Effect } from 'effect';
import { runReadonlyQuery } from '~/agents/sql/run_readonly_query';
import { withholdStrokes } from '~/agents/sql/withhold_strokes';
import type { SqlQueryInput, SqlQueryOutput } from '~/agents/ui_message';
import { runToolEffect } from './run_tool_effect';

const description =
  'Run one read-only PostgreSQL SELECT (or WITH … SELECT) against the live database. Returns columns and up to 200 rows.';

const inputSchema = z.object({
  purpose: z
    .string()
    .describe('A few words on what this query finds, e.g. "Plays per game this week"'),
  query: z.string().describe('A single PostgreSQL SELECT statement')
});

export const sqlQueryTool = tool<SqlQueryInput, SqlQueryOutput>({
  description,
  inputSchema,
  execute: ({ query }) => runToolEffect(runReadonlyQuery(query))
});

/** The Gesture Creator's `sql_query`: the same query, with every cell of stroke data withheld. */
export const creatorSqlQueryTool = tool<SqlQueryInput, SqlQueryOutput>({
  description: `${description} Cells holding stroke data come back withheld.`,
  inputSchema,
  execute: ({ query }) => runToolEffect(runReadonlyQuery(query).pipe(Effect.map(withholdStrokes)))
});
