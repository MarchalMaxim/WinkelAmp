/** The widget contract: what `lab/tools/*.js` expect, and the types the runtime and the studio share. */
import type { FeatureKey } from './features';

/** A transcribed note, as the lab's `window.NOTES`: song seconds, MIDI pitch, velocity 0..127. */
/** amount: only on a picked note, set by hand: how strongly it counts, 0..2, its velocity already scaled by it. Absent: 1. */
export type Note = [start: number, end: number, midi: number, vel: number, amount?: number];
/** One attack: notes whose onsets fall within 40 ms of the first one (the lab's CHORDS entry). */
export interface Chord { t: number; notes: { m: number; v: number; d: number; amount?: number }[]; vel: number; lo: number; hi: number }
export interface SoundingNote { m: number; v: number; start: number; end: number }
/** What a knob follows: '' (fixed) or a feature with its sign (FEATURE_KEYS in features.ts). */
export type Drive = '' | `${'+' | '-'}${FeatureKey}`;
export interface Param {
  key: string; label?: string; min: number; max: number; step?: number; value: number; drive?: Drive;
  hint?: string; icon?: (g: CanvasRenderingContext2D, v: number, w: number, h: number) => void;
  /** How present (lab/layers/present.js): draws nothing itself, moving it writes the knobs that declare `less`. */
  leads?: boolean;
  /** Follows how present: the value at the slider's left end; at the right end it is `value`. */
  less?: number;
  /** false: a picked note may not set it (it restarts or wipes the widget, or replays the past with one value). */
  perNote?: boolean;
}
export interface ToolDef {
  id: string; name: string; blurb?: string; tag?: string; on?: boolean; params?: Param[];
  reset?(x: WidgetCtx): void; onChord?(ch: Chord, x: WidgetCtx): void; frame?(x: WidgetCtx): void;
}
/** hit: 1 on a loud attack, a soft one adds its share, and half of it is gone 0.08 s later (each note → jump).
    loud: the recording's loudness; pace: how busy the attacks are around now; rel: how much louder than the seconds
    around it the recording is (src/widgets/curves.ts). All three are read from curves at the step's song time, not
    built up step by step. */
export type Features = Record<FeatureKey, number>;
/** The lab's PST entry for one knob. */
export interface KnobState { base: number; drive: Drive; depth: number }
export type KnobMap = Record<string, KnobState>;

/** ONE object shared by every widget call, as in the lab. */
export interface WidgetCtx {
  g: CanvasRenderingContext2D; W: 1280; H: 720; canvas: HTMLCanvasElement;
  /** song s; song s since the last step; wall s (render mode: += each substep) */
  t: number; dt: number; now: number;
  /** the section's mood name ('dread', 'agitato', 'casket', 'return'): lewitt starts a new wall when it changes */
  moment: string;
  /** raw pulse (§2 arithmetic) */
  level: number; rate: number; hit: number;
  feat: Features;
  /** set before every call; ctx.p reads its knobs */
  tool: ToolDef | undefined;
  /** The widget being called is on a set of picks: the composer chose its notes, so it answers every one. */
  readonly picked: boolean;
  rnd(a?: number, b?: number): number;
  sounding(): SoundingNote[];
  top(): SoundingNote | null;
  pitch01(m: number): number;
  p(key: string): number | undefined;
}

export type Kit = Record<string, any>;
export type IconLib = Record<string, any> & { ink: string; gauge(g: CanvasRenderingContext2D, v: number, w: number, h: number): void };
export interface Verdict { v: 'love' | 'keep' | 'needs work' | 'drop'; on: string; note?: string }
/** A section start in the lab's SONGS: song s, mood name (what ctx.moment holds), button label. */
export type LabMoment = [start: number, mood: string, label?: string];
export interface LabSong { title: string; audio?: string; notes: string; dur: number; moments: LabMoment[];
  /** The song's pack data for the lab: lab/pack-<id>.js, written by `npm run lab-notes -- <id>` (git-ignored), sets window.PACK = { tracks, beats, loudness, energy? }. */
  pack?: string }
