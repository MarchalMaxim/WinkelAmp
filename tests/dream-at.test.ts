import { describe, expect, it } from 'vitest';
import { Conductor } from '../src/studio/show/conductor';
import { dreamAt } from '../src/studio/show/dream';
import { applyEdit, editGroup } from '../src/studio/show/edit';
import { canonicalShow, repairShow, validateShow, type Clip, type Show } from '../src/studio/show/show';
import type { Features, KnobMap, Pivot, WidgetMeta } from '../src/widgets/types';

const INK = 'ink in water', AMBER = 'molten amber';
const dream = (id: string, start: number, end: number, track: number, world: string | undefined, more: Partial<Clip> = {}): Clip =>
  ({ id, start, end, track, widget: 'dream', fade: 1, ...(world ? { world } : {}), ...more });
const show = (...clips: Clip[]): Show => ({ version: 3, id: 'demo', song: 'demo', clips });
const flat = (p: readonly Pivot[] | undefined, t: number): number => (p?.length ? p[0].v + (p[p.length - 1].v - p[0].v) * Math.min(1, Math.max(0, (t - p[0].t) / (p[p.length - 1].t - p[0].t))) : 1);

describe('dreamAt', () => {
  it('nothing without a dream clip with a world', () => {
    expect(dreamAt(show({ id: 'a', start: 0, end: 9, track: 0, widget: 'squares' }), 3, flat)).toBeNull();
    expect(dreamAt(show(dream('a', 0, 9, 0, undefined)), 3, flat)).toBeNull();
    expect(dreamAt(show(dream('a', 0, 9, 0, INK)), 9, flat)).toBeNull();
  });
  it('one clip: its world, mix its fade', () => {
    const s = show(dream('a', 0, 10, 0, INK));
    expect(dreamAt(s, 5, flat)).toMatchObject({ worlds: [[INK, 1]], mix: 1, start: 0, region: null });
    expect(dreamAt(s, 0.5, flat)!.mix).toBeCloseTo(0.5, 9);
  });
  it('an overlap cross-fades: the weights follow the fades and sum to 1', () => {
    const s = show(dream('a', 0, 10, 0, INK), dream('b', 8, 18, 1, AMBER));
    const mid = dreamAt(s, 9, flat)!;   // a is 1 s from its end: its weight is 1 s / 1 s fade = 1 at the border, b has just begun
    const early = dreamAt(s, 8.5, flat)!, late = dreamAt(s, 9.5, flat)!;
    expect(early.worlds.map(([, w]) => w).reduce((a, b) => a + b)).toBeCloseTo(1, 9);
    const w = (d: typeof early, text: string) => d.worlds.find(([x]) => x === text)![1];
    expect(w(early, INK)).toBeGreaterThan(w(early, AMBER));
    expect(w(late, AMBER)).toBeGreaterThan(w(late, INK));
    expect(mid.start).toBe(0);
  });
  it('the same world named twice is one world; a return after an unbroken run keeps its start', () => {
    const s = show(dream('a', 0, 10, 0, INK), dream('b', 8, 18, 1, AMBER), dream('c', 16, 24, 0, INK));
    expect(dreamAt(s, 17, flat)!.worlds.map(([x]) => x).sort()).toEqual([AMBER, INK].sort());
    expect(dreamAt(s, 20, flat)).toMatchObject({ worlds: [[INK, 1]], start: 0 });
  });
  it('a gap breaks the run: the start changes (the sidecar starts again)', () => {
    const s = show(dream('a', 0, 10, 0, INK), dream('c', 12, 24, 0, INK));
    expect(dreamAt(s, 5, flat)!.start).toBe(0);
    expect(dreamAt(s, 14, flat)!.start).toBe(12);
  });
  it('the intensity lane sets how far it dreams', () => {
    const s = show(dream('a', 0, 10, 0, INK, { fade: 0, intensity: [{ t: 0, v: 1 }, { t: 10, v: 0 }] }));
    expect(dreamAt(s, 5, flat)!.mix).toBeCloseTo(0.5, 9);
    expect(dreamAt(s, 10 - 1e-9, flat)!.mix).toBeCloseTo(0, 6);
  });
  it('the region as top-left fractions, blended by weight in an overlap so it slides rather than jumps', () => {
    const region = { mode: 'window' as const, shape: 'rect' as const, x: 0.75, y: 0.5, w: -0.5, h: 1 };
    const s = show(dream('a', 0, 6, 0, INK, { fade: 0 }), dream('b', 4, 10, 1, AMBER, { fade: 0, region }));
    expect(dreamAt(s, 2, flat)!.region).toBeNull();
    expect(dreamAt(s, 5, flat)!.region).toEqual([0.25, 0, 0.75, 1]);
    expect(dreamAt(s, 8, flat)!.region).toEqual([0.5, 0, 0.5, 1]);
  });
  it('a curve that moves how present is not counted twice', () => {
    const s = show(dream('a', 0, 10, 0, INK, { fade: 0, intensity: [{ t: 0, v: 1 }, { t: 10, v: 0 }], intensityMoves: 'present' }));
    expect(dreamAt(s, 5, flat)!.mix).toBe(1);
  });
});

