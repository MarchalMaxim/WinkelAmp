// What the dream screen shows and says. Pure: no DOM.
import type { AskKind } from './move-logic';

export type ScreenMode = 'dream' | 'black' | 'pulse';

/** An ask sent to the sidecar and not answered yet: what it asked for and when (ms). */
export interface SentAsk { kind: AskKind; at: number }

/** An answer came. The sidecar answers every ask once, in order (server.py), so it is the oldest ask's. The screen stays in
    flight while newer asks are out (after giving up on one at 3 s it asked again), so it is soon back to one ask at a time.
    A patch is let in through the mover's sent mask, which holds its own ask's hits only if it is `masked` (the last ask
    sent while a picture held); otherwise a newer ask's hits are there, and this patch, old by then, is dropped. */
export function answered(out: readonly SentAsk[], masked: SentAsk | null): { ask: SentAsk | null; out: SentAsk[]; inFlight: boolean; layIn: boolean } {
  const [ask = null, ...rest] = out;
  return { ask, out: rest, inFlight: rest.length > 0, layIn: ask?.kind !== 'patch' || ask === masked };
}

/** peek: the pulse itself; else the dream when it is on, the sidecar is there and a frame came back; else black. */
export function screenMode(o: { peek: boolean; connected: boolean; framed: boolean; dreaming: boolean }): ScreenMode {
  if (o.peek) return 'pulse';
  return o.dreaming && o.connected && o.framed ? 'dream' : 'black';
}

const PEEKS = ' · P peeks at the pulse';
export function screenStatus(o: { peek: boolean; hasMood: boolean; connected: boolean; dreaming: boolean; world: string | null; fps: number; ms: number }): string {
  if (o.peek) return 'pulse (P goes back to the dream)';
  if (!o.hasMood) return `no mood yet: Add mood (M)${PEEKS}`;
  if (!o.connected) return `no sidecar: npm run dream${PEEKS}`;
  if (!o.dreaming) return `no mood here${PEEKS}`;
  const w = o.world?.trim().split(/\s+/).filter(Boolean).slice(0, 4).join(' ') || 'resting';
  return `dream · ${w} · ${o.fps} fps · ${o.ms} ms${PEEKS}`;
}

export const MIN_BLEND_MS = 30, MAX_BLEND_MS = 80;
/** The cross-fade between answers: about one answer interval, within limits. */
export const blendMs = (interval: number): number => Math.min(MAX_BLEND_MS, Math.max(MIN_BLEND_MS, interval));

/** Whether keys belong to the element: text fields, not a knob just dragged (it keeps the focus). */
export function isTypingTarget(el: { tagName?: string; type?: string; isContentEditable?: boolean } | null): boolean {
  if (!el) return false;
  if (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  return el.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button'].includes(el.type ?? '');
}

/** The status line while a picture holds: the first words of the world, the hold, whether hits and the flow patch it, and
    how long ago it was repainted whole. */
export function holdStatus(o: { world: string | null; hold: number; agoSeconds: number; webgl: boolean; patching?: boolean }): string {
  const w = o.world?.trim().split(/\s+/).filter(Boolean).slice(0, 4).join(' ') || 'resting';
  const tail = o.webgl ? '' : ' · no WebGL: no movement';
  const patching = o.patching ? ' · patching' : '';
  return `dream · ${w} · holds ${+o.hold.toFixed(1)}s${patching} · repainted ${Math.round(o.agoSeconds)} s ago${tail}${PEEKS}`;
}
