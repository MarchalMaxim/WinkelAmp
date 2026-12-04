/**
 * The dream studio (dream.html): the studio's own modules (Store, Library, Timeline, Panel, Picker, Player, Conductor,
 * the keys) around a different screen. A song from songs/, its show from dreams/<id>.json. Two layers in one show:
 * MOODS (dream clips on the two bottom rows, the Mood row: your words, strength, region, and optionally the pulse clips
 * they dream from) and PULSES (the other clips, above them, drawn out of sight). Only the dream is on screen, over black.
 *
 * How to open it: npm run dev, then http://localhost:<your dev port>/dream.html?song=<id> (restart the dev server once
 * so it knows /api/dreams). npm run dream starts the sidecar that dreams live; without it the screen stays black.
 * Keys: M adds a mood at the playhead (with a pulse clip selected: over its span, tied to it, with its widget's words),
 * P peeks at the pulse the dream follows, and back. Ctrl+P is the usual palette, Ctrl+S saves to dreams/<id>.json.
 * Render overnight (or npm run render-show -- dreams/<id>.json --dream-only) writes renders/dreams/<id>.mp4.
 *
 * A trimmed copy of src/studio/ui/main.ts, so that file stays as it is. Its blocks, by that file's lines:
 * shell 57-96, notices/empty 98-131, boot 133-254, runtime 257-305, header/now 309-345, play 358-379, save 389-406,
 * hide/full 409-438, keys 440-453, disk reload 456-479. A fix there is carried over here by hand.
 */
import '../studio/ui/style.css';
import './style.css';
import { isChecking } from '../studio/ingest/ears-client';
import type { SongPack } from '../studio/pack/pack';
import { Conductor } from '../studio/show/conductor';
import { DEFAULT_WORLDS } from '../studio/show/dream';
import { markLabelAt, songMarks, structureTimes } from '../studio/show/marks';
import { clipsAt } from '../studio/show/schedule';
import { DREAM, SHOW_VERSION, canonicalShow, hasHowPresent, nextClipId, repairShow, validateShow, widgetOfKey, type Show } from '../studio/show/show';
import { characterLabel, sectionCharacters } from '../studio/compose/character';
import { toMeta } from '../widgets/catalogue';
import { groupChords } from '../widgets/chords';
import { instantiate } from '../widgets/instantiate';
import { widgetOrder } from '../widgets/lab-harness';
import { studioLayers } from '../widgets/layers-source';
import { WidgetRuntime } from '../widgets/runtime';
import { labTags } from '../widgets/sources';
import { songNotesOf, studioLib } from '../widgets/studio-lib';
import { tagsOf } from '../widgets/tags';
import type { WidgetMeta } from '../widgets/types';
import { SongAdder, takeFlash } from '../studio/ui/add-song';
import { ApiError, connectStore, type LibraryEntry, type ShowStore } from '../studio/ui/api';
import { selectedClip, duplicateSelected, removeSelected, splitAt } from '../studio/ui/clip-actions';
import { dreamPort } from '../studio/ui/dream';
import { icon } from '../studio/ui/icons';
import { installKeys } from '../studio/ui/keys';
import { Library, splitTitle } from '../studio/ui/library';
import { Panel, type CatalogueEntry } from '../studio/ui/panel';
import { Picker } from '../studio/ui/picker';
import { Player } from '../studio/ui/player';
import { mountRegionOverlay } from '../studio/ui/region-overlay';
import { isDirty, Store, type Notice } from '../studio/ui/store';
import { clock, Timeline } from '../studio/ui/timeline';
import { jumpTime, newClipSpan } from '../studio/ui/timeline-logic';
import { WidgetPalette } from '../studio/ui/widget-palette';
import { dreamsFromExtras, tiedWidgets } from './dreams-from';
import { dreamShape, prefillWorld } from './layout';
import { offeredOrder } from './pulse';
import { PULSE, PULSE_IDS } from './pulse-list';
import { mountRenderButton } from './render';
import { mountScreen } from './screen';
import { isTypingTarget } from './screen-logic';
import { WORDS } from './words-list';

/** Shared with the studio, so switching between the two keeps the song. */
const LAST_SONG = 'wa-dream.last-song';
const lsGet = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k: string, v: string): void => { try { localStorage.setItem(k, v); } catch { /* private window */ } };
const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);

/** The panel picker's and palette's groups: the pulse widgets first, then the rest. */
const GROUPS = ['Good under the dream', 'Not tried under the dream'];

