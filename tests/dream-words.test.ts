import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseWords, validateWords } from '../src/dream-studio/words';

const text = readFileSync('lab/dream-words.json', 'utf8');
const ids = readdirSync('lab/tools').filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3));
const FORBIDDEN = 'face faces person people man woman girl boy child portrait figure body eye eyes hand hands text letter letters logo signature animal bird fish sign signs neon city saint saints glyph notation scrawl mosaic'.split(' ');

describe('dream words', () => {
  const words = parseWords(text);
  it('parses and covers every widget', () => {
    expect(validateWords(words, ids)).toEqual([]);
  });
  it('miro is the owner\'s own words', () => {
    expect(words.get('miro')).toEqual({ words: 'stitch work, strong lines, a path', by: 'owner' });
    for (const [id, e] of words) if (id !== 'miro') expect(e.by).toBe('claude');
  });
  it('has no forbidden words', () => {
    for (const [id, e] of words) {
      const found = e.words.toLowerCase().split(/[^a-z]+/).filter((w) => FORBIDDEN.includes(w));
      expect(found, id).toEqual([]);
    }
  });
  it('validate reports problems', () => {
    const bad = parseWords('{"a":{"words":"","by":"x"},"dream":{"words":"w","by":"claude"},"zz":{"words":"w","by":"claude"}}');
    const errs = validateWords(bad, ['a', 'b', 'dream']);
    expect(errs).toEqual(expect.arrayContaining(['b: no words', 'a: empty words', 'a: by must be owner or claude', 'dream: must not have words', 'zz: unknown widget']));
  });
});
