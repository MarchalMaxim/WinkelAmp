// Hold-and-move: when the dream repaints and how the held picture is faded and decayed. Pure: no DOM.

/** A mean-luma rise (0..1) between two frames that counts as a big hit. */
export const HIT_JUMP = 0.06;
/** The least gap between two repaints, ms, even for a big hit. */
export const MIN_GAP_MS = 500;
export const MIN_FADE_MS = 150, MAX_FADE_MS = 1200;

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

/** The worlds playing now, as a key: a mood handing over to the next (one run, so no reset) still repaints. Weights and
    order do not count, so a cross-fade only repaints when a world comes in or goes out. */
export const worldsKey = (worlds: readonly (readonly [string, number])[]): string => worlds.map(([w]) => w).sort().join('\n');

/** The cross-fade from the previous picture to a new one: half the hold, within limits. */
export const fadeMs = (hold: number): number => Math.min(MAX_FADE_MS, Math.max(MIN_FADE_MS, hold * 1000 / 2));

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
