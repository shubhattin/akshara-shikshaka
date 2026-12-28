import { describe, expect, it } from 'vitest';
import { dictionarySearchUrl } from './dictionary_link';

describe('dictionarySearchUrl', () => {
  it('links to a Sanskrit search for the word', () => {
    const url = new URL(dictionarySearchUrl(' अग्निः ', 'https://tools.example.com/')!);
    expect(url.origin + url.pathname).toBe('https://tools.example.com/');
    expect(Object.fromEntries(url.searchParams)).toEqual({ q: 'अग्निः', mode: 'sa' });
  });

  it('gives no link without a site or a word', () => {
    expect(dictionarySearchUrl('अग्निः', '')).toBeNull();
    expect(dictionarySearchUrl('  ', 'https://tools.example.com')).toBeNull();
  });
});
