/**
 * Search page for a word on the Sanskrit tools site (`VITE_TOOLS_URL`), or null when it is not set.
 * Only its search address is used: the ids of dictionary entries change whenever a dictionary is
 * imported again.
 */
export function dictionarySearchUrl(
  word: string,
  tools_url: string | undefined = import.meta.env.VITE_TOOLS_URL
): string | null {
  const q = word.trim();
  if (!tools_url || !q) return null;
  return `${tools_url.replace(/\/+$/, '')}/?${new URLSearchParams({ q, mode: 'sa' }).toString()}`;
}