describe('the world field', () => {
  it('survives canonicalShow and validates; a bad one is repaired', () => {
    const s = show(dream('a', 0, 10, 0, INK));
    const back = JSON.parse(canonicalShow(s)) as Show;
    expect(back.clips[0].world).toBe(INK);
    expect(validateShow(back).errors).toEqual([]);
    expect(validateShow(show(dream('a', 0, 10, 0, undefined))).warnings.map((w) => w.path)).toContain('clips[0].world');
    const bad = show({ ...dream('a', 0, 10, 0, INK), world: '  ' });
    expect(repairShow(bad, {}).show.clips[0].world).toBeUndefined();
  });
  it('setClip sets and clears it, in one undo group', () => {
    const s = show(dream('a', 0, 10, 0, INK)), env = { curve: flat };
    const e = { kind: 'setClip', clip: 'a', patch: { world: ' amber ' } } as const;
    expect(applyEdit(s, e, env).clips[0].world).toBe('amber');
    expect(editGroup(e)).toBe('world:a');
    expect(applyEdit(s, { kind: 'setClip', clip: 'a', patch: { world: null } }, env).clips[0].world).toBeUndefined();
  });
});

describe('Conductor.dreamNow', () => {
  const P = (key: string, min: number, max: number, value: number, drive = '') => ({ key, min, max, value, ...(drive ? { drive: drive as '+hit' } : {}) });
  const META: WidgetMeta = { id: 'dream', name: 'Dream', blurb: '', tag: '', verdict: null,
    params: [P('depth', 0.35, 0.95, 0.62, '+hit'), P('glue', 0, 0.8, 0.4), P('follow', 0, 1, 0.45), P('drift', 0, 1, 0.1, '+loud'), P('through', 0, 1, 0), P('presence', 0, 1, 1)] };
  const feat = (over: Partial<Features>): Features => ({ level: 0, rate: 0, pitch: 0.5, bass: 0, density: 0, hit: 0, loud: 0, pace: 0, rel: 0, ...over });
  const runtime = (f: Features) => ({ knobs: {} as Record<string, KnobMap>, ctx: { feat: f }, load() {}, setKnobs() {}, setMoment() {}, reset() {}, resetWidget() {}, step() {} });
  const make = (s: Show, f: Features) => new Conductor(runtime(f), s, () => META);

  it('is null with no dream, else the knobs resolved, strength = depth x (0.5 + 0.5 mix), the drives followed', () => {
    const c = make(show({ id: 'x', start: 0, end: 9, track: 0, widget: 'squares' }), feat({}));
    c.reset(3);
    expect(c.dreamNow()).toBeNull();
    const s = show(dream('a', 0, 20, 0, INK, { knobs: { through: 0.3 } }));
    const quiet = make(s, feat({})), hit = make(s, feat({ hit: 1, loud: 1 }));
    quiet.reset(5); hit.reset(5);
    const q = quiet.dreamNow()!, h = hit.dreamNow()!;
    expect(q).toMatchObject({ t: 5, mix: 1, keep: 0.4, rate: 0.45, through: 0.3, reset: true, region: null, worlds: [[INK, 1]] });
    expect(q.strength).toBeCloseTo(0.62, 9);
    expect(h.strength).toBeGreaterThan(q.strength);
    expect(h.drift).toBeGreaterThan(q.drift);
    expect(quiet.dreamNow()!.reset).toBe(false);
  });
  it('the hold-and-move fields come through, and are 0 (trace: its default) for a clip without them', () => {
    const meta: WidgetMeta = { ...META, params: [...META.params, P('hold', 0, 8, 0), P('push', 0, 1, 0), P('ripple', 0, 1, 0), P('reveal', 0, 1, 0), P('trace', 0.1, 4, 1)] };
    const mk = (s: Show) => new Conductor(runtime(feat({})), s, () => meta);
    const old = mk(show(dream('a', 0, 20, 0, INK)));
    old.reset(5);
    expect(old.dreamNow()).toMatchObject({ hold: 0, push: 0, ripple: 0, reveal: 0, trace: 1 });
    const c = mk(show(dream('a', 0, 20, 0, INK, { knobs: { hold: 3, push: 0.5, ripple: 0.2, reveal: 0.3, trace: 1.5 } })));
    c.reset(5);
    expect(c.dreamNow()).toMatchObject({ hold: 3, push: 0.5, ripple: 0.2, reveal: 0.3, trace: 1.5 });
    // a META from before the knobs existed: all 0
    const bare = make(show(dream('a', 0, 20, 0, INK)), feat({}));
    bare.reset(5);
    expect(bare.dreamNow()).toMatchObject({ hold: 0, push: 0, ripple: 0, reveal: 0, trace: 0 });
  });
  it('spot and flow come through, and are 0 for a clip or a META without them', () => {
    const meta: WidgetMeta = { ...META, params: [...META.params, P('hold', 0, 8, 0), P('spot', 0, 1, 0), P('flow', 0, 1, 0)] };
    const mk = (s: Show) => new Conductor(runtime(feat({})), s, () => meta);
    const old = mk(show(dream('a', 0, 20, 0, INK, { knobs: { hold: 3 } })));
    old.reset(5);
    expect(old.dreamNow()).toMatchObject({ hold: 3, spot: 0, flow: 0 });
    const c = mk(show(dream('a', 0, 20, 0, INK, { knobs: { hold: 6, spot: 0.8, flow: 0.2 } })));
    c.reset(5);
    expect(c.dreamNow()).toMatchObject({ hold: 6, spot: 0.8, flow: 0.2 });
    const bare = make(show(dream('a', 0, 20, 0, INK, { knobs: { spot: 0.8 } })), feat({}));
    bare.reset(5);
    expect(bare.dreamNow()).toMatchObject({ spot: 0, flow: 0 });
    // a stitch glides from one clip's spot to the other's
    const s = show(dream('a', 0, 10, 0, INK, { fade: 2, knobs: { spot: 0 } }), dream('b', 8, 18, 1, AMBER, { fade: 2, knobs: { spot: 1 } }));
    const st = mk(s);
    st.reset(9);
    expect(st.dreamNow()!.spot).toBeCloseTo(0.5, 9);
  });
  it('a stitch of two clips does not dip, and its knobs glide from one clip to the other', () => {
    const s = show(dream('a', 0, 10, 0, INK, { fade: 2, knobs: { through: 0 } }), dream('b', 8, 18, 1, AMBER, { fade: 2, knobs: { through: 1 } }));
    const c = make(s, feat({}));
    const at = (t: number) => { c.reset(t); return c.dreamNow()!; };
    expect(at(9).mix).toBeCloseTo(1, 9);
    expect(at(9).through).toBeCloseTo(0.5, 9);
    expect(at(8.5).through).toBeLessThan(at(9.5).through);
  });
  it('presence turns it down, and a new run asks for a reset', () => {
    const s = show(dream('a', 0, 5, 0, INK, { knobs: { presence: 0.5 }, fade: 0 }), dream('b', 8, 12, 0, INK, { fade: 0 }));
    const c = make(s, feat({}));
    c.reset(2);
    expect(c.dreamNow()!.mix).toBeCloseTo(0.5, 9);
    c.reset(6.5);
    expect(c.dreamNow()).toBeNull();
    c.reset(9);
    expect(c.dreamNow()!.reset).toBe(true);
  });
  it('sees: kept on save, checked, repaired, and the frame says sight', () => {
    const sq: Clip = { id: 'sq', start: 0, end: 20, track: 0, widget: 'squares' };
    const s = show(sq, dream('a', 2, 12, 1, INK, { sees: ['sq', 'ghost'] }));
    expect(JSON.parse(canonicalShow(s)).clips[1].sees).toEqual(['sq', 'ghost']);
    expect(validateShow(s).warnings.some((w) => w.path === 'clips[1].sees' && w.message.includes('ghost'))).toBe(true);
    expect(repairShow(s, {}).show.clips[1].sees).toEqual(['sq']);
    expect(validateShow(show({ ...sq, sees: ['sq'] })).warnings.some((w) => w.path === 'clips[0].sees')).toBe(true);
    expect(dreamAt(s, 5, flat)!.sees).toEqual(['sq', 'ghost']);
    expect(dreamAt(show(sq, dream('a', 2, 12, 1, INK)), 5, flat)!.sees).toEqual([]);
    const c = make(show(sq, dream('a', 2, 12, 1, INK, { sees: ['sq'] })), feat({}));
    c.reset(5);
    expect(c.dreamNow()!.sight).toBe(true);
    expect(make(show(dream('a', 2, 12, 1, INK)), feat({})).dreamNow()).toBeNull();
  });
});
