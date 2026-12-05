import { describe, expect, it } from 'vitest';
import { answered, blendMs, isTypingTarget, screenMode, screenStatus, type SentAsk } from '../src/dream-studio/screen-logic';

const on = { peek: false, connected: true, framed: true, dreaming: true };
const st = { peek: false, hasMood: true, connected: true, dreaming: true, world: 'a b c d e f', fps: 12, ms: 80 };

describe('screenMode', () => {
  it('peek is the pulse', () => expect(screenMode({ ...on, peek: true })).toBe('pulse'));
  it('dreams only when on, connected and framed', () => {
    expect(screenMode(on)).toBe('dream');
    expect(screenMode({ ...on, connected: false })).toBe('black');
    expect(screenMode({ ...on, framed: false })).toBe('black');
    expect(screenMode({ ...on, dreaming: false })).toBe('black');
  });
});

describe('screenStatus', () => {
  it('names each state and ends with the peek hint unless peeking', () => {
    expect(screenStatus({ ...st, peek: true })).toBe('pulse (P goes back to the dream)');
    expect(screenStatus({ ...st, hasMood: false })).toBe('no mood yet: Add mood (M) · P peeks at the pulse');
    expect(screenStatus({ ...st, connected: false })).toBe('no sidecar: npm run dream · P peeks at the pulse');
    expect(screenStatus({ ...st, dreaming: false })).toBe('no mood here · P peeks at the pulse');
    expect(screenStatus(st)).toBe('dream · a b c d · 12 fps · 80 ms · P peeks at the pulse');
  });
  it('rests without a world', () => {
    expect(screenStatus({ ...st, world: null })).toContain('dream · resting ·');
    expect(screenStatus({ ...st, world: '  ' })).toContain('dream · resting ·');
  });
});

describe('blendMs', () => {
  it('clamps to 30..80', () => {
    expect(blendMs(5)).toBe(30);
    expect(blendMs(50)).toBe(50);
    expect(blendMs(500)).toBe(80);
  });
});

describe('isTypingTarget', () => {
  it('is true for text fields, textarea, select and contentEditable', () => {
    expect(isTypingTarget({ tagName: 'INPUT', type: 'text' })).toBe(true);
    expect(isTypingTarget({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isTypingTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
  });
  it('is false for knobs, buttons, other elements and null', () => {
    for (const type of ['range', 'checkbox', 'radio', 'button']) expect(isTypingTarget({ tagName: 'INPUT', type })).toBe(false);
    expect(isTypingTarget({ tagName: 'DIV' })).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe('answered', () => {
  const full: SentAsk = { kind: 'full', at: 0 }, a: SentAsk = { kind: 'patch', at: 100 }, b: SentAsk = { kind: 'patch', at: 3200 };
  it('one ask out: its answer, laid in by its own kind, and nothing in flight', () => {
    expect(answered([a], a)).toEqual({ ask: a, out: [], inFlight: false, layIn: true });
    expect(answered([full], a)).toEqual({ ask: full, out: [], inFlight: false, layIn: true });
  });
  it('after the give-up: the old ask answers first and the newer one stays in flight', () => {
    const one = answered([a, b], b);
    expect(one).toEqual({ ask: a, out: [b], inFlight: true, layIn: false });   // its mask is b's now: dropped
    expect(answered(one.out, b)).toEqual({ ask: b, out: [], inFlight: false, layIn: true });
  });
  it('an old whole picture is still laid in (a new world is not lost)', () => {
    expect(answered([full, b], b)).toEqual({ ask: full, out: [b], inFlight: true, layIn: true });
  });
  it('an answer with no ask out is a whole one', () => {
    expect(answered([], null)).toEqual({ ask: null, out: [], inFlight: false, layIn: true });
  });
});
