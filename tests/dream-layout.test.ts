/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import { loadCatalogue } from '../scripts/node/catalogue';
import { DEFAULT_WORLDS } from '../src/studio/show/dream';
import { MOOD_FADE, MOOD_KNOBS, dreamShape, prefillWorld } from '../src/dream-studio/layout';
import type { DreamWords } from '../src/dream-studio/words';
import { validateShow, type Clip, type Show } from '../src/studio/show/show';
import type { ShowEdit } from '../src/studio/show/edit';

const clip = (id: string, start: number, end: number, track: number, widget = 'dream', more: Partial<Clip> = {}): Clip => ({ id, start, end, track, widget, ...more });
const show = (...clips: Clip[]): Show => ({ version: 3, id: 'x', song: 'x', title: 'x', clips });
const pulse = new Map<string, { knobs: Record<string, number> }>([['fireworks-snap', { knobs: { range: 0.06 } }], ['handover', { knobs: {} }]]);
const add = (widget: string): ShowEdit => ({ kind: 'addClip', widget, start: 0, end: 5 });
const empty = show();
const shape = (next: Show, prev: Show = empty, edit?: ShowEdit) => dreamShape(next, prev, edit, pulse);
const byId = (s: Show | null, id: string) => s!.clips.find((c) => c.id === id)!;

describe('dreamShape: moods', () => {
  it('two overlapping moods take tracks 0 and 1', () => {
    const s = shape(show(clip('a', 0, 10, 0), clip('b', 5, 15, 0)))!;
    expect([byId(s, 'a').track, byId(s, 'b').track]).toEqual([0, 1]);
  });
  it('a third overlapping mood is refused (null)', () => {
    expect(shape(show(clip('a', 0, 10, 0), clip('b', 5, 15, 1), clip('c', 6, 8, 0)))).toBeNull();
  });
  it('touching moods (end == start) share a track', () => {
    const s = shape(show(clip('a', 0, 10, 0), clip('b', 10, 20, 0)))!;
    expect([byId(s, 'a').track, byId(s, 'b').track]).toEqual([0, 0]);
  });
  it('a mood dragged to track 5 comes back to a free mood track', () => {
    const s = shape(show(clip('a', 0, 10, 0), clip('b', 5, 15, 5)))!;
    expect(byId(s, 'a').track).toBe(0);
    expect(byId(s, 'b').track).toBe(1);
  });
  it('a new mood gets MOOD_KNOBS and fade 2; an existing mood keeps its knobs', () => {
    const prev = show(clip('a', 0, 10, 0, 'dream', { knobs: { glue: 0.1 } }));
    const s = shape(show(...prev.clips, clip('b', 20, 30, 0)), prev, add('dream'))!;
    expect(byId(s, 'b').knobs).toEqual(MOOD_KNOBS);
    expect(byId(s, 'b').knobs).not.toBe(MOOD_KNOBS);
    expect(MOOD_KNOBS).toMatchObject({ hold: 6, push: 0.5, ripple: 0.2, reveal: 0.3, trace: 1.5, spot: 0.8, flow: 0.2 });
    expect(byId(s, 'b').fade).toBe(MOOD_FADE);
    expect(byId(s, 'a').knobs).toEqual({ glue: 0.1 });
    expect(byId(s, 'a').fade).toBeUndefined();
  });
});

