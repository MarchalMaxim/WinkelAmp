// The dream studio's layout: moods (dream clips) on the two bottom rows, the Mood row; pulses above them.
// The Store's shape hook runs dreamShape after every edit, so the layout holds however a clip was added or dragged.
import { DREAM, freeTrack, overlaps, type Clip, type KnobSetting, type Show } from '../studio/show/show';
import type { ShowEdit } from '../studio/show/edit';
import { DEFAULT_WORLDS } from '../studio/show/dream';
import type { DreamWords } from './words';

export const MOOD_TRACKS = [0, 1] as const;
export const PULSE_BASE = 2;
/** Seconds a new mood fades in and out. */
export const MOOD_FADE = 2;
export const isMood = (c: { widget: string }): boolean => c.widget === DREAM;
/** A new mood's knobs: they match the dream widget's defaults except where the pulse-only dream needs calmer ones. A picture
    holds 6 s while hits patch it where they land and the rest slowly keeps dreaming (spot, flow). */
export const MOOD_KNOBS: Record<string, KnobSetting> = { depth: { base: 0.62, drive: '', depth: 0.5 }, glue: 0.28, drift: { base: 0.1, drive: '+loud', depth: 0.3 }, land: 0.65,
  hold: 6, push: 0.5, ripple: 0.2, reveal: 0.3, trace: 1.5, spot: 0.8, flow: 0.2 };

const byId = (a: Clip, b: Clip): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The show with its layout enforced, next itself when nothing moves, or null when a mood has no free row (the edit is refused). */
export function dreamShape(next: Show, prev: Show, edit: ShowEdit | undefined, pulse: ReadonlyMap<string, { knobs: Record<string, KnobSetting> }>): Show | null {
  const starting = edit?.kind === 'addClip' || edit?.kind === 'placePicks';
  const known = new Set(prev.clips.map((c) => c.id));
  const live = new Set(next.clips.filter((c) => !isMood(c)).map((c) => c.id));
  const out = new Map<string, Clip>();
  const put = (c: Clip, o: Partial<Clip>): void => {
    if (!Object.keys(o).length) { out.set(c.id, c); return; }
    const n = { ...c, ...o };
    if (n.sees === undefined) delete n.sees;   // an emptied sees is deleted, not left undefined
    out.set(c.id, n);
  };

  const withStart = (c: Clip): Partial<Clip> => {
    const o: Partial<Clip> = {};
    if (starting && !known.has(c.id) && c.knobs === undefined) {
      if (isMood(c)) { o.knobs = structuredClone(MOOD_KNOBS); o.fade = c.fade ?? MOOD_FADE; }
      else { const k = pulse.get(c.widget)?.knobs; if (k && Object.keys(k).length) o.knobs = structuredClone(k); }
    }
    if (isMood(c) && c.sees !== undefined) {
      const kept = c.sees.filter((id) => live.has(id));
      if (kept.length !== c.sees.length) o.sees = kept.length ? kept : undefined;
    }
    return o;
  };

  const placed: Clip[] = [];
  const moods = next.clips.filter(isMood).sort((a, b) => a.start - b.start || byId(a, b));
  for (const c of moods) {
    const want = (MOOD_TRACKS as readonly number[]).includes(c.track) ? c.track : 0;
    const order = [want, ...MOOD_TRACKS.filter((t) => t !== want)];
    const track = order.find((t) => !placed.some((p) => p.track === t && overlaps(p, c)));
    if (track === undefined) return null;
    const o = withStart(c);
    if (track !== c.track) o.track = track;
    put(c, o);
    placed.push({ ...c, track });
  }

  const placedPulses: Clip[] = [];
  const pulses = next.clips.filter((c) => !isMood(c)).sort((a, b) => a.track - b.track || a.start - b.start || byId(a, b));
  for (const c of pulses) {
    const keep = c.track >= PULSE_BASE && !placedPulses.some((p) => p.track === c.track && overlaps(p, c));
    const track = keep ? c.track : freeTrack(placedPulses, c, Math.max(PULSE_BASE, c.track));
    const o = withStart(c);
    if (track !== c.track) o.track = track;
    put(c, o);
    placedPulses.push({ ...c, track });
  }

  const clips = next.clips.map((c) => out.get(c.id)!);
  if (clips.every((c, i) => c === next.clips[i])) return next;
  return { ...next, clips };
}

/** The world a mood should have after its ties changed: the tied widgets' words, or undefined to keep the current one.
    Only an empty, untouched or earlier prefilled world is replaced; a world the owner edited never is. */
export function prefillWorld(current: string | undefined, previousTied: readonly string[], nowTied: readonly string[], words: DreamWords): string | undefined {
  const wordsOf = (ids: readonly string[]): string | undefined => {
    const list = [...new Set(ids)].map((id) => words.get(id)?.words.trim()).filter((w): w is string => !!w);
    return list.length ? list.join(', ') : undefined;
  };
  const cur = current?.trim() ?? '';
  const before = wordsOf(previousTied);
  if (cur !== '' && cur !== DEFAULT_WORLDS[0] && cur !== before) return undefined;
  // Words that came from a tie nobody follows any more go back to the untouched start, so the next tie fills them again.
  return wordsOf(nowTied) ?? (before !== undefined && cur === before ? DEFAULT_WORLDS[0] : undefined);
}
