/** Mentions inside a message's text: a token such as `@क#12` or `@lesson:क#234`. */

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The mention token standing as its own word (trailing punctuation allowed). */
const tokenPattern = (token: string) =>
  new RegExp(`(^|\\s)${escapeRegExp(token)}(?=[\\s.,;:!?)\\]]|$)`, 'gu');

export const hasMention = (text: string, token: string) => tokenPattern(token).test(text);

/**
 * Put the token in place of what is between `start` and `end` (the typed `@query`, or nothing at a
 * caret), as a word of its own. Returns the text and the caret after the token and its space.
 */
export function insertMention(text: string, start: number, end: number, token: string) {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const trail = after.startsWith(' ') ? '' : ' ';
  return {
    text: `${before}${lead}${token}${trail}${after}`,
    caret: start + lead.length + token.length + 1
  };
}

/** The text without the token (and without a doubled space where it was). */
export function removeMention(text: string, token: string) {
  return text
    .replace(new RegExp(`(^|\\s)${escapeRegExp(token)} (?=\\S)`, 'gu'), '$1')
    .replace(tokenPattern(token), '$1');
}
