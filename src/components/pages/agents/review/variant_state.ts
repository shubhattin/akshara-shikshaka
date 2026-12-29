/** What reviewing a proposal needs of the font variant it is for, as it is saved now. */
export type SavedVariantState = {
  /** The gesture has a variant in the proposal's font */
  variant_exists: boolean;
  /** The variant's saved version (null or ignored when there is none) */
  revision: number | null;
};

/**
 * Was the variant saved (or deleted) since the run? A run that found no variant in its font
 * (`basedOn` null) creates one, so any variant there now is newer than the proposal.
 */
export function isStaleProposal(basedOn: number | null, saved: SavedVariantState): boolean {
  if (basedOn === null) return saved.variant_exists;
  return !saved.variant_exists || saved.revision !== basedOn;
}

/** Why a stale proposal can't be accepted as it is. */
export function staleProposalText(basedOn: number | null, saved: SavedVariantState): string {
  if (!saved.variant_exists) {
    return `This font variant was deleted since the run (it saw v${basedOn}). Reject and restore the proposal to add it again.`;
  }
  if (basedOn === null)
    return `This font variant was added since the run (now v${saved.revision}).`;
  return `Saved again since the run (now v${saved.revision}, run saw v${basedOn}).`;
}

/** The version a save is based on, as the API expects it: null creates the variant. */
export const expectedRevisionOf = (saved: SavedVariantState) =>
  saved.variant_exists ? saved.revision : null;

/** Will learners see the proposal once it is accepted? */
export function acceptEffect(
  variant: { is_current: boolean; is_draft: boolean },
  publishDrafts: boolean
): string {
  if (variant.is_current) return 'Learners see it right away.';
  if (!variant.is_draft) return 'Learners keep practicing the current font.';
  return publishDrafts
    ? 'It becomes the current font: learners see it right away.'
    : 'The gesture stays a draft: learners don’t see it yet.';
}
