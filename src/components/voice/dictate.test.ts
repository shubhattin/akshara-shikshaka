import { describe, expect, it } from 'vitest';
import { withDictation } from './DictateButton';

describe('withDictation', () => {
  it('adds a take after what is typed, with one space', () => {
    expect(withDictation('', 'loop the knot')).toBe('loop the knot');
    expect(withDictation('Stroke 4:  ', 'loop the knot')).toBe('Stroke 4: loop the knot');
    expect(withDictation('first line\n', 'second')).toBe('first line second');
  });
});
