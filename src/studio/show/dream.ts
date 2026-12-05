/**
 * What the dream is told at a moment, pure: the dream clips playing at t, the worlds they name and how heavily, how far it
 * dreams, where, and since when the run of dream clips has been unbroken (the sidecar starts its picture again when that changes).
 */
import type { Pivot } from '../../widgets/types';
import { edgeWeight } from './schedule';
import type { Clip, Show } from './show';
import { DREAM } from './show';

/** Starting points for a world, offered in the clip panel (the sidecar's own five). */
export const DEFAULT_WORLDS: readonly string[] = [
  'macro photograph of glowing ink smoke blooming in dark water, soft light, depth of field',
  'molten amber glass flowing and dripping, warm backlight, macro photograph, bokeh',
  'frost crystals and moonlight spreading over dark glass, macro photograph, delicate',
  'a surreal dream, a glowing forest of glass reeds under a dark violet sky, mist, cinematic photograph',
  'silk ribbons turning into aurora over black water, surreal dream, soft light',
];

/** [x, y, w, h] as fractions of the stage, top left first. */
export type Rect = [number, number, number, number];

export interface DreamAt {
  /** [text, weight]: weights sum to 1 (a world named by two clips counts once) */
  worlds: [string, number][];
  /** the playing clips' weights summed, at most 1: how far it dreams (a stitch of two worlds does not dip) */
  mix: number;
  /** where the unbroken run of dream clips began, song seconds */
  start: number;
  /** where it dreams: the playing clips' regions blended by weight, or null for the whole stage */
  region: Rect | null;
  /** the playing clips and their share of the weight (summing to 1): the dream's knobs are blended by it */
  clips: { clip: Clip; share: number }[];
  /** the union of the playing clips' sees: the clips the dream dreams from instead of the stage; empty: the whole stage */
  sees: string[];
}

/** What the page sends the sidecar with each stage JPEG (scripts/dream/server.py). */
export interface DreamFrame {
  t: number; worlds: [string, number][]; mix: number;
  /** the final denoise strength: depth × (0.5 + 0.5 mix) */
  strength: number;
  /** glue and follow, per second at 30 fps */
  keep: number; rate: number;
  /** radians per second */
  drift: number;
  /** extra follow where something was newly lit (the sidecar's rate_new), per frame at 30 fps; the dream knob 'land' */
  rate_new: number;
  /** how much of the crisp stage is laid over the dream (the page composites) */
  through: number;
  /** a new unbroken run of dream clips, or a seek */
  reset: boolean;
  region: Rect | null;
  /** the dream's input is the sight picture (only the seen clips' drawing, on black) and its output a glow laid over the stage */
  sight: boolean;
  /** hold-and-move (the dream studio's screen only; the sidecar ignores these): seconds a painted picture holds, 0 = a new one every frame */
  hold: number;
  /** how hard hits push the held picture away, 0..1 */
  push: number;
  /** how much hits ripple the held picture, 0..1 */
  ripple: number;
  /** how dark the held picture stays except where hits light it, 0..1 */
  reveal: number;
  /** seconds a hit's mark lasts */
  trace: number;
  /** while a picture holds: how much each hit lets the new picture in around where it landed, 0..1 */
  spot: number;
  /** while a picture holds: how fast the rest of it keeps following the dream, 0..1 (1: a new picture every frame) */
  flow: number;
}

/** The dream at t, or null with no dream clip playing. curve: WaLayers.automationAt, the intensity lane. A clip with no world
    is left out; mix may be 0 (a clip at its edge or a curve turned right down). */
export function dreamAt(show: Show, t: number, curve: (p: readonly Pivot[] | undefined, t: number) => number): DreamAt | null {
  const dreams = show.clips.filter((c) => c.widget === DREAM && !!c.world?.trim());
  const playing = dreams.filter((c) => c.start <= t && t < c.end);
  if (!playing.length) return null;
  // A curve that moves how present reaches the dream through the presence knob (the Conductor), so it is not counted here too.
  // The dream's mix is an opacity, not a paste-back on a keeping canvas, so its edge is linear and two fades crossing sum to 1.
  const weighed = playing.map((c) => ({ c, w: Math.sqrt(edgeWeight(c, t)) * (c.intensity?.length && c.intensityMoves !== 'present' ? curve(c.intensity, t) : 1) }));
  const byText = new Map<string, number>();
  let sum = 0;
  for (const x of weighed) {
    byText.set(x.c.world!.trim(), (byText.get(x.c.world!.trim()) ?? 0) + x.w);
    sum += x.w;
  }
  const worlds = [...byText].map(([text, w]): [string, number] => [text, sum > 0 ? w / sum : 1 / byText.size]);
  const clips = weighed.map((x) => ({ clip: x.c, share: sum > 0 ? x.w / sum : 1 / weighed.length }));
  // The run: back from t through every dream clip that touches it, so a gap breaks it and an overlap or a return after a touch does not.
  let start = Math.min(...playing.map((c) => c.start)), grew = true;
  while (grew) {
    grew = false;
    for (const c of dreams) if (c.start < start && c.end >= start) { start = c.start; grew = true; }
  }
  return { worlds, mix: Math.max(0, Math.min(1, sum)), start, region: regionOf(weighed, sum), clips,
    sees: [...new Set(playing.flatMap((c) => c.sees ?? []))] };
}

/** The playing clips' regions blended by weight (no region: the whole stage), so a cross-fade slides the dream from one
    place to the other instead of jumping when the heavier clip changes; null when none has a region. */
function regionOf(weighed: readonly { c: Clip; w: number }[], sum: number): Rect | null {
  if (!weighed.some((x) => x.c.region)) return null;
  const out: Rect = [0, 0, 0, 0];
  for (const { c, w } of weighed) {
    const r = c.region, k = sum > 0 ? w / sum : 1 / weighed.length;
    const box: Rect = r ? [r.x - Math.abs(r.w) / 2, r.y - Math.abs(r.h) / 2, Math.abs(r.w), Math.abs(r.h)] : [0, 0, 1, 1];
    for (let i = 0; i < 4; i++) out[i] += k * box[i];
  }
  return out;
}
