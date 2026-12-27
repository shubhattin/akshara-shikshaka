/**
 * An integer of at least `min` from a URL or cookie value (`4` or `"4"`), else undefined.
 *
 * Written out rather than with zod: route files, and so their search and cookie parsing, are in the
 * first download of every page, and this keeps zod out of it.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- parses untrusted URL and cookie values
export function parseInteger(value: unknown, min: number): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= min ? number : undefined;
}
