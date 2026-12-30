import { describe, expect, it } from 'vitest';
import { typedAtSign } from './use_lesson_mentions';

describe('typedAtSign', () => {
  it('sees an @ typed at the start of a word', () => {
    expect(typedAtSign('', '@', 1)).toEqual({ start: 0, end: 1 });
    expect(typedAtSign('words for ', 'words for @', 11)).toEqual({ start: 10, end: 11 });
    // typed before other text
    expect(typedAtSign('a  b', 'a @ b', 3)).toEqual({ start: 2, end: 3 });
  });

  it('ignores an @ inside a word, other keys, deletions and pastes', () => {
    expect(typedAtSign('me', 'me@', 3)).toBeNull();
    expect(typedAtSign('@', '@k', 2)).toBeNull();
    expect(typedAtSign('@k', '@', 1)).toBeNull();
    expect(typedAtSign('', 'hi @', 4)).toBeNull();
  });
});
