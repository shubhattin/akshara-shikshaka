/**
 * What the Batches page lists. Kept free of zod and server types: the route file reads the URL
 * with it, and route files are in every page's first download.
 */
export const BATCH_TABS = [
  { value: 'gestures', label: 'Gestures' },
  { value: 'words', label: 'Words' },
  { value: 'images', label: 'Images' }
] as const;

export type BatchTab = (typeof BATCH_TABS)[number]['value'];

/** The tab a URL or stored value names, else undefined. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- parses untrusted URL values
export const parseBatchTab = (value: unknown): BatchTab | undefined =>
  BATCH_TABS.find((tab) => tab.value === value)?.value;

/** The URL wins, then the tab picked last, then gestures. */
export const batchTabOf = (fromUrl: BatchTab | undefined, stored: string | null): BatchTab =>
  fromUrl ?? parseBatchTab(stored) ?? 'gestures';
