/** How a saved version of a gesture came to be. */
export const REVISION_SOURCES = ['initial', 'manual', 'agent', 'revert', 'font'] as const;
export type RevisionSource = (typeof REVISION_SOURCES)[number];

export const REVISION_SOURCE_META = {
  initial: { label: 'Initial' },
  manual: { label: 'Saved in editor' },
  agent: { label: 'Applied from a chat' },
  revert: { label: 'Restored' },
  font: { label: 'Font changed' }
} as const satisfies Record<RevisionSource, { label: string }>;

/** Longest per-gesture note the Gesture Creator reads. */
export const MAX_AGENT_NOTES_LENGTH = 2000;

/** The notes with one more `- ` line, unless they already hold it. */
export function withNote(notes: string, note: string) {
  const current = notes.trim();
  const line = note.trim();
  if (current.split('\n').some((existing) => existing.replace(/^-\s*/, '').trim() === line)) {
    return current;
  }
  return current ? `${current}\n- ${line}` : `- ${line}`;
}

/** `all`, one lesson category's id, or `none` for gestures in no category. */
export type CategoryFilter = 'all' | 'none' | number;

export const matchesCategory = (categoryId: number | null, filter: CategoryFilter) =>
  filter === 'all' || (filter === 'none' ? categoryId === null : categoryId === filter);
