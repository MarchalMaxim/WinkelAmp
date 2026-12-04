// The pulse list: the widgets that draw what the dream is made from, each with why and its starting knobs. Pure: lab/pulse.json is read by pulse-list.ts.
import type { KnobSetting } from '../studio/show/show';
import { DREAM } from '../studio/show/show';

export interface PulseEntry { why: string; tested: boolean; knobs: Record<string, KnobSetting> }
export type PulseList = ReadonlyMap<string, PulseEntry>;

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/** The list in file order. Throws on an entry that is not an object, lacks why or tested, or has knobs that are not an object. */
export function parsePulse(text: string): Map<string, PulseEntry> {
  const raw: unknown = JSON.parse(text);
  if (!isObj(raw)) throw new Error('pulse.json: not an object');
  const out = new Map<string, PulseEntry>();
  for (const [id, e] of Object.entries(raw)) {
    if (!isObj(e)) throw new Error(`pulse.json ${id}: not an object`);
    if (typeof e.why !== 'string') throw new Error(`pulse.json ${id}: why is missing`);
    if (typeof e.tested !== 'boolean') throw new Error(`pulse.json ${id}: tested is missing`);
    if (e.knobs !== undefined && !isObj(e.knobs)) throw new Error(`pulse.json ${id}: knobs is not an object`);
    out.set(id, { why: e.why, tested: e.tested, knobs: (e.knobs ?? {}) as Record<string, KnobSetting> });
  }
  return out;
}

/** What is wrong with the list against the real widgets' params (undefined: no such widget). */
export function validatePulse(p: PulseList, params: (id: string) => readonly { key: string; min: number; max: number }[] | undefined): string[] {
  const errs: string[] = [];
  for (const [id, e] of p) {
    if (id === DREAM) { errs.push('dream: the dream is not a pulse'); continue; }
    const ps = params(id);
    if (!ps) { errs.push(`${id}: no such widget`); continue; }
    for (const [k, v] of Object.entries(e.knobs)) {
      const q = ps.find((x) => x.key === k);
      if (!q) { errs.push(`${id}.knobs.${k}: no such knob`); continue; }
      if (typeof v === 'number' && (v < q.min || v > q.max)) errs.push(`${id}.knobs.${k}: ${v} is outside ${q.min}..${q.max}`);
    }
  }
  return errs;
}

/** The widgets the dream app offers: the pulse widgets first, in the pulse list's order, then the rest in the full order. Never the dream. */
export function offeredOrder(pulseIds: readonly string[], fullOrder: readonly string[]): string[] {
  const all = new Set(fullOrder);
  const first = [...new Set(pulseIds)].filter((id) => id !== DREAM && all.has(id));
  const taken = new Set(first);
  return [...first, ...fullOrder.filter((id) => id !== DREAM && !taken.has(id))].filter((id, i, a) => a.indexOf(id) === i);
}
