import { describe, expect, it } from 'vitest';
import { formatCompactCandidatesForPrompt } from '~/effect/dict';
import { parseDictTable } from './dict_table';

const result = {
  query: 'क',
  effective_mode: 'prefix',
  tier_used: 'tier1',
  total_candidates: 90
};

describe('parseDictTable', () => {
  it('reads back the block the agent was given', () => {
    const table = parseDictTable(
      formatCompactCandidatesForPrompt({
        ...result,
        words: [
          {
            stem: 'कमल',
            nominatives: [{ form: 'कमलम्', linga: 'napumsaka' }],
            match_position: 'prefix',
            score: 9.5,
            commonness: 0.8,
            in_ashtadhyayi_shabda: true,
            glosses: ['a lotus']
          }
        ]
      })
    );
    expect(table.caption).toContain('1 of 90');
    expect(table.rows).toHaveLength(1);
    expect(table.rows[0]).toHaveLength(table.columns.length);
    expect(table.rows[0]?.slice(0, 2)).toEqual(['कमल', 'कमलम् n']);
  });

  it('has only a caption when nothing was found', () => {
    const table = parseDictTable(formatCompactCandidatesForPrompt({ ...result, words: [] }));
    expect(table).toEqual({ caption: 'No dictionary candidates for क.', columns: [], rows: [] });
  });
});
