/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadCatalogue } from '../scripts/node/catalogue';
import { offeredOrder, parsePulse, validatePulse, type PulseEntry } from '../src/dream-studio/pulse';

const list = () => parsePulse(readFileSync('lab/pulse.json', 'utf8'));
const entry = (knobs: PulseEntry['knobs'] = {}): PulseEntry => ({ why: 'x', tested: false, knobs });
const params = (id: string) => loadCatalogue().widgets.get(id)?.params;

describe('lab/pulse.json', () => {
  it('keeps its order, fireworks-snap first and tested', () => {
    const ids = [...list().keys()];
    expect(ids[0]).toBe('fireworks-snap');
    expect(ids).toHaveLength(10);
    expect(list().get('fireworks-snap')?.tested).toBe(true);
  });
  it('agrees with the real widgets', () => {
    expect(validatePulse(list(), params)).toEqual([]);
  });
});

describe('validatePulse', () => {
  it('reports the dream, an unknown widget, an unknown knob and an out-of-range value', () => {
    const p = new Map([['dream', entry()], ['nope', entry()], ['fireworks-snap', entry({ nope: 1, range: 5 })]]);
    expect(validatePulse(p, params)).toEqual([
      'dream: the dream is not a pulse',
      'nope: no such widget',
      'fireworks-snap.knobs.nope: no such knob',
      expect.stringMatching(/^fireworks-snap\.knobs\.range: 5 is outside 0\.\.1$/),
    ]);
  });
});

describe('parsePulse', () => {
  it('throws on a non-object entry, a missing why or tested, or bad knobs', () => {
    expect(() => parsePulse('{"a":1}')).toThrow();
    expect(() => parsePulse('{"a":{"tested":true}}')).toThrow();
    expect(() => parsePulse('{"a":{"why":"x"}}')).toThrow();
    expect(() => parsePulse('{"a":{"why":"x","tested":true,"knobs":[]}}')).toThrow();
  });
  it('gives absent knobs as {}', () => {
    expect(parsePulse('{"a":{"why":"x","tested":true}}').get('a')?.knobs).toEqual({});
  });
});

describe('offeredOrder', () => {
  it('puts the pulse first in pulse order, then the rest in full order, without the dream or duplicates', () => {
    const full = ['a', 'dream', 'b', 'c', 'd', 'b'];
    expect(offeredOrder(['c', 'ghost', 'a', 'c', 'dream'], full)).toEqual(['c', 'a', 'b', 'd']);
  });
  it('is the full order without the dream when the pulse list is empty', () => {
    expect(offeredOrder([], ['x', 'dream', 'y'])).toEqual(['x', 'y']);
  });
});
