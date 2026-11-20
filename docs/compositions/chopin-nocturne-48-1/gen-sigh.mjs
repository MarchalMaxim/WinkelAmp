// Chopin, Nocturne Op. 48 No. 1, whole piece: "The sigh". Splits every note into a strand by explicit rules and
// writes shows/chopin-nocturne-48-1-sigh.json.   node docs/compositions/chopin-nocturne-48-1/gen-sigh.mjs [out.json]
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SONG = 'chopin-nocturne-48-1', ID = 'chopin-nocturne-48-1-sigh';
const N = JSON.parse(readFileSync(`${ROOT}/songs/${SONG}/pack.json`, 'utf8')).notes.map((n) => n.slice(0, 4));

// ---------- helpers ----------
const PC = { C: 0, Db: 1, D: 2, Eb: 3, E: 4, F: 5, 'F#': 6, G: 7, Ab: 8, A: 9, Bb: 10, B: 11 };
const midi = (s) => { const m = /^([A-G][b#]?)(\d)$/.exec(s); if (!m) throw new Error(`bad note ${s}`); return PC[m[1]] + 12 * (Number(m[2]) + 1); };
const taken = new Set();
/** Notes named "time:pitch" (as heard on the roll), each the nearest free note of that pitch within 0.09 s. */
function at(spec) {
  return spec.trim().split(/\s+/).map((p) => {
    const [t, nm] = p.split(':'), m = midi(nm);
    const hit = N.filter((n) => n[2] === m && Math.abs(n[0] - Number(t)) < 0.09 && !taken.has(n)).sort((a, b) => Math.abs(a[0] - t) - Math.abs(b[0] - t))[0];
    if (!hit) throw new Error(`no free note at ${p}`);
    taken.add(hit); return hit;
  });
}
const free = (a, b, f = () => true) => N.filter((n) => n[0] >= a && n[0] < b && !taken.has(n) && f(n));
const take = (ns) => { ns.forEach((n) => taken.add(n)); return ns; };
const inAny = (t, spans) => spans.some(([a, b]) => t >= a && t < b);
const byStart = (ns) => [...ns].sort((a, b) => a[0] - b[0] || a[2] - b[2]);

const clips = [], picks = {};
// Ivory presses a key back down for every note after the line's goal, and wipes black where it stood.
function endsOnItsGoal(name, ns) {
  const ms = ns.map((n) => n[2]), hi = Math.max(...ms), lo = Math.min(...ms), goal = ns[0][2] > (hi + lo) / 2 ? lo : hi;
  if (ns[ns.length - 1][2] !== goal) throw new Error(`${name}: a key row must end on its goal`);
}
// The drawing order, bottom to top.
const LAYERS = ['fields', 'squares-snap', 'hammer', 'harp', 'interlock', 'fireworks-snap', 'stella', 'pluck', 'handover', 'ivory', 'current', 'casket'];
/** One clip on its own pick set. lead/tail: seconds before the first and after the last attack. */
function clip(name, widget, notes, o = {}) {
  if (!notes.length) throw new Error(`empty set ${name}`);
  const ns = byStart(notes), lead = o.lead ?? 0.4, tail = o.tail ?? 2.5;
  if (widget === 'ivory') endsOnItsGoal(name, ns);
  const start = o.start ?? Math.max(0, ns[0][0] - lead), end = o.end ?? ns[ns.length - 1][0] + tail;
  picks[name] = { notes: ns.map((n) => [Number(n[0].toFixed(4)), Number(n[1].toFixed(4)), n[2], n[3], ...(n[4] != null ? [n[4]] : [])]) };
  const c = { id: name, start: Number(start.toFixed(3)), end: Number(end.toFixed(3)), widget, listen: `picks:${name}`, fade: o.fade ?? 0.4 };
  if (o.knobs) c.knobs = o.knobs;
  if (o.region) c.region = o.region;
  if (o.intensity) c.intensity = o.intensity;
  clips.push(c); return c;
}
/** A ground or reader that hears everything (or a named kind). */
function wide(name, widget, start, end, o = {}) {
  const c = { id: name, start, end, widget, listen: o.listen ?? 'all', fade: o.fade ?? 1 };
  if (o.knobs) c.knobs = o.knobs;
  if (o.intensity) c.intensity = o.intensity;
  if (o.region) c.region = o.region;
  clips.push(c); return c;
}
const fix = (v) => ({ base: v, drive: '' });

// ---------- knobs shared by a world ----------
const LANTERN = { threads: 1 };                                     // the lone white-gold thread
const SLAB = { goneBy: 2.4, ring: 1.6, size: 0.85 };                // a long tone shrinks slowly
const KEYS = { huddle: 1 };                                         // a climb stands in a tidy row
const TREAD = { size: 0.8, life: 1.3, blur: 1.6 };                  // a soft, slow step
const BREATH = { touch: 3, ring: 1.8, size: 1.3 };                  // the off-beat chord: a bell-like stack of lines

// ---------- Act I, Lento (3.6-118.9): a procession ----------
// The voice, by gesture: the sigh (G-Ab-G) is the lantern; long tones are slabs; climbs are keys; turns are plucked.
const I = { sigh: [], tones: [], keys: [], turns: [], fall: [] };
I.sigh.push(at('5.10:G5 7.59:Ab5 9.56:G5'));
I.keys.push(at('10.80:D5 11.66:Eb5 11.96:F5 12.21:Eb5 12.47:D5 12.68:Eb5 12.91:F5 13.17:G5'));
I.tones.push(at('13.52:C5 14.52:C5 15.31:C5 15.58:D5 16.70:C5 17.74:Ab4 18.05:G4 20.53:D4 20.86:Eb4 21.38:C4'));
I.turns.push(at('19.88:Bb4 19.98:Ab4 20.29:G4'));
I.sigh.push(at('24.72:G5 26.91:Ab5 28.73:G5'));
I.turns.push(at('30.78:Eb5 31.04:F5 31.20:Eb5 31.28:F5 31.34:Eb5'));
I.keys.push(at('31.61:D5 31.88:Eb5 32.11:F5 32.34:G5'));
I.keys.push(at('34.42:G4 34.73:C5 35.01:D5 35.39:Eb5'));
I.turns.push(at('40.27:G4 40.51:Bb4 40.64:A4'));
I.tones.push(at('29.90:F5 32.62:D5 38.08:F#4 40.90:G4'));
// the digression
I.keys.push(at('46.51:Db5 47.05:F5 47.64:Bb5'));
I.turns.push(at('49.89:Ab5 50.07:Eb5 50.32:Ab5 50.51:F#5 50.68:F5 50.98:F4 51.08:Ab4 51.26:Db5 51.39:F5'));
I.turns.push(at('55.59:Ab4 55.68:Bb4 55.75:Ab4'));
I.keys.push(at('56.22:G4 56.48:B4 56.70:C5 56.99:D5 57.21:Eb5 57.50:C6'));
I.turns.push(at('60.24:Db5 60.47:D5 60.68:G5 60.80:F5 60.99:Eb5'));
I.tones.push(at('44.78:Ab4 48.33:Ab5 52.18:F5 54.60:G4 57.82:Ab5 58.29:G5 61.22:Eb5'));
I.keys.push(at('64.87:B4 66.55:C5 67.07:D5 67.78:Eb5'));
I.keys.push(at('69.38:D5 70.93:Eb5 71.52:F5 72.13:G5'));
I.turns.push(at('76.21:Eb5 76.42:Eb5 76.59:F5 76.75:Eb5 76.90:D5 77.03:Eb5'));
I.tones.push(at('72.97:G5 73.73:F5 74.34:Ab5 74.97:C5 75.71:D5 77.29:G5 77.86:F5 78.47:D5 79.85:Ab4 82.39:G4'));
// the return and the climax
I.sigh.push(at('85.40:G5 87.99:Ab5 90.04:G5'));
I.turns.push(at('92.25:Eb5 92.51:F5 92.67:Eb5 92.74:F5 92.80:Eb5'));
I.keys.push(at('93.08:D5 93.35:Eb5 93.56:F5 93.79:G5 94.16:G5'));
I.tones.push(at('90.60:Ab5 91.36:F5 94.39:C5 97.34:F5 98.54:B4 98.86:Eb5 100.18:D5'));
I.turns.push(at('101.28:C5 101.56:D5 101.72:C5 101.78:D5 101.85:C5'));
I.keys.push(at('102.15:B4 102.42:C5 102.63:D5 102.84:Eb5 104.22:C6'));
I.fall.push(at('105.92:B5 106.23:Bb5 106.47:A5 106.76:Ab5 107.00:F5 107.28:Ab4 107.59:Db5 109.94:G5 111.79:Ab5'));
I.keys.push(at('108.36:C5 108.59:Eb5 108.65:Db5 108.87:C5 109.15:Eb5 109.45:E5 109.70:Ab5'));
I.keys.push(at('110.23:F5 110.57:C5 110.82:F5 111.06:G5 111.41:Bb5'));
I.keys.push(at('112.06:C5 112.30:D5 112.60:Eb5'));
I.turns.push(at('114.48:C5 114.71:C5'));
I.sigh.push(at('117.05:G4 117.25:Ab4 117.40:G4'));
I.tones.push(at('114.61:D5 117.61:C4'));

// The tread: a cluster with a note below C3 is a step (its notes below Ab3); every other free note is the breath.
function tread(a, b) {
  const ns = byStart(free(a, b)), bass = [], rest = [];
  for (let i = 0; i < ns.length;) {
    let j = i; while (j + 1 < ns.length && ns[j + 1][0] - ns[i][0] < 0.07) j++;
    const cl = ns.slice(i, j + 1), low = cl.some((n) => n[2] < 48);
    for (const n of cl) (low && n[2] < 56 ? bass : rest).push(n);
    i = j + 1;
  }
  return { bass: take(bass), rest: take(rest) };
}
const I_END = 118.5;
const tI = tread(3.5, I_END);
// the dominant chord before the last sigh is one heavy step
for (const n of [...tI.rest]) if (n[0] > 116.0 && n[0] < 116.3) { tI.rest.splice(tI.rest.indexOf(n), 1); tI.bass.push(n); }

clip('a-tread', 'squares-snap', tI.bass, { lead: 0.3, end: I_END + 1.2, knobs: TREAD, fade: 0.3 });
clip('a-breath', 'hammer', tI.rest, { lead: 0.3, end: I_END + 0.6, knobs: BREATH, fade: 0.3 });
I.sigh.forEach((ns, i) => clip(`a-sigh${i + 1}`, 'current', ns, { lead: 0.5, tail: i === 3 ? 0.5 : 1.6, knobs: LANTERN, fade: 0.5 }));
I.keys.forEach((ns, i) => clip(`a-keys${i + 1}`, 'ivory', ns, { lead: 0.3, tail: 2.2, knobs: KEYS, fade: 0.5 }));
I.turns.forEach((ns, i) => clip(`a-turn${i + 1}`, 'pluck', ns, { lead: 0.2, tail: 1.6, fade: 0.2 }));
clip('a-fall', 'hammer', I.fall.flat(), { lead: 0.2, tail: 2.2, knobs: { touch: 3, ring: 2.5, size: 2 }, fade: 0.2 });
// slabs: one clip per stretch of long tones, so a slab never waits for a far-off next note
const tones = byStart(I.tones.flat());
for (let i = 0, k = 1; i < tones.length; k++) {
  let j = i; while (j + 1 < tones.length && tones[j + 1][0] - tones[j][0] < 6) j++;
  clip(`a-tones${k}`, 'handover', tones.slice(i, j + 1), { lead: 0.2, tail: 2.6, knobs: SLAB, fade: 0.2 });
  i = j + 1;
}
// the night air: nothing under the first saying; then cold fields, thin under the return, full at the climax.
// The D flat episode (the one consoling page) has the same ground turned to wine.
const NIGHT = { home: fix(-0.9), chords: 0, back: 0.9 }, WINE = { home: fix(-0.55), chords: 0, back: 0.9 };
wide('a-air', 'fields', 23.0, 43.6, { fade: 0.15, knobs: NIGHT, intensity: [{ t: 23.0, v: 0 }, { t: 30, v: 0.7 }, { t: 42.9, v: 0.8 }, { t: 43.6, v: 0 }] });
wide('a-wine', 'fields', 43.6, 63.2, { fade: 0.15, knobs: WINE, intensity: [{ t: 43.6, v: 0 }, { t: 44.3, v: 0.8 }, { t: 57, v: 1 }, { t: 62.4, v: 0.8 }, { t: 63.2, v: 0 }] });
wide('a-air2', 'fields', 63.2, 117.75, { fade: 0.15, knobs: NIGHT,
  intensity: [{ t: 63.2, v: 0 }, { t: 64.0, v: 0.75 }, { t: 80, v: 0.6 }, { t: 84.5, v: 0.12 }, { t: 93, v: 0.2 }, { t: 104.2, v: 1 }, { t: 117.7, v: 1 }] });

// ---------- the link and the chorale (118.9-192.9): a prayer ----------
// Harp only: the lone falling voice of the link is two silver strings at a time; the first C major chord is the first gold.
const CH0 = 118.9, STORM = 192.9;
// From the first rolled chord the hymn has a top line: a second harp, each string drawn sharp, that the sweeps lead to.
const HYMN = [
  '142.58:E5 144.90:D5 145.96:E5 146.49:F5 147.13:E5 149.39:C5 150.96:E5',
  '153.31:G5 155.99:E5 157.15:D5 158.73:D5 161.22:C5',
  '163.85:A5 165.97:G5 167.01:A5 168.07:F#5 169.13:D5 170.11:B4 171.16:D5',
  '172.56:B5 174.89:A5 175.97:B5 177.35:Ab5 179.78:G5 181.05:G5',
  '183.53:G5 185.37:G5 186.97:G5 187.69:G5 189.77:C5 190.98:E5 192.20:G5',
].map(at);
clip('b-hymn', 'harp', HYMN.flat(), { lead: 0.3, tail: 2.5, knobs: { dream: 0.12, aura: 1.5, pull: 1.5 }, fade: 0.3 });
// The prayer grows: the link is two bare strings, the plain chords are light with no string in it, the rolled chords are
// strings, and at the hymn's high point (the loudest sweeps, up to B5) they are drawn sharpest and ring longest.
const PRAYER = [
  ['b-link', CH0, 123.5, { ring: 1.5 }],
  ['b-light', 123.5, 141.9, { dream: 0.9, ring: 1.5, aura: 1.3 }],
  ['b-harp', 141.9, 163.0, { ring: 1.5 }],
  ['b-high', 163.0, 178.9, { dream: 0.4, ring: 2, aura: 1.5 }],
  ['b-close', 178.9, STORM, { ring: 1.5 }],
];
for (const [name, a, b, knobs] of PRAYER) clip(name, 'harp', take(free(a, b)), { lead: 0.3, tail: 3, knobs, fade: 0.3 });

// ---------- the storm (192.9-238.1): the sigh comes back from below ----------
// Octave triplets (the first run mutters G-Ab-G in four octaves) are needles; they climb by semitones into each chord.
const RUNS = [[193.15, 194.82], [198.08, 199.35], [202.40, 203.75], [204.50, 205.50], [206.70, 209.75], [210.50, 211.70],
  [212.42, 213.50], [214.78, 217.00], [219.60, 221.60], [230.60, 233.80], [234.00, 234.30], [238.15, 239.90]];
const BELLS = [[225.45, 229.80], [235.25, 237.15]];                  // the octave melody falling from C7, then from E7
const FFF = 218.7;                                                    // from here a chord is a blow, not a hymn
const sOct = take(free(STORM, 240, (n) => (inAny(n[0], RUNS) && !(Math.abs(n[0] - 232.62) < 0.06 && n[2] >= 76) && !(Math.abs(n[0] - 233.43) < 0.06 && n[2] >= 74))
  || (n[0] >= 217.0 && n[0] < 218.6 && n[2] <= 63)));                 // the bass that climbs under the hammered chords
const sBells = take(free(STORM, 240, (n) => inAny(n[0], BELLS)));
const sPluck = take(free(FFF, 238, (n) => inAny(n[0], [[218.7, 218.95], [222.5, 222.72], [223.05, 223.22], [223.6, 223.9], [224.45, 224.8], [234.45, 234.55]])));
const sHymn = take(free(STORM, FFF));                                 // the chorale goes on between the runs, louder each time
const sBlows = take(free(FFF, 238.1));
clip('s-harp', 'harp', sHymn, { lead: 0.3, tail: 1.2, fade: 0.3 });
const WHISPER = [0.55, 0.7, 0.85];
clip('s-needles', 'interlock', sOct.map((n) => { const r = RUNS.findIndex(([a, b]) => n[0] >= a && n[0] < b); return r >= 0 && r < 3 ? [...n, WHISPER[r]] : n; }), { lead: 0.2, tail: 0.5, fade: 0.3 });
clip('s-blows', 'fireworks-snap', sBlows, { lead: 0.2, tail: 2.4, knobs: { hue: 0.07, range: 0.06 }, fade: 0.8 });
clip('s-bells', 'hammer', sBells, { lead: 0.2, tail: 1.5, knobs: { touch: 3, ring: 1.5, size: 2 }, fade: 0.3 });
clip('s-arps', 'pluck', sPluck, { lead: 0.2, tail: 1.2, fade: 0.2 });
wide('s-fire', 'fields', 203.5, 239.6, { fade: 0.2, knobs: { home: fix(1), chords: 0, back: 1.25 },
  intensity: [{ t: 203.5, v: 0 }, { t: 209.9, v: 0.35 }, { t: 218.9, v: 0.55 }, { t: 219.0, v: 1 }, { t: 225.2, v: 1 }, { t: 225.5, v: 0.4 }, { t: 229.8, v: 0.4 }, { t: 230.0, v: 1 },
    { t: 235.1, v: 1 }, { t: 235.3, v: 0.4 }, { t: 237.2, v: 0.4 }, { t: 237.35, v: 1 }, { t: 237.9, v: 1 }, { t: 239.6, v: 0 }] });

// ---------- Act III, doppio movimento (239.9-315.4): the procession again, shaking ----------
const III0 = 239.93, BREAK = 315.4;
// The tune of Act I, twice as fast, on top of triplet chords. Same gestures, same marks; but a tone no longer has
// time to be a slab, so outside the climbs the lantern carries the whole voice.
const V = { light: [], keys: [], fall: [], turns: [] };
V.light.push(at('241.49:G5 242.80:Ab5 243.92:G5'));
V.keys.push(at('244.64:D5 245.22:Eb5 245.45:F5 245.62:Eb5 245.78:D5 245.93:Eb5 246.11:F5 246.28:G5'));
V.light.push(at('246.62:C5 247.27:C5 247.78:C5 247.96:D5 248.55:C5 249.20:Ab4 249.51:G4 250.60:Bb4 250.80:G4 251.02:D4 251.37:Eb4'));
V.light.push(at('253.87:G5 255.04:Ab5 256.04:G5 256.74:F5'));
V.keys.push(at('257.36:Eb5 257.59:F5 257.80:Eb5 257.95:D5 258.13:Eb5 258.29:F5 258.47:G5'));
V.light.push(at('258.82:D5'));
V.keys.push(at('259.96:G4 260.15:C5 260.34:D5 260.70:Eb5'));
V.light.push(at('262.37:F#4 262.93:G4 264.31:G4 265.75:Ab4'));
V.keys.push(at('266.75:Db5 266.99:F5 267.50:Bb5'));
V.light.push(at('267.94:Ab5 268.27:Eb5 268.48:Eb5 268.68:Eb5 269.25:F#5 269.45:F5 269.68:F5 271.53:D5 271.83:G4'));
V.keys.push(at('272.68:Ab4 273.13:B4 273.30:C5 273.48:D5 273.67:Eb5 273.89:C6'));
V.light.push(at('274.18:Ab5 274.54:G5 274.88:B4 275.10:B4 275.32:B4 275.68:D5 275.84:G5 276.02:F5 276.49:Eb5 276.82:C5 277.19:C5 277.55:C5 278.33:Ab4 278.49:B4 278.84:Ab4'));
V.keys.push(at('279.47:C5 279.64:D5 279.99:Eb5 280.69:D5 281.62:Eb5 281.84:F5 282.38:G5 282.80:G5'));
V.light.push(at('283.45:F5 283.72:Ab5 284.20:C5 284.49:D5 285.09:Eb5 285.61:F5 285.74:Eb5 286.01:Eb5 286.18:G5 286.34:F5 286.65:D5 287.79:Ab4'));
// ff: the sigh once more, then keys through fire
V.light.push(at('290.36:G5 291.89:Ab5 293.25:G5 293.51:Ab5 294.04:F5'));
V.keys.push(at('294.67:Eb5 294.88:F5 295.07:Eb5 295.23:D5 295.39:Eb5 295.57:F5 295.79:G5 296.13:G5'));
V.keys.push(at('297.03:C5 297.59:C5 298.49:F5'));
V.light.push(at('298.98:Eb5 300.60:D5'));
V.keys.push(at('301.37:C5 301.63:D5 301.82:C5 301.99:B4 302.17:C5 302.36:D5 302.57:Eb5 303.82:C6'));
V.fall.push(at('305.30:B5 305.64:Bb5 305.87:A5 306.11:Ab5 306.35:F5 306.58:C5 309.96:Ab5'));
V.keys.push(at('307.13:E5 307.38:F5 307.58:E5 307.80:D5 307.98:E5 308.36:Ab5'));
V.keys.push(at('308.79:C5 309.01:E5 309.19:F5 309.38:G5 309.69:Bb5'));
V.keys.push(at('310.23:C5 310.51:D5 310.98:Eb5'));
V.turns.push(at('312.55:C5 312.70:D5 312.81:C5'));
V.light.push(at('314.59:G4 314.82:Ab4 315.01:G4'));

// ff chords are blows: a cluster of four or more whose loudest note is 88 or more
const FIRE = [289.3, 313.3];
function clusters(ns) { const out = []; for (let i = 0; i < ns.length;) { let j = i; while (j + 1 < ns.length && ns[j + 1][0] - ns[i][0] < 0.06) j++; out.push(ns.slice(i, j + 1)); i = j + 1; } return out; }
const cBlows = [];
{
  const all = byStart(N.filter((n) => n[0] >= FIRE[0] && n[0] < FIRE[1]));
  for (const cl of clusters(all)) if (cl.length >= 4 && Math.max(...cl.map((n) => n[3])) >= 88) cBlows.push(...cl.filter((n) => !taken.has(n)));
}
take(cBlows);
// the bass: the lowest note of its cluster, below Bb2, with nothing lower in the 0.8 s before or the 0.3 s after (and its octave)
function bassBeats(a, b) {
  const all = byStart(N.filter((n) => n[0] >= a && n[0] < b)), out = [];
  for (const cl of clusters(all)) {
    const lo = cl.reduce((m, n) => (n[2] < m[2] ? n : m));
    if (lo[2] >= 46) continue;
    if (all.some((n) => n[2] < lo[2] && n[0] > lo[0] - 0.8 && n[0] < lo[0] + 0.3 && !cl.includes(n))) continue;
    out.push(...cl.filter((n) => !taken.has(n) && (n === lo || n[2] === lo[2] + 12)));
  }
  return take(out);
}
const cBass = bassBeats(III0, BREAK);
const cShiver = take(free(III0, BREAK));
clip('c-shiver', 'hammer', cShiver, { lead: 0.1, tail: 0.6, knobs: { touch: 1, ring: 0.8, size: 1.6 }, fade: 0.2 });
clip('c-tread', 'squares-snap', cBass, { lead: 0.2, tail: 0.3, knobs: { size: 0.7, life: 0.5, blur: 1.2 }, fade: 0.2 });
clip('c-blows', 'fireworks-snap', cBlows, { lead: 0.3, tail: 2.2, knobs: { hue: 0.015, range: 0.06 }, fade: 0.8 });
// one lantern for the quiet reprise, one for the sigh in the fire, one for the last sigh before the floor goes
{
  const L = byStart(V.light.flat());
  clip('c-voice', 'current', L.filter((n) => n[0] < 289), { lead: 0.5, tail: 1.2, knobs: LANTERN, fade: 0.5 });
  clip('c-sigh-ff', 'current', L.filter((n) => n[0] > 289 && n[0] < 301), { lead: 0.4, tail: 0.6, knobs: { threads: 1, width: fix(2.5) }, fade: 0.3 });
  clip('c-sigh-last', 'current', L.filter((n) => n[0] > 301), { lead: 0.3, tail: 0.6, knobs: LANTERN, fade: 0.3 });
}
V.keys.forEach((ns, i) => clip(`c-keys${i + 1}`, 'ivory', ns, { lead: 0.25, tail: 1.4, knobs: KEYS, fade: 0.4 }));
clip('c-fall', 'hammer', V.fall.flat(), { lead: 0.2, tail: 1.6, knobs: { touch: 3, ring: 2, size: 2 }, fade: 0.2 });
V.turns.forEach((ns, i) => clip(`c-turn${i + 1}`, 'pluck', ns, { lead: 0.2, tail: 1.2, fade: 0.2 }));
wide('c-air', 'fields', 240.6, 322.5, { fade: 1.2, knobs: NIGHT,
  intensity: [{ t: 240.6, v: 1 }, { t: 315.5, v: 1 }, { t: 322.5, v: 0 }] });

// ---------- the collapse (315.4-328.4): where C minor should land, the bass is F sharp ----------
const D0 = BREAK, CODA = 328.4;
const dFlare = at('318.53:Db4 318.94:F4 319.24:Ab4 319.50:Db5 319.77:E5 320.07:F5 320.48:Ab5 321.26:B5');
const dSink = at('315.55:C4 324.70:Ab4 325.12:G4 325.44:F#4 325.83:F4 326.85:F4 327.66:Eb4 328.57:C4');
const dTolls = take(free(D0, 328.7, (n) => n[2] < 46));
const dKnocks = take(free(D0, CODA));
clip('d-flare', 'ivory', dFlare, { lead: 0.25, tail: 2.4, knobs: KEYS, fade: 0.5 });
clip('d-sink', 'handover', dSink, { lead: 0.15, tail: 2.6, knobs: SLAB, fade: 0.2 });
clip('d-tolls', 'squares-snap', dTolls, { lead: 0.15, tail: 2.5, knobs: { size: 1.25, life: 1.6, blur: 1.4 }, fade: 0.2 });
clip('d-knocks', 'hammer', dKnocks, { lead: 0.1, tail: 1.5, knobs: { touch: 1, ring: 1, size: 1.2 }, fade: 0.2 });
// the picture itself gives way on the four tolls
clip('d-melt', 'casket', dTolls.filter((n) => [315.55, 318.13, 321.26, 324.23].some((t) => Math.abs(n[0] - t) < 0.06) && n[2] < 34), { lead: 0.2, tail: 2.5, fade: 0.1 });

// ---------- the coda (328.4-362): the ghost of the tread, the last climb, the prayer in minor ----------
const END = 362.6;
const eClimb = at('337.03:G3 337.66:C4 338.11:D4 338.44:Eb4 338.75:F#4 339.08:Ab4 339.41:G4 339.83:B4 340.27:D5 340.65:C5 341.03:Eb5 341.54:F#5 342.11:G5 342.82:Bb5');
const eSigh = at('343.03:Ab5 344.10:G5 345.79:C6');
const eAmen = take(free(351, END));
const eT = tread(CODA, 351);
clip('e-tread', 'squares-snap', eT.bass, { lead: 0.2, tail: 2.2, knobs: TREAD, fade: 0.3 });
clip('e-breath', 'hammer', eT.rest, { lead: 0.2, tail: 2.2, knobs: BREATH, fade: 0.3 });
clip('e-climb', 'ivory', eClimb, { lead: 0.3, end: 348.2, knobs: { huddle: 1 }, fade: 1.2 });
clip('e-sigh', 'current', eSigh, { lead: 0.4, end: 352.2, knobs: LANTERN, fade: 1.6 });
clip('e-amen', 'harp', eAmen, { lead: 0.3, end: END + 1.5, knobs: { dream: 0.8, ring: 1.6 }, fade: 1.5 });

// ---------- write ----------
function finish() {
  // tracks: by layer, then first-fit among clips of one layer so one track holds no overlap
  const order = [...clips].sort((a, b) => LAYERS.indexOf(a.widget) - LAYERS.indexOf(b.widget) || a.start - b.start);
  let track = 0;
  for (const w of LAYERS) {
    const mine = order.filter((c) => c.widget === w), rows = [];
    for (const c of mine) {
      let r = rows.findIndex((end) => end <= c.start);
      if (r < 0) { r = rows.length; rows.push(0); }
      rows[r] = c.end; c.track = track + r;
    }
    track += rows.length;
  }
  for (const c of clips) if (c.track == null) throw new Error(`no layer for ${c.widget}`);
  clips.sort((a, b) => a.start - b.start || a.track - b.track);
  const used = N.filter((n) => taken.has(n)).length;
  console.log(`${clips.length} clips, ${Object.keys(picks).length} sets, ${used} of ${N.length} notes in a set, ${track} tracks`);
  const show = { version: 3, id: ID, song: SONG, title: 'Chopin: Nocturne Op. 48 No. 1 (the sigh)', composer: { by: 'claude', at: '2026-11-20T12:00:00.000Z' }, clips, picks };
  const out = process.argv[2] ?? `${ROOT}/shows/${ID}.json`;
  writeFileSync(out, JSON.stringify(show, null, 1));
  console.log('→', out);
}
finish();
