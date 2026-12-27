import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseInteger } from './parse_integer';

describe('parseInteger', () => {
  it('accepts what a coerced zod integer accepts', () => {
    const texts = ['', ' ', '0', '4', ' 4 ', '4.5', '-1', '1e3', '0x10', 'abc', '9007199254740993'];
    const others = [
      undefined,
      null,
      0,
      4,
      -1,
      4.5,
      NaN,
      Infinity,
      2 ** 53,
      true,
      [],
      [4],
      [4, 5],
      {}
    ];
    for (const min of [0, 1]) {
      const schema = z.coerce.number().int().min(min).optional().catch(undefined);
      for (const value of [...texts, ...others]) {
        expect(parseInteger(value, min), JSON.stringify(value)).toBe(schema.parse(value));
      }
    }
  });
});
