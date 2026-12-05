/**
 * A show on the widget runtime: at every step it asks the pure scheduler which clips play and how strongly, resets the
 * ones starting in that step, sets the moment from the song's structure, and hands the runtime its slots. Every clip is an
 * instance of its own, loaded at once, in the order a show is saved, so the studio and the render page load alike. Live
 * (startLive), in render pages (exposeRenderApi) and paused previews all go through reset() and step(). A clip whose curve
 * moves how present gets its knobs here, at every step, as a function of the time: the runtime knows nothing of it.
 */
import type { Stepper } from '../../widgets/driver';
import { knobValue, newFeatures, resolveKnobs } from '../../widgets/features';
import { studioLayers } from '../../widgets/layers-source';
import type { RuntimeLike, Slot } from '../../widgets/runtime';
import type { Features, InstanceSpec, Param, Region, SlotLayer, WidgetMeta } from '../../widgets/types';
import { dreamAt, type DreamFrame } from './dream';
import { heardPicks } from './note-values';
import { clipsAt, entriesBetween, scheduleAt, type ScheduledWidget } from './schedule';
import { DREAM, hasHowPresent, instanceKey, listenOf, picksId, sortedClips, widgetOfKey, type KnobSetting, type Show } from './show';

/** A slot with its layer. */
export type ShowSlot = Slot & { layer?: SlotLayer };
/** What the Conductor needs of a runtime: RuntimeLike, with load taking instance specs and slots their layers. */
export interface ShowRuntime extends Omit<RuntimeLike, 'load' | 'step'> {
  load(specs: readonly (string | InstanceSpec)[]): void;
  step(t: number, dt: number, slots: readonly ShowSlot[]): void;
  /** What the dream's knobs follow: the song's features, or an instance's own. A runtime without them gives no drives. */
  readonly ctx?: { feat: Features };
  /** The sight canvas (the seen clips' drawing on black, cleared each step), made when first asked for. */
  sight?(): HTMLCanvasElement;
  instance?(key: string): { own: boolean; feat: Features } | undefined;
}

/** The instances of a show, one per clip, in the order a show is saved. own: it listens to a part or has a curve.
    notes: a set of picks' notes, so a pick is the note itself and needs no song to look it up in; none for a missing set. */
export function showInstances(show: Show): InstanceSpec[] {
  return sortedClips(show.clips).map((c) => {
    const listen = listenOf(c), id = picksId(listen);
    return { key: instanceKey(c), widget: c.widget, ...(listen !== undefined ? { listen } : {}), own: listen !== undefined || !!c.intensity?.length,
      ...(id !== null ? { notes: heardPicks(show.picks?.[id]?.notes ?? []) } : {}) };
  });
}

/** The layer a slot carries, or undefined when the clip has no curve and no region (today's path). moved: its curve moves
    how present, so it neither fades nor thins. */
function slotLayer(w: ScheduledWidget, moved = false, seen = false): SlotLayer | undefined {
  const pivots = moved ? undefined : w.pivots;
  let region = w.widget === DREAM ? undefined : w.region;   // a dream's region is where the sidecar's picture goes, not a window to stamp
  if (!pivots && !region && !seen) return undefined;
  const layer: SlotLayer = {};
  if (pivots) layer.pivots = pivots;
  if (pivots && w.thin) layer.thin = w.thin;
  // A seen clip always draws in a window, so its picture can also be stamped on the sight canvas.
  if (seen) { region = region ? { ...region, mode: 'window' } : FULL_WINDOW; layer.sight = true; }
  if (region) layer.region = region;
  return layer;
}
const FULL_WINDOW: Region = { mode: 'window', shape: 'rect', x: 0.5, y: 0.5, w: 1, h: 1, feather: 0 };
/** The clips any dream clip of the show names in sees: decided from the show, not from the moment. */
export const seenClips = (show: Show): Set<string> => new Set(show.clips.filter((c) => c.widget === DREAM).flatMap((c) => c.sees ?? []));

/** A clip's knobs with its curve at g (lab/layers/present.js): what moves gets a new base, its drive kept. */
function knobsOnGraph(params: readonly Omit<Param, 'icon'>[], knobs: Record<string, KnobSetting>, g: number): Record<string, KnobSetting> {
  const now: Record<string, number> = {}, out = { ...knobs };
  for (const [key, s] of Object.entries(knobs)) {
    const base = typeof s === 'number' ? s : s.base;
    if (base !== undefined) now[key] = base;
  }
  for (const [key, base] of Object.entries(studioLayers().presentAt(params, now, g))) {
    const s = knobs[key];
    out[key] = s !== undefined && typeof s !== 'number' ? { ...s, base } : base;
  }
  return out;
}

/** ctx.moment at t: which of the song's structure marks it is past (their times, sorted). lewitt opens a new wall when it
    changes. A function of the time alone, like everything a clip is handed. */
export function momentAt(marks: readonly number[], t: number): string {
  let i = 0;
  while (i < marks.length && marks[i] <= t) i++;
  return String(i);
}

const EMPTY: Record<string, KnobSetting> = {};