const ICONS = {
  play: icon('play'),
  pause: icon('pause'),
  full: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  hide: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5.5" width="17" height="13" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3.5 15h17" stroke="currentColor" stroke-width="1.6"/></svg>',
  undo: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7 4.5 11.5 9 16M5 11.5h9a5 5 0 0 1 0 10h-2" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  redo: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 7l4.5 4.5L15 16M19 11.5h-9a5 5 0 0 0 0 10h2" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  songs: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10" stroke="currentColor" stroke-width="1.6"/></svg>',
};

/** The page's frame: everything but the song's own content. */
function shell(): Record<string, HTMLElement> {
  const app = document.getElementById('app')!;
  app.innerHTML = `
    <header class="top">
      <button type="button" class="songs-btn" data-songs aria-label="Songs">${ICONS.songs}<span>Songs</span></button>
      <div class="title"><span class="composer"></span><h1 class="piece">Dream studio</h1></div>
      <a class="app-switch" data-other href="./">Studio</a>
      <div class="save">
        <span class="save-state" aria-live="polite"></span>
        <button type="button" class="icon" data-undo aria-label="Undo (Ctrl+Z)" title="Undo (Ctrl+Z)" disabled>${ICONS.undo}</button>
        <button type="button" class="icon" data-redo aria-label="Redo (Ctrl+Shift+Z)" title="Redo (Ctrl+Shift+Z)" disabled>${ICONS.redo}</button>
        <button type="button" class="primary" data-save title="Save the show (Ctrl+S)" disabled><span class="long">Save show</span><span class="short">Save</span></button>
      </div>
    </header>
    <main class="work">
      <div class="stage" data-stage>
        <canvas id="c" width="1280" height="720" aria-label="The pulse, out of sight"></canvas>
        <div class="poster" data-poster hidden></div>
        <button type="button" class="unhide" data-unhide hidden>Show the controls<span class="key-hint"> (H)</span></button>
      </div>
      <div class="transport">
        <button type="button" class="play" data-play aria-label="Play (Space)" disabled>${ICONS.play}</button>
        <span class="clock" data-clock>0:00 <span class="dim">/ 0:00</span></span>
        <span class="now" data-now></span>
        <span class="spacer"></span>
        <button type="button" data-mood title="Add a mood at the playhead: your words, how strong (M)">Add mood</button>
        <button type="button" data-peek aria-pressed="false" title="See the hidden pulse the dream follows (P)">Peek (P)</button>
        <button type="button" data-pick title="Pick notes on a roll of the song and connect them to a widget">Pick notes</button>
        <button type="button" class="icon" data-hide aria-label="Hide the controls (H)" title="Hide the controls (H)">${ICONS.hide}</button>
        <button type="button" class="icon" data-full aria-label="Full screen (F)" title="Full screen (F)">${ICONS.full}</button>
      </div>
      <div class="notices" aria-live="polite"></div>
      <div class="timeline-host"></div>
    </main>
    <div class="panel-host"></div>`;
  const q = (s: string) => app.querySelector<HTMLElement>(s)!;
  return {
    app, stage: q('[data-stage]'), poster: q('[data-poster]'), unhide: q('[data-unhide]'), play: q('[data-play]'), clock: q('[data-clock]'),
    now: q('[data-now]'), pick: q('[data-pick]'), mood: q('[data-mood]'), peek: q('[data-peek]'), hide: q('[data-hide]'), full: q('[data-full]'),
    notices: q('.notices'), timeline: q('.timeline-host'), other: q('[data-other]'),
    panel: q('.panel-host'), songs: q('[data-songs]'), undo: q('[data-undo]'), redo: q('[data-redo]'), save: q('[data-save]'),
    saveState: q('.save-state'), composer: q('.composer'), piece: q('.piece'),
  };
}

function renderNotices(box: HTMLElement, notices: Notice[], store: Store, actions: Record<string, { label: string; run(): void }>): void {
  box.innerHTML = '';
  for (const n of notices) {
    const div = document.createElement('div');
    div.className = `notice ${n.level}`;
    div.innerHTML = `<span class="notice-text"></span>`;
    div.querySelector('.notice-text')!.textContent = n.text;
    const act = actions[n.id];
    if (act) {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: act.label });
      b.addEventListener('click', () => { act.run(); store.dispatch({ type: 'dismiss', id: n.id }); });
      div.append(b);
    }
    const x = Object.assign(document.createElement('button'), { type: 'button', className: 'icon', innerHTML: icon('close') });
    x.setAttribute('aria-label', 'Dismiss');
    x.addEventListener('click', () => store.dispatch({ type: 'dismiss', id: n.id }));
    div.append(x);
    box.append(div);
  }
}

