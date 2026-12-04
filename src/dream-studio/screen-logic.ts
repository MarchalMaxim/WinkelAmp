// What the dream screen shows and says. Pure: no DOM.
export type ScreenMode = 'dream' | 'black' | 'pulse';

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

/** The status line while a picture holds: the first words of the world, the hold, and how long ago it was repainted. */
export function holdStatus(o: { world: string | null; hold: number; agoSeconds: number; webgl: boolean }): string {
  const w = o.world?.trim().split(/\s+/).filter(Boolean).slice(0, 4).join(' ') || 'resting';
  const tail = o.webgl ? '' : ' · no WebGL: no movement';
  return `dream · ${w} · holds ${+o.hold.toFixed(1)}s · repainted ${Math.round(o.agoSeconds)} s ago${tail}${PEEKS}`;
}