export interface LabHarness { order: string[]; verdicts: Record<string, Verdict>; drives: [Drive, string][]; songs: Record<string, LabSong>; makeIcon(): IconLib;
  /** lab/kit.js's window.KIT, handed to every widget like ICON. */
  kit: Kit }
export interface WidgetMeta { id: string; name: string; blurb: string; tag: string; verdict: Verdict | null; params: Omit<Param, 'icon'>[];
  /** lab/tags.json's entry; absent or null: untagged */
  tags?: WidgetTags | null }

// Instruments, regions and intensity.

/** The lines derived from the notes at run time, and the instrument families: the one list each type comes from. */
export const LINES = ['melody', 'bassline', 'inner', 'low', 'high', 'accents'] as const;
export const FAMILIES = ['keys', 'plucked', 'strings', 'winds', 'brass', 'percussion', 'voice'] as const;
export type Line = (typeof LINES)[number];
/** A kind of note a rule finds in the notes at run time (lab/layers/lines.js). A Listen too. */
export type NoteType = 'chords' | 'runs' | 'trills' | 'long' | 'repeats' | 'rolls';
export type Family = (typeof FAMILIES)[number];
export type TrackId = 'piano' | 'plucked' | 'violin' | 'viola' | 'cello' | 'contrabass' | 'strings' | 'timpani' | 'voice'
  | 'horn' | 'trumpet' | 'trombone' | 'brass' | 'flute' | 'oboe' | 'clarinet' | 'bassoon' | 'saxophone';
/** 'all' | a TrackId | `family:${Family}` | a Line | `picks:${id}`. Absent = 'all'. */
export type Listen = string;
export type Shape = 'linear' | 'ease' | 'hold';
/** t: song s; v: 0..1; shape/bend: the segment from this pivot to the next (bend −1..1, 0 = straight). */
export interface Pivot { t: number; v: number; shape?: Shape; bend?: number }
/** Centre and size are fractions of the canvas; feather 0..1 of the smaller half-size (default 0.25); rot degrees. */
export interface Region { mode: 'spot' | 'window'; shape: 'rect' | 'ellipse'; x: number; y: number; w: number; h: number;
  rot?: number; feather?: number; blend?: 'clear' | 'over' | 'lighten'; fit?: 'cover' | 'contain' | 'stretch' }
export type Persist = 'redraw' | 'strokes';
export interface SongNotes { notes: Note[]; tracks?: Partial<Record<TrackId, { notes: Note[]; family: Family }>>;
  picks?: Record<string, { notes: Note[] }>;
  /** pack.loudness, for the loud drive when there is no energy. Absent (and no energy): loud stays 0. */
  loudness?: { hop: number; values: readonly number[] };
  /** pack.energy, the zero-lag lane (dB): the loud drive reads its momentary curve when it is here. */
  energy?: EnergyLanesLike | null }
/** A pack's zero-lag energy lane (pack.energy, src/audio/energy.ts): dB, sample i centred on (i + 0.5)·hop. */
export interface EnergyLanesLike { hop: number; momentary: readonly number[]; shortTerm: readonly number[] }
/** key = widget, or widget@listen; own = keeps its own pulse (listen set, or any intensity in the show). */
export interface InstanceSpec { key: string; widget: string; listen?: Listen; own?: boolean;
  /** A set of picks: the notes this instance hears. A loaded key whose notes change is evaluated again. */
  notes?: Note[] }
/** until: the curve is read at min(t, until), a decaying instance's frozen value. thin 'loud': with pivots, a turned-down
    curve keeps the strongest attacks around each one instead of a share picked by hash (automation.js passesStrongest). */
export interface SlotLayer { pivots?: readonly Pivot[]; until?: number; region?: Region; glide?: { from: Region; u: number }; thin?: 'loud';
  /** A seen clip (a dream's sees): its window picture is stamped onto the host's sight canvas too (slot.js). */
  sight?: boolean }
export type Role = 'under' | 'ground' | 'base' | 'texture' | 'lead' | 'accent' | 'top' | 'standalone';
/** noteType: what the widget hears when placed in the studio, if the section has enough of it. Absent: all notes. */
export interface WidgetTags { feel: string[]; instruments: string[]; role: Role; noteType?: NoteType }