describe('dreamShape: pulses', () => {
  it('a pulse on track 0 or 1 goes to the first free track >= 2', () => {
    const s = shape(show(clip('a', 0, 10, 0, 'handover'), clip('b', 5, 15, 1, 'handover'), clip('c', 20, 30, 0, 'handover')))!;
    expect([byId(s, 'a').track, byId(s, 'b').track, byId(s, 'c').track]).toEqual([2, 3, 2]);
  });
  it('pulses already >= 2 keep their tracks', () => {
    const next = show(clip('a', 0, 10, 4, 'handover'), clip('b', 5, 15, 2, 'handover'));
    expect(shape(next)).toBe(next);
  });
  it('an addClip of fireworks-snap gets range 0.06; a split or duplicate copy does not get starting knobs', () => {
    const prev = show(clip('a', 0, 10, 2, 'fireworks-snap', { knobs: { range: 0.3 } }));
    const added = shape(show(...prev.clips, clip('b', 20, 30, 2, 'fireworks-snap')), prev, add('fireworks-snap'))!;
    expect(byId(added, 'b').knobs).toEqual({ range: 0.06 });
    const split = shape(show(...prev.clips, clip('b', 20, 30, 2, 'fireworks-snap')), prev, { kind: 'duplicateClip', clip: 'a' })!;
    expect(byId(split, 'b').knobs).toBeUndefined();
    expect(shape(show(...prev.clips, clip('b', 20, 30, 2, 'fireworks-snap')), prev, undefined)!.clips[1].knobs).toBeUndefined();
  });
  it('a pulse without starting knobs gets none', () => {
    const s = shape(show(clip('b', 0, 5, 2, 'handover')), empty, add('handover'))!;
    expect(byId(s, 'b').knobs).toBeUndefined();
  });
  it('placePicks pulses get their starting knobs', () => {
    const s = shape(show(clip('p', 0, 5, 2, 'fireworks-snap')), empty, { kind: 'placePicks', widget: 'fireworks-snap', notes: [] })!;
    expect(byId(s, 'p').knobs).toEqual({ range: 0.06 });
  });
});

describe('dreamShape: sees', () => {
  it('drops ids of clips that are gone or are moods, and deletes an empty sees', () => {
    const next = show(clip('p', 0, 10, 2, 'handover'), clip('m1', 0, 10, 0, 'dream', { sees: ['p', 'gone', 'm2'] }), clip('m2', 0, 10, 1, 'dream', { sees: ['gone'] }));
    const s = shape(next)!;
    expect(byId(s, 'm1').sees).toEqual(['p']);
    expect('sees' in byId(s, 'm2')).toBe(false);
  });
});

describe('dreamShape: identity and validity', () => {
  it('returns the same object when nothing changes', () => {
    const next = show(clip('a', 0, 10, 0), clip('b', 5, 15, 1), clip('c', 0, 10, 2, 'handover'));
    expect(shape(next)).toBe(next);
  });
  it('keeps the original clip order', () => {
    const s = shape(show(clip('z', 0, 10, 0, 'handover'), clip('a', 0, 10, 1)))!;
    expect(s.clips.map((c) => c.id)).toEqual(['z', 'a']);
  });
  it('the shaped show has no validateShow errors', () => {
    const prev = show();
    const next = show(clip('m', 0, 20, 0, 'dream', { sees: ['f'] }), clip('f', 0, 10, 0, 'fireworks-snap'), clip('h', 5, 15, 1, 'handover'));
    const s = dreamShape(next, prev, add('dream'), pulse)!;
    expect(validateShow(s, { duration: 100, widgets: loadCatalogue().widgets }).errors).toEqual([]);
  });
});

describe('prefillWorld', () => {
  const words: DreamWords = new Map([
    ['a', { words: 'one, two', by: 'owner' }],
    ['b', { words: 'three', by: 'claude' }],
    ['c', { words: '', by: 'claude' }],
  ]);
  it('fills an empty world', () => {
    expect(prefillWorld(undefined, [], ['a'], words)).toBe('one, two');
    expect(prefillWorld('', [], ['a'], words)).toBe('one, two');
  });
  it('replaces the untouched default', () => {
    expect(prefillWorld(DEFAULT_WORLDS[0], [], ['b'], words)).toBe('three');
  });
  it('replaces what the previous ties prefilled', () => {
    expect(prefillWorld('one, two', ['a'], ['b'], words)).toBe('three');
    expect(prefillWorld('one, two', ['a'], ['a', 'b'], words)).toBe('one, two, three');
  });
  it('never overwrites an edited world', () => {
    expect(prefillWorld('my own words', ['a'], ['b'], words)).toBeUndefined();
  });
  it('joins several tied, first tied first, unique', () => {
    expect(prefillWorld(undefined, [], ['b', 'a', 'b'], words)).toBe('three, one, two');
  });
  it('is undefined when none of the tied has words', () => {
    expect(prefillWorld(undefined, [], ['c', 'zzz'], words)).toBeUndefined();
    expect(prefillWorld(undefined, ['a'], [], words)).toBeUndefined();
  });
  it('goes back to the default when the last tie is cleared, so the next tie fills it again', () => {
    expect(prefillWorld('one, two', ['a'], [], words)).toBe(DEFAULT_WORLDS[0]);
    expect(prefillWorld('my own words', ['a'], [], words)).toBeUndefined();
  });
});
