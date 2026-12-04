import { describe, expect, it } from 'vitest';
import { pulsesUnder, tiedWidgets } from '../src/dream-studio/dreams-from';
import type { Clip } from '../src/studio/show/show';

const clip = (id: string, widget: string, start: number, end: number, track: number): Clip => ({ id, widget, start, end, track });

describe('Dreams from', () => {
  const clips = [clip('a', 'dream', 0, 10, 0), clip('b', 'harp', 2, 6, 3), clip('c', 'fireworks-snap', 0, 4, 2), clip('d', 'harp', 10, 12, 2)];
  it('lists the pulse clips that play during the mood, by start then track, never a dream', () => {
    expect(pulsesUnder(clips, clips[0]).map((c) => c.id)).toEqual(['c', 'b']);
  });
  it('a clip that only touches the mood does not play under it', () => {
    expect(pulsesUnder(clips, { start: 4, end: 10 }).map((c) => c.id)).toEqual(['b']);
  });
  it('tied widgets keep the tie order and skip clips that are gone', () => {
    expect(tiedWidgets(clips, ['b', 'zz', 'c'])).toEqual(['harp', 'fireworks-snap']);
    expect(tiedWidgets(clips, undefined)).toEqual([]);
  });
});
