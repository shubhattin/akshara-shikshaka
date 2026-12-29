import { describe, expect, it } from 'vitest';
import {
  acceptEffect,
  expectedRevisionOf,
  isStaleProposal,
  staleProposalText
} from './variant_state';

const none = { variant_exists: false, revision: null };
const saved = (revision: number) => ({ variant_exists: true, revision });

describe('isStaleProposal', () => {
  it('compares the version the run saw with the one saved now', () => {
    expect(isStaleProposal(3, saved(3))).toBe(false);
    expect(isStaleProposal(3, saved(4))).toBe(true);
  });

  it('lets a run for a new font create it, unless the font was added meanwhile', () => {
    expect(isStaleProposal(null, none)).toBe(false);
    expect(isStaleProposal(null, saved(1))).toBe(true);
  });

  it('is stale once the variant was deleted, whatever revision a missing one reports', () => {
    expect(isStaleProposal(3, none)).toBe(true);
    expect(isStaleProposal(1, { variant_exists: false, revision: 1 })).toBe(true);
  });
});

it('staleProposalText says what happened to the variant', () => {
  expect(staleProposalText(3, saved(5))).toContain('now v5, run saw v3');
  expect(staleProposalText(null, saved(1))).toContain('added since the run (now v1)');
  expect(staleProposalText(3, none)).toContain('deleted since the run');
});

it('expectedRevisionOf is null for a variant to create', () => {
  expect(expectedRevisionOf(saved(4))).toBe(4);
  expect(expectedRevisionOf({ variant_exists: false, revision: 1 })).toBeNull();
});

it('acceptEffect depends on which font is current, and on publishing drafts', () => {
  const current = { is_current: true, is_draft: false };
  const other = { is_current: false, is_draft: false };
  const draft = { is_current: false, is_draft: true };
  expect(acceptEffect(current, false)).toContain('right away');
  expect(acceptEffect(other, true)).toContain('keep practicing the current font');
  expect(acceptEffect(draft, false)).toContain('stays a draft');
  expect(acceptEffect(draft, true)).toContain('becomes the current font');
});
