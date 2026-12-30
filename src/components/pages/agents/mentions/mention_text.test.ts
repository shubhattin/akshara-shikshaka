import { describe, expect, it } from 'vitest';
import { lessonMentionToken } from '~/agents/lesson_refs';
import { hasMention, insertMention, removeMention } from './mention_text';

const token = lessonMentionToken({ text: 'क', id: 23 });

describe('mention tokens', () => {
  it('are found only as a word of their own', () => {
    expect(hasMention(`words for ${token}, please`, token)).toBe(true);
    expect(hasMention(token, token)).toBe(true);
    // another lesson whose id starts with the same digits
    expect(hasMention('@lesson:क#234', token)).toBe(false);
    expect(hasMention(`x${token}`, token)).toBe(false);
  });

  it('replace the typed @ and leave the caret after the space', () => {
    const { text, caret } = insertMention('find @ words', 5, 6, token);
    expect(text).toBe(`find ${token} words`);
    expect(text.slice(caret)).toBe('words');
  });

  it('get a space of their own when inserted right after a word', () => {
    const { text, caret } = insertMention('words for', 9, 9, token);
    expect(text).toBe(`words for ${token} `);
    expect(caret).toBe(text.length);
    expect(hasMention(text, token)).toBe(true);
  });

  it('can be removed again', () => {
    expect(removeMention(`find ${token} words`, token)).toBe('find words');
    expect(removeMention(`${token} `, token).trim()).toBe('');
  });
});