/** How a paused preview builds its picture: `seconds` of the song before t, in steps of 1/hz s. */
export interface Warmup { seconds: number; hz: number }
/** A paused seek, at once (also while scrubbing): one second at the display's pace. */
export const QUICK: Warmup = { seconds: 1, hz: 60 };
/** Once the playhead rests: widgets that build their picture over time (Kandinsky, the current) get four seconds, in
    steps of 1/20 s, the longest step live playing takes, so it costs little more than QUICK. */
export const SETTLED: Warmup = { seconds: 4, hz: 20 };

/** The steps preview(t, w) takes: reset at t0 = t − w.seconds (not before 0), then steps of about 1/w.hz up to t. */
function previewSteps(t: number, w: Warmup): { t0: number; times: number[] } {
  const t0 = Math.max(0, t - w.seconds);
  if (!(t > t0)) return { t0, times: [] };
  const n = Math.max(1, Math.round((t - t0) * w.hz));
  return { t0, times: Array.from({ length: n }, (_, i) => t0 + ((t - t0) * (i + 1)) / n) };
}

/** What the widgets are given at x: who plays, how strongly, with which knobs, what they hear, where and how intensely. */
type MetaOf = Parameters<typeof scheduleAt>[2];
const scheduleKey = (show: Show, x: number, own: ReadonlySet<string>, meta?: MetaOf) => {
  const seen = seenClips(show);
  return JSON.stringify(scheduleAt(show, x, meta).map((w) => [w.id, w.weight, w.knobs, w.listen, own.has(w.id), slotLayer(w, false, seen.has(w.clip)), w.intensityMoves]));
};
const ownKeys = (show: Show): Set<string> => new Set(showInstances(show).filter((s) => s.own).map((s) => s.key));

/** Would preview(t) (QUICK or SETTLED) draw the same picture for show b as for show a? It compares what the Conductor would
    hand the runtime at the reset and at every preview step (and who it resets on the way), so an edit to a clip the preview
    does not reach leaves a paused picture as it is. Picks are not in the schedule, so any change of them counts. */
export function samePreview(a: Show, b: Show, t: number, meta?: MetaOf): boolean {
  if (a === b) return true;
  if (a.picks !== b.picks && JSON.stringify(a.picks) !== JSON.stringify(b.picks)) return false;
  const ownA = ownKeys(a), ownB = ownKeys(b);
  for (const w of [QUICK, SETTLED]) {
    const { t0, times } = previewSteps(t, w);
    for (const x of [t0, ...times]) if (scheduleKey(a, x, ownA, meta) !== scheduleKey(b, x, ownB, meta)) return false;
    if (JSON.stringify(entriesBetween(a, t0, t)) !== JSON.stringify(entriesBetween(b, t0, t))) return false;
  }
  return true;
}

export class Conductor implements Stepper {
  private show: Show;
  private lastT = 0;
  private moment = '';
  /** The knob settings each instance has in the runtime now. */
  private applied = new Map<string, string>();
  /** What the runtime was loaded with, per instance key (JSON of loadSpec). */
  private loaded = new Map<string, string>();
  /** instance key → widget id, for the widget's knobs. */
  private widgetOf = new Map<string, string>();
  /** The start of the run of dream clips last handed out (null: none playing), and whether the next frame starts the dream again. */
  private dreamStart: number | null = null;
  private dreamReset = false;

  /** meta: by widget id. marks: the times of the song's structure marks, sorted: what ctx.moment follows. */
  constructor(private readonly rt: ShowRuntime, show: Show, readonly meta: (widget: string) => WidgetMeta | undefined,
    private readonly marks: readonly number[] = []) {
    this.show = show;
    const specs = showInstances(show);
    this.load(specs);
    for (const c of show.clips) this.applyKnobs(instanceKey(c), c.knobs ?? EMPTY);
  }

  get current(): Show { return this.show; }

  /** Live edit: loads new clips, updates knobs in place, never resets the picture, but for a clip that was not playing at
      this time and now is (added, or moved here): it starts as a clip starts, with its reset. */
  setShow(show: Show): void {
    const was = new Set(clipsAt(this.show, this.lastT).map(instanceKey));
    this.show = show;
    this.load(showInstances(show));
    const playing = scheduleAt(show, this.lastT, this.meta);
    for (const w of playing) if (!was.has(w.id)) { this.applyKnobs(w.id, w.knobs); this.rt.resetWidget(w.id); }
    for (const w of playing) this.applyKnobs(w.id, this.knobsAt(w, this.lastT));
  }

  /** Seek: the picture starts again at t. */
  reset(t: number): void {
    const show = this.show;
    this.setMomentAt(t);   // before reset(): lewitt's reset() remembers the moment
    const playing = scheduleAt(show, t, this.meta);
    for (const w of playing) this.applyKnobs(w.id, w.knobs);   // a reset may read a knob: it gets what a note holds at t, not yet a curve's
    this.rt.reset(t);
    this.lastT = t;
    for (const w of playing) this.applyKnobs(w.id, this.knobsAt(w, t));
  }

