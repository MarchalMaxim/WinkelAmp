import { describe, expect, it } from 'vitest';
import { applyEdit } from '../src/studio/show/edit';
import { History } from '../src/studio/show/history';
import { validateShow, type Clip, type Show } from '../src/studio/show/show';

const clip = (id: string, widget: string, track: number, more: Partial<Clip> = {}): Clip => ({ id, start: 0, end: 10, track, widget, ...more });
const base = (): Show => ({ version: 3, id: 'demo', song: 'demo', clips: [
  clip('m1', 'dream', 0, { world: 'a quiet sea' }), clip('p1', 'squares', 2), clip('p2', 'harp', 3), clip('m2', 'dream', 1, { world: 'fire' }),
] });
const sees = (s: Show, id = 'm1') => s.clips.find((c) => c.id === id)!.sees;
const set = (s: Show, v: string[] | null, id = 'm1') => applyEdit(s, { kind: 'setClip', clip: id, patch: { sees: v } });

describe('setClip sees', () => {
  it('sets the tied clips, and the result validates', () => {
    const s = set(base(), ['p1', 'p2']);
    expect(sees(s)).toEqual(['p1', 'p2']);
    expect(validateShow(s).errors).toEqual([]);
  });

  it('dedupes', () => {
    expect(sees(set(base(), ['p2', 'p1', 'p2']))).toEqual(['p2', 'p1']);
  });

  it('drops unknown ids and dream ids', () => {
    expect(sees(set(base(), ['p1', 'nope', 'm2', 'm1']))).toEqual(['p1']);
  });

  it('null deletes the field', () => {
    const s = set(base(), ['p1']);
    expect('sees' in set(s, null).clips[0]).toBe(false);
  });

  it('an empty list, or only invalid ids, deletes the field', () => {
    const s = set(base(), ['p1']);
    expect('sees' in set(s, []).clips[0]).toBe(false);
    expect('sees' in set(s, ['nope', 'm2']).clips[0]).toBe(false);
  });

  it('no change returns the same show', () => {
    const s = set(base(), ['p1']);
    expect(set(s, ['p1'])).toBe(s);
    const b = base();
    expect(set(b, null)).toBe(b);
  });

  it('only a dream clip sees: a pulse clip is left alone', () => {
    const b = base();
    expect(set(b, ['p2'], 'p1')).toBe(b);
  });

  it('undo restores the clip', () => {
    const b = base(), h = new History();
    const s = set(b, ['p1']);
    h.record(b, 'x');
    expect(h.undo(s)).toBe(b);
    expect(sees(b)).toBeUndefined();
  });

  it('sets sees and world in one patch', () => {
    const s = applyEdit(base(), { kind: 'setClip', clip: 'm1', patch: { sees: ['p1'], world: 'stitches' } });
    expect(s.clips[0]).toMatchObject({ sees: ['p1'], world: 'stitches' });
  });
});
