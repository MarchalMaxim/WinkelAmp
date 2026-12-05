import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadCatalogue } from '../scripts/node/catalogue';
import type { DreamFrame } from '../src/studio/show/dream';
import { validateShow } from '../src/studio/show/show';

const root = resolve(__dirname, '..');

describe('the land knob', () => {
  it("lab/tools/dream.js has a 'land' param at 0.5 (dream.py's rate_new)", () => {
    const src = readFileSync(resolve(root, 'lab/tools/dream.js'), 'utf8');
    expect(src).toMatch(/key: 'land'[^}]*?min: 0, max: 1, value: 0\.5/);
  });

  it('the catalogue gives the dream widget land 0..1 at 0.5', async () => {
    const cat = await loadCatalogue();
    const land = cat.widgets.get('dream')!.params.find((p) => p.key === 'land')!;
    expect(land).toBeDefined();
    expect([land.min, land.max, land.value]).toEqual([0, 1, 0.5]);
  });

  it('a DreamFrame carries rate_new', () => {
    const f: DreamFrame = { t: 0, worlds: [], mix: 1, strength: 0.5, keep: 0.3, rate: 0.4, drift: 0.1, rate_new: 0.5, through: 0, reset: false, region: null, sight: false, hold: 0, push: 0, ripple: 0, reveal: 0, trace: 1, spot: 0, flow: 0 };
    expect(f.rate_new).toBe(0.5);
  });

  it('the dream widget has the hold-and-move knobs, inert by default', async () => {
    const cat = await loadCatalogue();
    const p = cat.widgets.get('dream')!.params;
    const at = (k: string) => { const q = p.find((x) => x.key === k)!; return [q.min, q.max, q.value]; };
    expect(at('hold')).toEqual([0, 8, 0]);
    for (const k of ['push', 'ripple', 'reveal']) expect(at(k)).toEqual([0, 1, 0]);
    expect(at('trace')).toEqual([0.1, 4, 1]);
    for (const k of ['spot', 'flow']) expect(at(k)).toEqual([0, 1, 0]);
    const keys = p.map((x) => x.key);
    expect(keys.indexOf('land')).toBeLessThan(keys.indexOf('hold'));
    expect(keys.indexOf('trace')).toBeLessThan(keys.indexOf('presence'));
    expect([keys.indexOf('trace') + 1, keys.indexOf('trace') + 2]).toEqual([keys.indexOf('spot'), keys.indexOf('flow')]);
  });

  it('the dreamt sigh shows still validate with no errors', async () => {
    const { widgets } = await loadCatalogue();
    const files = readdirSync(resolve(root, 'shows')).filter((f) => /sigh.*\.json$/.test(f));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const r = validateShow(JSON.parse(readFileSync(resolve(root, 'shows', f), 'utf8')), { widgets });
      expect(r.errors, f).toEqual([]);
    }
  });
});