  step(t: number, dt: number): void {
    const show = this.show, playing = scheduleAt(show, t, this.meta);
    for (const e of entriesBetween(show, this.lastT, t)) {
      const w = playing.find((p) => p.id === e.id);
      if (w) this.applyKnobs(w.id, w.knobs);
      this.rt.resetWidget(e.id);
    }
    this.setMomentAt(t);
    const slots: ShowSlot[] = [], seen = seenClips(show);
    for (const w of playing) {
      this.applyKnobs(w.id, this.knobsAt(w, t));
      const slot: ShowSlot = { id: w.id, receiving: w.receiving, weight: w.weight }, layer = slotLayer(w, this.moved(w), seen.has(w.clip));
      if (layer) slot.layer = layer;
      slots.push(slot);
    }
    this.rt.step(t, dt, slots);
    this.lastT = t;
  }

  /** What the dream is told now (at the last step), or null when no dream clip dreams: knobs resolved as for every widget,
      the drives from the dream clip's own pulse when it listens to a part. reset: a new run of dream clips began since the
      last frame handed out. */
  dreamNow(): DreamFrame | null {
    const t = this.lastT, d = dreamAt(this.show, t, studioLayers().automationAt);
    if (!d) { this.dreamStart = null; return null; }
    if (d.start !== this.dreamStart) { this.dreamStart = d.start; this.dreamReset = true; }
    const m = this.meta(DREAM), at = scheduleAt(this.show, t, this.meta);
    if (!m) return null;
    // Each playing dream clip's knobs, blended by its share, so a stitch of two clips glides from one feel to the other.
    const knob: Record<string, number> = {};
    for (const { clip, share } of d.clips) {
      const w = at.find((x) => x.clip === clip.id);
      if (!w) continue;
      const states = resolveKnobs(m.params, this.knobsAt(w, t)), inst = this.rt.instance?.(w.id);
      const feat = (inst?.own ? inst.feat : this.rt.ctx?.feat) ?? newFeatures();
      for (const q of m.params) knob[q.key] = (knob[q.key] ?? 0) + share * knobValue(q as Param, states[q.key], feat);
    }
    const v = (key: string): number => knob[key] ?? 0;
    const mix = d.mix * v('presence');
    if (mix <= 0.002) return null;
    const reset = this.dreamReset;
    this.dreamReset = false;
    return { t, worlds: d.worlds, mix, strength: Math.min(0.95, v('depth') * (0.5 + 0.5 * mix)), keep: v('glue'), rate: v('follow'),
      drift: v('drift'), rate_new: v('land'), through: v('through'), reset, region: d.region, sight: d.sees.length > 0,
      hold: v('hold'), push: v('push'), ripple: v('ripple'), reveal: v('reveal'), trace: v('trace'), spot: v('spot'), flow: v('flow') };
  }

  /** The picture of the seen clips on black at the last step (what a sight frame dreams from), or null without a runtime sight. */
  sightCanvas(): HTMLCanvasElement | null { return this.rt.sight?.() ?? null; }

  /** A paused seek: reset(t − w.seconds), then steps of 1/w.hz s up to t, so the picture at t shows. QUICK (one second,
      60 steps) by default. */
  preview(t: number, w: Warmup = QUICK): void {
    const { t0, times } = previewSteps(t, w);
    this.reset(t0);
    let last = t0;
    for (const x of times) { this.step(x, x - last); last = x; }
  }

  /** Whether a clip's curve moves how present: asked for, and the widget has the slider. */
  private moved(w: ScheduledWidget): boolean {
    const m = w.intensityMoves === 'present' ? this.meta(w.widget) : undefined;
    return !!m && hasHowPresent(m.params);
  }

  /** The knobs a clip plays with at t. */
  private knobsAt(w: ScheduledWidget, t: number): Record<string, KnobSetting> {
    if (!this.moved(w)) return w.knobs;
    return knobsOnGraph(this.meta(w.widget)!.params, w.knobs, studioLayers().automationAt(w.pivots, t));
  }

  private setMomentAt(t: number): void {
    const m = momentAt(this.marks, t);
    if (m !== this.moment) { this.moment = m; this.rt.setMoment(m); }
  }

  /** Loads the instances new to the runtime, and those whose spec changed (a curve added makes one own). Always as specs:
      an instance key is not a widget id. */
  private load(specs: readonly InstanceSpec[]): void {
    const todo: InstanceSpec[] = [];
    for (const s of specs) {
      this.widgetOf.set(s.key, s.widget);
      const json = JSON.stringify(s);
      if (this.loaded.get(s.key) === json) continue;
      this.loaded.set(s.key, json);
      todo.push(s);
    }
    if (todo.length) this.rt.load(todo);
  }

  private applyKnobs(key: string, knobs: Record<string, KnobSetting>): void {
    const k = JSON.stringify(knobs);
    if (this.applied.get(key) === k) return;
    const m = this.meta(this.widgetOf.get(key) ?? widgetOfKey(key));
    if (!m) return;
    this.applied.set(key, k);
    this.rt.setKnobs(key, resolveKnobs(m.params, knobs));
  }
}
