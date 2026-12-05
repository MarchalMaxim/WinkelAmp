import { describe, expect, it } from 'vitest';
import {
  FLOW_TAU, HIT_JUMP, MASK_BLUR, MASK_GAIN, MIN_GAP_MS, PATCH_FADE_MS, PATCH_FADE_SHARE, REST_MAX_DT, answerFade, askKind, continuous, decay,
  fadeMs, flowRest, maskKernel, meanLuma, patchFadeMs, patchWeight, shouldRepaint, worldsKey, type Ask, type RepaintAsk,
} from '../src/dream-studio/move-logic';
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

const ask: Ask = { now: 10_000, lastFullAt: 9_000, hold: 3, hasPicture: true, worldsKey: 'a', lastWorldsKey: 'a', sight: false, lastSight: false, reset: false, hitJump: 0, inFlight: false, spot: 0.8, flow: 0.2 };

describe('askKind', () => {
  it('patching is on with a hold and spot or flow', () => {
    expect(continuous({ hold: 3, spot: 0.8, flow: 0 })).toBe(true);
    expect(continuous({ hold: 3, spot: 0, flow: 0.1 })).toBe(true);
    expect(continuous({ hold: 3, spot: 0, flow: 0 })).toBe(false);
    expect(continuous({ hold: 0, spot: 1, flow: 1 })).toBe(false);
  });
  it('patching: a patch whenever nothing is in flight', () => {
    expect(askKind(ask)).toBe('patch');
    expect(askKind({ ...ask, spot: 0 })).toBe('patch');
    expect(askKind({ ...ask, flow: 0 })).toBe('patch');
    expect(askKind({ ...ask, inFlight: true, reset: true })).toBeNull();
  });
  it('patching: a whole picture with no picture, on reset, on new worlds and on a sight flip', () => {
    for (const o of [{ hasPicture: false }, { reset: true }, { worldsKey: 'b' }, { sight: true }]) expect(askKind({ ...ask, ...o })).toBe('full');
  });
  it('patching: the hold counts from the last full picture, not the last patch', () => {
    expect(askKind({ ...ask, lastFullAt: 7_001 })).toBe('patch');
    expect(askKind({ ...ask, lastFullAt: 7_000 })).toBe('full');
  });
  it('patching: a big hit is patched in where it landed, not a whole picture', () => {
    expect(askKind({ ...ask, hitJump: 1, lastFullAt: ask.now - MIN_GAP_MS - 1000 })).toBe('patch');
  });
  it('not patching: shouldRepaint, every ask a full one', () => {
    const off = { ...ask, spot: 0, flow: 0 };
    expect(askKind(off)).toBeNull();
    expect(askKind({ ...off, lastFullAt: 7_000 })).toBe('full');
    expect(askKind({ ...off, hitJump: HIT_JUMP + 0.01, lastFullAt: off.now - MIN_GAP_MS })).toBe('full');
    expect(askKind({ ...off, hitJump: HIT_JUMP + 0.01, lastFullAt: off.now - MIN_GAP_MS + 1 })).toBeNull();
    expect(askKind({ ...ask, hold: 0 })).toBe('full');
    expect(askKind({ ...ask, hold: 0, inFlight: true })).toBeNull();
  });
});

describe('flowRest', () => {
  it('is 0 without flow, and follows with time constant FLOW_TAU / flow^2', () => {
    expect(flowRest(1 / 30, 0)).toBe(0);
    expect(flowRest(1 / 30, -1)).toBe(0);
    expect(flowRest(FLOW_TAU, 1)).toBeCloseTo(1 - Math.exp(-1), 12);
    expect(flowRest(0.6, 0.5)).toBeCloseTo(flowRest(REST_MAX_DT, 0.5), 12);
    expect(flowRest(0.25, 0.5)).toBeCloseTo(1 - Math.exp(-0.25 / 0.6), 12);
  });
  it('flows as far in a second at 15 answers a second as at 30', () => {
    expect((1 - flowRest(1 / 15, 0.2)) ** 15).toBeCloseTo((1 - flowRest(1 / 30, 0.2)) ** 30, 12);
    expect((1 - flowRest(1 / 15, 0.2)) ** 15).toBeCloseTo(Math.exp(-1 / (FLOW_TAU / 0.04)), 12);
  });
});