function emptyState(ui: Record<string, HTMLElement>, choose: (() => void) | null, problem?: string): void {
  ui.poster.hidden = false;
  ui.poster.classList.add('empty');
  ui.poster.innerHTML = `<div class="poster-inner">
      <p class="composer">WinkelAmp dream studio</p>
      <h2>Bring a recording</h2>
      <p>${problem ? esc(problem) : 'Choose a song from the library, or drop a recording anywhere on this page. Its pulse is drawn out of sight; your moods dream over it.'}</p>
      ${choose ? '<p><button type="button" class="primary" data-choose>Choose a recording…</button></p>' : ''}
      <p class="links"><a href="./">Open the studio</a></p>
    </div>`;
  if (choose) ui.poster.querySelector('[data-choose]')!.addEventListener('click', choose);
  ui.piece.textContent = 'Dream studio';
}

async function boot(): Promise<void> {
  const ui = shell();
  let songLength = Infinity;
  // The dream layout holds after every edit: moods on the two bottom rows, pulses above, starting knobs on new clips.
  const store = new Store({ curve: (p, t) => studioLayers().automationAt(p, t), duration: () => songLength }, (next, prev, edit) => dreamShape(next, prev, edit, PULSE));
  let api: ShowStore;
  try { api = await connectStore('dreams'); } catch (e) { emptyState(ui, null, (e as Error).message); return; }
  const params = new URLSearchParams(location.search);

  let songs: LibraryEntry[] = [];
  try { songs = await api.songs(); } catch (e) { store.dispatch({ type: 'notice', notice: { id: 'songs', level: 'error', text: `Could not list the songs: ${(e as Error).message}` } }); }
  // Here a song's "show" is its dream show: the library's badges mean dreams/<id>.json.
  store.state.library = songs = songs.map((e) => ({ ...e, hasShow: !!e.hasDream }));
  const showParam = params.get('show');
  let openShow: Show | null = null;
  if (showParam) {
    try { openShow = await api.show(showParam); } catch (e) { console.warn(`Could not read dream show '${showParam}': ${(e as Error).message}`); }
    if (!openShow) store.dispatch({ type: 'notice', notice: { id: 'missing-show', level: 'warn', text: `There is no dream show '${showParam}'.` } });
    else if (params.get('song') && params.get('song') !== openShow.song) console.warn(`?song=${params.get('song')} disagrees with show '${showParam}' (song '${openShow.song}'): the show wins.`);
  }
  const want = openShow?.song ?? params.get('song') ?? lsGet(LAST_SONG);
  const entry = songs.find((s) => s.id === want && !s.error) ?? songs.find((s) => !s.error) ?? null;
  if (openShow && entry?.id !== openShow.song) openShow = null;
  const showId = openShow ? showParam! : entry?.id ?? '';
  const library = new Library(entry?.id ?? null, (f) => void adder.add(f));
  library.render(songs);
  document.body.append(library.el);
  ui.songs.addEventListener('click', () => library.toggle());
  const noticeActions: Record<string, { label: string; run(): void }> = {};
  store.subscribe((s) => renderNotices(ui.notices, s.notices, store, noticeActions));
  const adder = new SongAdder({
    api, library, current: entry?.id ?? null, dirty: () => isDirty(store.state),
    notify: (notice, action) => {
      if (action) noticeActions[notice.id] = action; else delete noticeActions[notice.id];
      store.dispatch({ type: 'notice', notice });
    },
    dismiss: (id) => store.dispatch({ type: 'dismiss', id }),
  });
  library.onOpen = () => void adder.earsSettled();

  if (!entry) { emptyState(ui, () => library.choose()); document.body.classList.add('no-song'); return; }
  for (const n of takeFlash(entry.id)) store.dispatch({ type: 'notice', notice: n });
  if (!openShow && params.get('song') && params.get('song') !== entry.id) {
    store.dispatch({ type: 'notice', notice: { id: 'missing-song', level: 'warn', text: `There is no playable song '${params.get('song')}': here is ${entry.title}.` } });
  }
  lsSet(LAST_SONG, entry.id);
  (ui.other as HTMLAnchorElement).href = `./?song=${encodeURIComponent(entry.id)}`;

  let pack: SongPack;
  try { pack = await api.pack(entry.id); } catch (e) { emptyState(ui, () => library.choose(), `Could not open ${entry.title}: ${(e as Error).message}`); return; }
  const [composer, piece] = splitTitle(pack.title);
  ui.composer.textContent = composer; ui.piece.textContent = piece;
  document.title = `${piece} · WinkelAmp dream studio`;

  // The song's notes, before any widget file runs: several read window.NOTES when they load.
  (window as { NOTES?: unknown }).NOTES = pack.notes;
  const lib = studioLib(), { harness, sources } = lib, icon = harness.makeIcon();
  const chords = groupChords(pack.notes);
  const order = widgetOrder(harness.order, Object.keys(sources));
  // One template instance per widget (never drawn) gives the names, knobs, pictures and, with the verdicts, the collection.
  // The catalogue is the FULL order, so every show loads; only what is offered is chosen below.
  const catalogue = new Map<string, CatalogueEntry>(), metas = new Map<string, WidgetMeta>(), failed: string[] = [];
  for (const id of order) {
    try {
      const tool = instantiate(id, sources[id], { icon, kit: harness.kit, chords });
      const meta = toMeta(tool, harness.verdicts[id] ?? null, tagsOf(labTags(), id));
      catalogue.set(id, { meta, tool }); metas.set(id, meta);
    } catch (e) { failed.push(`${id} (${(e as Error).message})`); }
  }
  // Every widget is offered, never the dream itself (moods are made with Add mood): the pulse list's first, then the rest.
  const offered = offeredOrder(PULSE_IDS, order).filter((id) => catalogue.has(id));
  const groupOf = (m: WidgetMeta): number => (PULSE.has(m.id) ? 0 : 1);
  if (failed.length) store.dispatch({ type: 'notice', notice: { id: 'widgets', level: 'warn', text: `Some widgets did not load: ${failed.join('; ')}.` } });

  songLength = pack.duration;
  // The show: the saved one, repaired if it must be, or an empty timeline to place widgets on.
  const ctxShow = { duration: pack.duration, widgets: metas, tracks: Object.keys(pack.tracks ?? {}) };
  const emptyShow = (): Show => ({ version: SHOW_VERSION, id: showId, song: pack.id, title: pack.title, clips: [] });
  let show: Show = emptyShow(), origin: 'file' | 'auto' | 'repaired' = 'auto';
  let saved: Show | null = null;
  try { saved = openShow ?? (entry.hasShow ? await api.show(showId) : null); } catch (e) {
    store.dispatch({ type: 'notice', notice: { id: 'show-read', level: 'error', text: `Could not read the saved show: ${(e as Error).message}. Starting from an empty timeline.` } });
  }
  if (saved && saved.version !== SHOW_VERSION) {
    store.dispatch({ type: 'notice', notice: { id: 'show-read', level: 'warn', text: 'The saved show is in an old format this studio no longer reads: this is an empty timeline, and saving replaces it.' } });
    saved = null;
  }
  if (saved) {
    const { errors } = validateShow(saved, ctxShow);
    if (!errors.length) { show = saved; origin = 'file'; }
    else {
      try {
        const r = repairShow(saved, ctxShow);
        if (validateShow(r.show, ctxShow).errors.length) throw new Error(errors[0].message);
        show = r.show; origin = 'repaired';
        store.dispatch({ type: 'notice', notice: { id: 'repaired', level: 'warn',
          text: `The saved show had ${errors.length} problem${errors.length > 1 ? 's' : ''} (${errors[0].path}: ${errors[0].message}). It was repaired here; save to keep the repair.` } });
      } catch (e) {
        store.dispatch({ type: 'notice', notice: { id: 'repaired', level: 'error', text: `The saved show could not be repaired (${(e as Error).message}): this is an empty timeline.` } });
      }
    }
  }
  /** The layout rule applied to a show that came from outside: moods on the Mood row, pulses above it. */
  const laidOut = (s: Show): { show: Show; origin: 'file' | 'repaired' | null } => {
    const shaped = dreamShape(s, s, undefined, PULSE);
    if (!shaped) { store.dispatch({ type: 'notice', notice: { id: 'layout', level: 'warn', text: 'More than two moods overlap: shorten one.' } }); return { show: s, origin: null }; }
    if (shaped !== s) store.dispatch({ type: 'notice', notice: { id: 'layout', level: 'info', text: 'Moods were put on the mood row and pulses above it: save to keep it.' } });
    return { show: shaped, origin: shaped === s ? null : 'repaired' };
  };
  { const l = laidOut(show); show = l.show; if (l.origin) origin = l.origin; }
  if (pack.notesFrom === 'merged') {
    store.dispatch({ type: 'notice', notice: { id: 'notes', level: 'info', text: 'The piano model heard little of this recording: approximate notes fill the rest.' } });
  } else if (pack.notesFrom === 'approx') {
    const approx = 'This song has approximate notes from the analysis, not a transcription: the widgets follow it less closely.';
    store.dispatch({ type: 'notice', notice: { id: 'notes', level: 'warn', text: `${approx} Start npm run ears to transcribe it.` } });
    void adder.earsSettled(() => store.dispatch({ type: 'notice', notice: { id: 'notes', level: 'warn',
      text: `${approx} The ears server is checking its transcriber…` } })).then((e) => {
      if (!e.up) return;
      if (isChecking(e.transcriber)) { store.dispatch({ type: 'notice', notice: { id: 'notes', level: 'warn', text: approx } }); return; }
      if (!e.transcriber.ok) {
        store.dispatch({ type: 'notice', notice: { id: 'notes', level: 'warn', text: approx } });
        store.dispatch({ type: 'notice', notice: { id: 'transcriber', level: 'warn', text: `Transcriber unavailable: ${e.transcriber.reason ?? 'unknown'}.` } });
        return;
      }
      noticeActions['notes'] = { label: 'Re-ingest with the transcriber', run: () => void adder.reingest(pack.id, pack.title) };
      store.dispatch({ type: 'notice', notice: { id: 'notes', level: 'warn', text: approx } });
    });
  }
  if (pack.quality.warnings.some((w) => /^no notes found/.test(w))) {
    store.dispatch({ type: 'notice', notice: { id: 'silent', level: 'warn', text: 'No notes were found in this recording: is it silent? The picture stays dark without attacks.' } });
  }

  // The picture and the clock.
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const runtime = new WidgetRuntime(canvas, songNotesOf(pack), lib);
  const structure = structureTimes(pack.sections);
  const conductor = new Conductor(runtime, show, (id) => metas.get(id) ?? (runtime.tool(id) ? toMeta(runtime.tool(id)!, null) : undefined), structure);
  const audio = new Audio();
  audio.preload = 'auto';
  audio.src = api.audioUrl(pack);
  const player = new Player(canvas, audio, conductor, runtime);
  store.dispatch({ type: 'loaded', song: pack, show, origin });
  runtime.reset(0);
  const seek = (t: number) => { ui.poster.hidden = true; player.seek(t); };

  const labSong = Object.entries(harness.songs).find(([id, x]) => id === pack.id || x.pack === `pack-${pack.id}.js`)?.[1];
  const named = (labSong?.moments ?? []).flatMap(([t, , label]) => (label ? [[t, label] as const] : []));
  const words = sectionCharacters(pack.notes, pack.sections, chords).map(characterLabel);
  const marks = songMarks(pack.sections, words, named);
  const markTimes = marks.map((m) => m.t);
  const openPalette = () => {
    if (palette.isOpen) { palette.close(); return; }
    if (store.state.ui.recording || !library.el.hidden || document.querySelector('dialog[open]')) return;
    palette.open(panel.paletteRequest());
  };
  const timeline = new Timeline({
    store, song: pack, chords, marks, duration: () => player.duration || pack.duration, time: () => player.time, seek,
    refresh: () => player.refresh(), names: (id) => metas.get(id)?.name ?? id, add: openPalette,
    howPresent: (id) => { const m = metas.get(id); return !!m && hasHowPresent(m.params); },
  });
  ui.timeline.append(timeline.el);
  const palette = new WidgetPalette();
  const picker = new Picker({
    store, player, api, pack, canvas, catalogue, order: offered, palette, lib, firstChoice: offered[0], groups: GROUPS, groupOf,
    meta: (id) => metas.get(id), notify: (notice) => store.dispatch({ type: 'notice', notice }),
  });
  const openPicker = (set?: string) => { ui.poster.hidden = true; void picker.open(set); };
  ui.pick.addEventListener('click', () => openPicker());
  const panel = new Panel({
    store, api, song: pack, catalogue, order: offered, drives: harness.drives, icon,
    time: () => player.time, features: () => runtime.ctx.feat, errors: () => runtime.errors, seek, editPicks: openPicker,
    duration: () => player.duration || pack.duration, marks: markTimes,
    redoTranscription: () => void adder.redo(pack),
    groups: GROUPS, groupOf,
    clipExtras: dreamsFromExtras(store, (w) => metas.get(w)?.name ?? w, WORDS),
    // The tied widgets' words, as chips to click into the world.
    worldChips: (c) => tiedWidgets(store.state.show?.clips ?? [], c.sees).map((w) => WORDS.get(w)?.words.trim() ?? '').filter(Boolean),
  });
  ui.panel.append(panel.el);
  mountRegionOverlay(ui.stage, canvas, store);
  // Not the studio's mountDream: this screen shows only the dream, over black.
  const screen = mountScreen(dreamPort(params), { stage: ui.stage, canvas, audio, conductor, peekButton: ui.peek });

  ui.poster.hidden = false;
  ui.poster.innerHTML = `<button type="button" class="poster-inner" data-start>
      ${composer ? `<span class="composer">${esc(composer)}</span>` : ''}<span class="poster-title">${esc(piece)}</span>
      <span class="poster-play">${ICONS.play}<span>Play</span></span><span class="dim small">${clock(pack.duration)}${show.clips.length ? `, ${show.clips.length} clip${show.clips.length === 1 ? '' : 's'}` : ''}</span></button>`;
  ui.poster.querySelector('[data-start]')!.addEventListener('click', () => player.toggle());

  // Repaint a paused picture after edits, at most every 150 ms.
  let refreshTimer = 0, refreshAt = 0;
  const refreshSoon = () => {
    if (player.playing || refreshTimer) return;
    const wait = Math.max(0, 150 - (performance.now() - refreshAt));
    refreshTimer = window.setTimeout(() => { refreshTimer = 0; refreshAt = performance.now(); if (!ui.poster.hidden) return; player.refresh(); }, wait);
  };

  let shown: Show | null = null, lastSecond = -1, lastNow = '';
  const drawHeader = () => {
    const s = store.state, dirty = isDirty(s);
    ui.saveState.textContent = dirty ? 'Unsaved changes' : s.origin === 'auto' ? 'Nothing placed yet' : 'Saved';
    ui.saveState.classList.toggle('dirty', dirty);
    (ui.undo as HTMLButtonElement).disabled = !store.history.canUndo || s.ui.recording;
    (ui.redo as HTMLButtonElement).disabled = !store.history.canRedo || s.ui.recording;
    (ui.save as HTMLButtonElement).disabled = !(dirty || (s.origin !== 'file' && !!s.show?.clips.length));
  };
  const drawNow = (t: number) => {
    const here = clipsAt(store.state.show!, t).map((c) => c.id).join(), label = markLabelAt(marks, t), key = `${here}|${label}`;
    if (key === lastNow) return;
    lastNow = key;
    ui.now.textContent = label;
    panel.where();
  };
  store.subscribe((s) => {
    if (s.show && s.show !== shown) { shown = s.show; conductor.setShow(s.show); refreshSoon(); lastNow = ''; drawNow(player.time); }
    timeline.update(s); panel.update(s); drawHeader();
    (ui.pick as HTMLButtonElement).disabled = s.ui.recording;
    (ui.mood as HTMLButtonElement).disabled = s.ui.recording;
    document.body.classList.toggle('ui-hidden', s.ui.hidden);
  });
  store.notify();

  const reported = new Set<string>();
  const reportWidgetErrors = () => {
    for (const id in runtime.errors) {
      if (reported.has(id)) continue;
      reported.add(id);
      panel.widgetFailed();
      store.dispatch({ type: 'notice', notice: { id: `widget:${id}`, level: 'error', text: `${metas.get(widgetOfKey(id))?.name ?? id} stopped: ${runtime.errors[id].replace(/^Error: /, '')}` } });
    }
  };

  player.onTick = (t) => {
    reportWidgetErrors();
    timeline.setTime(t);
    const sec = Math.floor(t);
    if (sec !== lastSecond) { lastSecond = sec; ui.clock.innerHTML = `${clock(t)} <span class="dim">/ ${clock(player.duration || pack.duration)}</span>`; }
    drawNow(t);
    if (player.playing) panel.tick(performance.now());
  };
  const playState = () => {
    const on = player.playing;
    store.state.playing = on;
    ui.play.innerHTML = on ? ICONS.pause : ICONS.play;
    ui.play.setAttribute('aria-label', on ? 'Pause (Space)' : 'Play (Space)');
    if (on) ui.poster.hidden = true;
  };
  audio.addEventListener('play', playState); audio.addEventListener('pause', playState); audio.addEventListener('ended', playState);
  audio.addEventListener('loadedmetadata', () => { (ui.play as HTMLButtonElement).disabled = false; store.notify(); player.onTick?.(player.time); });
  audio.addEventListener('error', () => store.dispatch({ type: 'notice', notice: { id: 'audio', level: 'error', text: `The recording did not load (${api.audioUrl(pack)}).` } }));
  ui.play.addEventListener('click', () => player.toggle());
  const startAt = Number(params.get('t'));
  if (params.get('t') && Number.isFinite(startAt) && startAt > 0) audio.addEventListener('loadedmetadata', () => seek(startAt), { once: true });

  // Render overnight instead of the studio's Export: recording the canvas would record the hidden pulse.
  mountRenderButton({
    host: ui.play.parentElement!, before: ui.hide, store, player,
    notify: (level, text) => store.dispatch({ type: 'notice', notice: { id: 'render', level, text } }),
  });

  // Add mood: at the playhead and untied; with a pulse clip selected, over its span and tied to it, with its widget's words.
  const addMood = () => {
    const before = store.state.show;
    if (!before || store.state.ui.recording) return;
    const sel = selectedClip(store.state), tie = sel && sel.widget !== DREAM ? sel : null;
    const span = tie ? { start: tie.start, end: tie.end } : newClipSpan(player.time, player.duration || pack.duration, markTimes);
    const id = nextClipId(before.clips), group = `mood:${id}`;   // one undo step for the mood and its tie
    store.dispatch({ type: 'edit', edit: { kind: 'addClip', widget: DREAM, ...span, track: 0 }, group });
    if (store.state.show === before) { store.dispatch({ type: 'notice', notice: { id: 'mood', level: 'warn', text: 'Two moods already play here: shorten one first.' } }); return; }
    if (tie) {
      const world = prefillWorld(DEFAULT_WORLDS[0], [], [tie.widget], WORDS);
      store.dispatch({ type: 'edit', edit: { kind: 'setClip', clip: id, patch: { sees: [tie.id], ...(world !== undefined ? { world } : {}) } }, group });
    }
    store.dispatch({ type: 'select', clip: id });
  };
  ui.mood.addEventListener('click', addMood);

  // Save.
  const save = async () => {
    const s = store.state.show;
    if (!s) return;
    try {
      await api.saveShow(s);
      store.dispatch({ type: 'saved' });
      store.dispatch({ type: 'dismiss', id: 'repaired' });
      store.dispatch({ type: 'dismiss', id: 'layout' });
      store.dispatch({ type: 'notice', notice: { id: 'saved', level: 'info', text: `Saved to dreams/${s.id}.json.` } });
      document.title = `${piece} · WinkelAmp dream studio`;
      setTimeout(() => store.dispatch({ type: 'dismiss', id: 'saved' }), 3000);
    } catch (e) {
      const errs = e instanceof ApiError && e.errors.length ? e.errors.slice(0, 3).map((x) => `${x.path ? `${x.path}: ` : ''}${x.message}`).join('; ') : (e as Error).message;
      store.dispatch({ type: 'notice', notice: { id: 'saved', level: 'error', text: `The show was not saved: ${errs}` } });
    }
  };
  ui.save.addEventListener('click', () => void save());
  ui.undo.addEventListener('click', () => store.dispatch({ type: 'undo' }));
  ui.redo.addEventListener('click', () => store.dispatch({ type: 'redo' }));
  window.addEventListener('beforeunload', (e) => { if (isDirty(store.state) || picker.marksAtRisk) { e.preventDefault(); e.returnValue = ''; } });

  // Full screen, hiding the controls, the cursor resting.
  const stage = ui.stage;
  const hideUi = (hidden = !store.state.ui.hidden) => {
    store.dispatch({ type: 'ui', patch: { hidden } });
    if (hidden) flashUnhide();
  };
  const fullscreen = () => {
    if (document.fullscreenElement) { void document.exitFullscreen(); return; }
    if (stage.requestFullscreen) stage.requestFullscreen().catch(() => hideUi(true));
    else hideUi(true);
  };
  ui.full.addEventListener('click', fullscreen);
  ui.hide.addEventListener('click', () => hideUi(true));
  ui.unhide.addEventListener('click', () => hideUi(false));
  let idle = 0;
  const flashUnhide = () => {
    document.body.classList.remove('idle');
    ui.unhide.hidden = !store.state.ui.hidden;
    clearTimeout(idle);
    idle = window.setTimeout(() => { if (store.state.ui.hidden || document.fullscreenElement) { document.body.classList.add('idle'); ui.unhide.hidden = true; } }, 2000);
  };
  window.addEventListener('pointermove', flashUnhide);
  window.addEventListener('pointerdown', flashUnhide);
  document.addEventListener('fullscreenchange', flashUnhide);
  // The canvas is hidden here and gets no clicks: the stage itself plays and pauses.
  stage.addEventListener('click', (e) => {
    if (e.target === stage && (e as PointerEvent).pointerType === 'mouse' && (store.state.ui.hidden || document.fullscreenElement)) player.toggle();
  });
  const top = ui.app.querySelector<HTMLElement>('.top')!;
  new ResizeObserver(() => document.documentElement.style.setProperty('--top-h', `${top.offsetHeight}px`)).observe(top);

  installKeys({
    toggle: () => player.toggle(),
    nudge: (s) => seek(player.time + s),
    jump: (dir) => seek(jumpTime([...markTimes, ...store.state.show!.clips.map((c) => c.start)], player.time, dir)),
    fullscreen, hideUi: () => hideUi(),
    split: () => splitAt(store, player.time),
    remove: () => removeSelected(store),
    duplicate: () => duplicateSelected(store),
    deselect: () => store.dispatch({ type: 'select', clip: null }),
    undo: () => store.dispatch({ type: 'undo' }), redo: () => store.dispatch({ type: 'redo' }),
    save: () => void save(),
    zoom: (dir) => timeline.zoomStep(dir),
    palette: openPalette,
  });
  // M and P: the dream studio's own keys (keyAction leaves plain m and p alone).
  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if ((k !== 'm' && k !== 'p') || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.defaultPrevented) return;
    if (isTypingTarget(document.activeElement as HTMLElement | null) || store.state.ui.recording) return;
    if (!library.el.hidden || document.querySelector('dialog[open], .np:not([hidden])')) return;
    e.preventDefault();
    if (k === 'm') addMood(); else screen.peek();
  });

  // Claude (or anyone) edits dreams/<id>.json on disk: a clean show follows it; a dirty one asks.
  noticeActions['disk'] = { label: 'Load the version on disk', run: () => void reloadFromDisk(true) };
  const reloadFromDisk = async (force: boolean) => {
    const s = await api.show(showId).catch(() => null);
    if (!s) return;
    const text = canonicalShow(s);
    if (text === store.state.saved && !force) return;
    if (isDirty(store.state) && !force) {
      store.dispatch({ type: 'notice', notice: { id: 'disk', level: 'warn', text: 'The show changed on disk while you have unsaved changes here.' } });
      return;
    }
    const { errors } = validateShow(s, ctxShow);
    if (errors.length) { store.dispatch({ type: 'notice', notice: { id: 'disk', level: 'error', text: `The show on disk has errors (${errors[0].path}: ${errors[0].message}): not loaded.` } }); return; }
    const hadEdits = isDirty(store.state), l = laidOut(s);
    store.dispatch({ type: 'loaded', song: pack, show: l.show, origin: l.origin ?? 'file', keepUndo: true });
    store.dispatch({ type: 'notice', notice: { id: 'disk-loaded', level: 'info', text: hadEdits
      ? 'This is the version on disk: undo (Ctrl+Z) brings your edits back.' : 'The show changed on disk: this is the new version.' } });
    setTimeout(() => store.dispatch({ type: 'dismiss', id: 'disk-loaded' }), hadEdits ? 10000 : 4000);
  };
  import.meta.hot?.on('dream:show-changed', (d: { id: string }) => {
    if (d.id !== showId) return;
    void reloadFromDisk(false);
    setTimeout(() => void reloadFromDisk(false), 1500);
  });

  // Also as __studio, so the checks that wait for it (studio-session's openStudio) find this page ready.
  const handle = { runtime, store, player, conductor, catalogue, panel, screen, offered, picker };
  (window as { __dreamStudio?: unknown }).__dreamStudio = handle;
  (window as { __studio?: unknown }).__studio = handle;
}

boot().catch((e) => {
  console.error(e);
  const app = document.getElementById('app');
  if (app) app.insertAdjacentHTML('beforeend', `<p class="fatal">The dream studio did not start: ${esc((e as Error).message ?? e)}</p>`);
});
