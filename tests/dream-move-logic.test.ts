import { describe, expect, it } from 'vitest';
import { HIT_JUMP, MIN_GAP_MS, decay, fadeMs, meanLuma, shouldRepaint, worldsKey, type RepaintAsk } from '../src/dream-studio/move-logic';
import { holdStatus } from '../src/dream-studio/screen-logic';

const base: RepaintAsk = { now: 10_000, lastSentAt: 9_000, hold: 3, hasPicture: true, worldsKey: 'a', lastWorldsKey: 'a', sight: false, lastSight: false, reset: false, hitJump: 0, inFlight: false };

describe('shouldRepaint', () => {
  it('holds while nothing asks', () => expect(shouldRepaint(base)).toBe(false));
  it('never while one is in flight', () => {
    expect(shouldRepaint({ ...base, inFlight: true, reset: true, hasPicture: false, hold: 0 })).toBe(false);
  });
  it('paints at once with no picture, on reset, on new worlds and on a sight flip', () => {
    expect(shouldRepaint({ ...base, hasPicture: false })).toBe(true);
    expect(shouldRepaint({ ...base, reset: true })).toBe(true);
    expect(shouldRepaint({ ...base, worldsKey: 'b' })).toBe(true);
    expect(shouldRepaint({ ...base, sight: true })).toBe(true);
  });
  it('repaints when the hold has run out, not before', () => {
    expect(shouldRepaint({ ...base, lastSentAt: 7_001 })).toBe(false);
    expect(shouldRepaint({ ...base, lastSentAt: 7_000 })).toBe(true);
  });
  it('a big hit repaints only after the minimum gap', () => {
    expect(shouldRepaint({ ...base, hitJump: HIT_JUMP + 0.01, lastSentAt: base.now - MIN_GAP_MS })).toBe(true);
    expect(shouldRepaint({ ...base, hitJump: HIT_JUMP + 0.01, lastSentAt: base.now - MIN_GAP_MS + 1 })).toBe(false);
    expect(shouldRepaint({ ...base, hitJump: HIT_JUMP, lastSentAt: base.now - 2000 })).toBe(false);
  });
});

describe('worldsKey', () => {
  it('is the worlds playing, whatever their weights or order', () => {
    expect(worldsKey([['ink', 0.9], ['amber', 0.1]])).toBe(worldsKey([['amber', 0.5], ['ink', 0.5]]));
  });
  it('changes when a world comes in or goes out (a mood handing over to the next)', () => {
    expect(worldsKey([['ink', 1]])).not.toBe(worldsKey([['ink', 0.95], ['amber', 0.05]]));
    expect(worldsKey([['ink', 0.5], ['amber', 0.5]])).not.toBe(worldsKey([['amber', 1]]));
    expect(worldsKey([])).toBe('');
  });
});

describe('fadeMs', () => {
  it('is half the hold, within 150..1200 ms', () => {
    expect(fadeMs(0.1)).toBe(150);
    expect(fadeMs(2)).toBe(1000);
    expect(fadeMs(8)).toBe(1200);
  });
});

describe('decay', () => {
  it('is exp(-dt/trace)', () => {
    expect(decay(0, 1)).toBe(1);
    expect(decay(1, 1)).toBeCloseTo(Math.exp(-1), 9);
    expect(decay(0.5, 2)).toBeCloseTo(Math.exp(-0.25), 9);
  });
  it('a shorter trace fades faster', () => expect(decay(0.1, 0.2)).toBeLessThan(decay(0.1, 2)));
});

describe('meanLuma', () => {
  it('is 0 for black or nothing, 1 for white, weighted by channel', () => {
    expect(meanLuma(new Uint8ClampedArray(0))).toBe(0);
    expect(meanLuma(new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255]))).toBe(0);
    expect(meanLuma(new Uint8ClampedArray([255, 255, 255, 255]))).toBeCloseTo(1, 9);
    expect(meanLuma(new Uint8ClampedArray([0, 255, 0, 255]))).toBeCloseTo(0.587, 9);
    expect(meanLuma(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]))).toBeCloseTo(0.5, 9);
  });
});

describe('holdStatus', () => {
  it('names the world, the hold and the age of the picture', () => {
    expect(holdStatus({ world: 'a b c d e', hold: 3, agoSeconds: 1.4, webgl: true })).toBe('dream · a b c d · holds 3s · repainted 1 s ago · P peeks at the pulse');
  });
  it('says so without WebGL', () => {
    expect(holdStatus({ world: null, hold: 2.5, agoSeconds: 0, webgl: false })).toContain('no WebGL: no movement');
  });
});
