// Hold-and-move: when the dream repaints and how the held picture is faded and decayed. Pure: no DOM.
// scripts/dream/dream.py ports every function and constant here under the same name (snake_case): tune both sides.

/** A mean-luma rise (0..1) between two frames that counts as a big hit. */
export const HIT_JUMP = 0.06;
/** The least gap between two repaints, ms, even for a big hit. */
export const MIN_GAP_MS = 500;
export const MIN_FADE_MS = 150, MAX_FADE_MS = 1200;
/** The hit mask's blur, in trace texels either side (320x180): a Gaussian of sigma MASK_BLUR / 2 cut at MASK_BLUR, so a
    firework's thin spokes become soft bands 13 texels wide (a burst one soft blob) and a patch has no hard edge. */
export const MASK_BLUR = 6;
/** How fast hits let the new picture in: a hit takes 1 - exp(-spot * MASK_GAIN * mask) of it (patchWeight). A one-texel
    spoke blurred across keeps about 0.13 of its brightness, so at spot 1 a lone spoke comes in about 0.4 of the way and a
    burst's dense heart (mask 1) 0.98. */
export const MASK_GAIN = 4;
/** The longest a patch fades in, ms. A patch fades over PATCH_FADE_SHARE of the time since the answer before it: about one
    answer interval, so it has landed when the next answer freezes it (live ~67 ms apart: 50 ms; a 30 fps render: 25 ms,
    done by the next frame) and a slow sidecar's patches still fade. */
export const PATCH_FADE_MS = 150, PATCH_FADE_SHARE = 0.75;
/** flow 1: the rest of the picture follows the dream with this time constant, seconds (flow f: FLOW_TAU / f^2, so 0.5 is
    0.6 s and 0.2 is 3.75 s). At 15 answers a second flow 1 takes a third of the way per answer: nearly a new picture each time. */
export const FLOW_TAU = 0.15;
/** The longest gap between answers the rest flows by, seconds, so a stall does not wipe the picture at once. */
export const REST_MAX_DT = 0.5;

export interface RepaintAsk {
  now: number; lastSentAt: number; hold: number; hasPicture: boolean;
  worldsKey: string; lastWorldsKey: string; sight: boolean; lastSight: boolean;
  reset: boolean; hitJump: number; inFlight: boolean;
}

/** Whether to ask the dream for a new picture now. */
export function shouldRepaint(o: RepaintAsk): boolean {
  if (o.inFlight) return false;
  if (!o.hasPicture || o.reset || o.worldsKey !== o.lastWorldsKey || o.sight !== o.lastSight) return true;
  const since = o.now - o.lastSentAt;
  if (since >= o.hold * 1000) return true;
  return o.hitJump > HIT_JUMP && since >= MIN_GAP_MS;
}

/** full: a whole new picture; patch: one let in only where hits landed (spot) and, slowly, everywhere else (flow). */
export type AskKind = 'full' | 'patch';
export interface Ask extends Omit<RepaintAsk, 'lastSentAt'> {
  /** when the last full picture was asked for: the hold counts from it */
  lastFullAt: number;
  spot: number; flow: number;
}

/** A picture holds and keeps being patched: spot or flow is on. */
export const continuous = (o: { hold: number; spot: number; flow: number }): boolean => o.hold > 0 && (o.spot > 0 || o.flow > 0);

/** What to ask the dream for now, or null for nothing. Patching (continuous) asks whenever nothing is in flight, and a full
    picture only with no picture yet, a reset, new worlds, a sight flip or the hold run out since the last full one; a big
    hit is patched in where it landed. Otherwise shouldRepaint, every ask a full one. */
export function askKind(o: Ask): AskKind | null {
  if (!continuous(o)) return shouldRepaint({ ...o, lastSentAt: o.lastFullAt }) ? 'full' : null;
  if (o.inFlight) return null;
  if (!o.hasPicture || o.reset || o.worldsKey !== o.lastWorldsKey || o.sight !== o.lastSight) return 'full';
  return o.now - o.lastFullAt >= o.hold * 1000 ? 'full' : 'patch';
}

