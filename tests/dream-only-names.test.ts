// The file names of a dream studio render: pure, in scripts/lib/dream-only.mjs.
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dreamOnlyNames } from '../scripts/lib/dream-only.mjs';

const root = path.resolve('/repo');

describe('dreamOnlyNames', () => {
  it('puts the default stem in renders/dreams/<id>', () => {
    const n = dreamOnlyNames({ root, id: 'sigh' });
    expect(n.stem).toBe(path.join(root, 'renders', 'dreams', 'sigh'));
    expect(n.dream).toBe(path.join(root, 'renders', 'dreams', 'sigh.mp4'));
    expect(n.pulse).toBe(path.join(root, 'renders', 'dreams', 'sigh.pulse.mp4'));
    expect(n.plan).toBe(path.join(root, 'renders', 'dreams', 'sigh.dream.jsonl'));
    expect(n.sight).toBe(path.join(root, 'renders', 'dreams', 'sigh.sight.mp4'));
  });

  it('takes --out with an extension and without one', () => {
    const a = dreamOnlyNames({ root, id: 'sigh', out: path.join('x', 'part.mp4') });
    expect(a.stem).toBe(path.resolve('x', 'part'));
    expect(a.dream).toBe(path.resolve('x', 'part.mp4'));
    expect(a.pulse).toBe(path.resolve('x', 'part.pulse.mp4'));
    const b = dreamOnlyNames({ root, id: 'sigh', out: path.join('x', 'part') });
    expect(b.stem).toBe(path.resolve('x', 'part'));
    expect(b.dream).toBe(path.resolve('x', 'part.mp4'));
  });

  it('gives the pulse the master extension', () => {
    expect(dreamOnlyNames({ root, id: 'sigh', ext: '.mov' }).pulse.endsWith('sigh.pulse.mov')).toBe(true);
    expect(dreamOnlyNames({ root, id: 'sigh', out: 'x/part.mov' }).pulse.endsWith('part.pulse.mov')).toBe(true);
  });

  it('never lets the dream and the pulse share a file', () => {
    for (const out of [undefined, 'x/a.mp4', 'x/a', 'x/a.mov']) {
      const n = dreamOnlyNames({ root, id: 'sigh', out });
      expect(n.dream).not.toBe(n.pulse);
    }
  });

  it('derives the share copy and the sheet from the stem', () => {
    const n = dreamOnlyNames({ root, id: 'sigh' });
    expect(n.share).toBe(`${n.stem}-share.mp4`);
    expect(n.sheet).toBe(`${n.stem}-sheet.png`);
  });
});