describe('patchWeight', () => {
  it('is the rest away from hits and rises toward 1 where the mask is lit, by spot', () => {
    expect(patchWeight(0, 1, 0.25)).toBe(0.25);
    expect(patchWeight(0, 0.8, 0)).toBe(0);
    expect(patchWeight(1 / MASK_GAIN, 1, 0)).toBeCloseTo(1 - Math.exp(-1), 12);
    expect(patchWeight(1, 0.8, 0)).toBeCloseTo(1 - Math.exp(-0.8 * MASK_GAIN), 12);
    expect(patchWeight(1, 1, 0)).toBeGreaterThan(0.98);
    expect(patchWeight(0.5 / MASK_GAIN, 0.8, 0.5)).toBeCloseTo(1 - 0.5 * Math.exp(-0.4), 12);
    expect(patchWeight(0.3, 0.5, 0)).toBeLessThan(patchWeight(0.3, 1, 0));
    expect(patchWeight(0.1, 0.8, 0)).toBeLessThan(patchWeight(0.2, 0.8, 0));
  });
  it('lets as much in over many asks as over one: the hits and the time add up whatever the rate', () => {
    // 4 asks, each with a quarter of the fresh hits and of the time, leave what one ask with all of them leaves
    for (const [m, spot, dt, flow] of [[0.25, 0.8, 1 / 15, 0.2], [1, 1, 0.2, 1], [0.05, 0.3, 0.1, 0], [0.6, 0, 1 / 30, 0.5]]) {
      const one = 1 - patchWeight(m, spot, flowRest(dt, flow)), four = (1 - patchWeight(m / 4, spot, flowRest(dt / 4, flow))) ** 4;
      expect(four).toBeCloseTo(one, 12);
    }
  });
  it('stays in 0..1 whatever it is given', () => {
    expect(patchWeight(1, -1, 2)).toBe(1);
    expect(patchWeight(-1, 1, -1)).toBe(0);
    expect(patchWeight(1e9, 1e9, 0)).toBe(1);
  });
});

describe('the patch fade', () => {
  it('is PATCH_FADE_SHARE of the time since the last answer, at most PATCH_FADE_MS, never 0', () => {
    expect(patchFadeMs(1000 / 30)).toBeCloseTo(PATCH_FADE_SHARE * 1000 / 30, 12);
    expect(patchFadeMs(1000 / 30)).toBeLessThan(1000 / 30);
    expect(patchFadeMs(10_000)).toBe(PATCH_FADE_MS);
    expect(patchFadeMs(0)).toBe(1);
  });
  it('answerFade: a full answer fades whole over fadeMs(hold)', () => {
    expect(answerFade({ kind: 'full', hold: 6, shown: 0.3, whole: false, ms: 50, sinceMs: 66 })).toEqual({ whole: true, ms: fadeMs(6) });
  });
  it('answerFade: a patch during a whole fade carries it on over its remaining time', () => {
    expect(answerFade({ kind: 'patch', hold: 6, shown: 0.25, whole: true, ms: 1200, sinceMs: 66 })).toEqual({ whole: true, ms: 900 });
    expect(answerFade({ kind: 'patch', hold: 6, shown: 1 - 1e-12, whole: true, ms: 1200, sinceMs: 66 })).toEqual({ whole: true, ms: 1 });
  });
  it('answerFade: otherwise a patch fades by its weight over about one answer interval', () => {
    expect(answerFade({ kind: 'patch', hold: 6, shown: 1, whole: true, ms: 1200, sinceMs: 66 })).toEqual({ whole: false, ms: patchFadeMs(66) });
    expect(answerFade({ kind: 'patch', hold: 6, shown: 0.5, whole: false, ms: 40, sinceMs: 66 })).toEqual({ whole: false, ms: patchFadeMs(66) });
  });
});

describe('maskKernel', () => {
  it('has MASK_BLUR taps either side, sums to 1, peaks in the middle and is symmetric', () => {
    const k = maskKernel();
    expect(k).toHaveLength(2 * MASK_BLUR + 1);
    expect(k.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    expect(Math.max(...k)).toBe(k[MASK_BLUR]);
    expect(k).toEqual([...k].reverse());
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
  it('says when hits and the flow patch it', () => {
    expect(holdStatus({ world: 'a', hold: 6, agoSeconds: 2, webgl: true, patching: true })).toBe('dream · a · holds 6s · patching · repainted 2 s ago · P peeks at the pulse');
  });
});