/** The worlds playing now, as a key: a mood handing over to the next (one run, so no reset) still repaints. Weights and
    order do not count, so a cross-fade only repaints when a world comes in or goes out. */
export const worldsKey = (worlds: readonly (readonly [string, number])[]): string => worlds.map(([w]) => w).sort().join('\n');

/** The cross-fade from the previous picture to a new one: half the hold, within limits. */
export const fadeMs = (hold: number): number => Math.min(MAX_FADE_MS, Math.max(MIN_FADE_MS, hold * 1000 / 2));

/** How far a patch takes the rest of the picture (away from hits) toward the new one, 0..1: an exponential follow with time
    constant FLOW_TAU / flow^2 over the seconds since the last answer, so 15 answers a second and a 30 fps render flow alike. */
export const flowRest = (dt: number, flow: number): number =>
  (flow > 0 ? 1 - Math.exp(-Math.min(REST_MAX_DT, Math.max(0, dt)) / (FLOW_TAU / (flow * flow))) : 0);

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

/** A patch's weight at a pixel: the rest's share, rising toward 1 where the hit mask (blurred) is lit, by spot. move.ts
    WEIGHT_FRAG computes the same: mix(rest, 1, 1 - exp(-spot * MASK_GAIN * mask)), spot and mask at least 0, rest 0..1.
    What is left of the old picture, 1 - weight, is exp(-spot * MASK_GAIN * mask) times 1 - rest, so like the rest (flowRest)
    the hits' share adds up the same however often the dream is asked: two asks with half the fresh hits each let in as much
    as one with all of them (the fresh hits add up, the blur is linear), and a 60 fps render that asks every frame looks
    like the live screen asking 15 times a second. */
export const patchWeight = (mask: number, spot: number, rest: number): number => {
  const s = 1 - Math.exp(-Math.max(0, spot) * MASK_GAIN * Math.max(0, mask)), r = clamp01(rest);
  return clamp01(r * (1 - s) + s);
};

/** A patch's fade, ms: PATCH_FADE_SHARE of the time since the last answer, at most PATCH_FADE_MS (never 0). */
export const patchFadeMs = (sinceMs: number): number => Math.max(1, Math.min(PATCH_FADE_MS, PATCH_FADE_SHARE * sinceMs));

/** How an answer is laid in: whole (weight 1 everywhere) or by its patch weight, and over how many ms. kind: what was asked;
    shown: how far the running fade is (0..1); whole, ms: the running fade's. A patch that comes while a whole picture is
    still fading in carries that fade on, whole, over its remaining time: the screen keeps fading at the same pace toward
    the newest answer, so a full picture lands however often patches come. */
export function answerFade(o: { kind: AskKind; hold: number; shown: number; whole: boolean; ms: number; sinceMs: number }): { whole: boolean; ms: number } {
  if (o.kind === 'full') return { whole: true, ms: fadeMs(o.hold) };
  if (o.whole && o.shown < 1) return { whole: true, ms: Math.max(1, o.ms * (1 - o.shown)) };
  return { whole: false, ms: patchFadeMs(o.sinceMs) };
}

/** The hit mask's blur weights, taps -MASK_BLUR..MASK_BLUR, summing to 1 (applied across, then down). */
export function maskKernel(): number[] {
  const s = Math.max(1e-6, MASK_BLUR / 2), w: number[] = [];
  for (let k = -MASK_BLUR; k <= MASK_BLUR; k++) w.push(Math.exp(-(k * k) / (2 * s * s)));
  const sum = w.reduce((a, b) => a + b, 0);
  return w.map((x) => x / sum);
}

/** The per-frame multiplier of a mark that lasts `traceSeconds`. */
export const decay = (dt: number, traceSeconds: number): number => Math.exp(-dt / Math.max(1e-3, traceSeconds));

/** Mean of 0.299 r + 0.587 g + 0.114 b over the pixels, 0..1. */
export function meanLuma(data: Uint8ClampedArray): number {
  const n = Math.floor(data.length / 4);
  if (!n) return 0;
  let sum = 0;
  for (let i = 0; i < n * 4; i += 4) sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  return sum / (n * 255);
}
