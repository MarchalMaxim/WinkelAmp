// The dream studio in a real browser (dream.html), one short pass: the stage is hidden and the screen black, the palette
// offers the pulse widgets first and then the others (never Dream), M adds a mood (also tied to a selected pulse clip, with its
// widget's words), a third overlapping mood is refused, "Dreams from" ties a mood, P peeks, Ctrl+S writes dreams/ and not
// shows/, and the old studio's palette has no Dream. No GPU, no sidecar: the page is pointed at a closed port (5199), never
// at the live sidecar on 5177.
//
//   npm run dream-check [-- --headed] [--keep]
//
// Local only: needs ffmpeg and system Chrome. Everything it saves lands in openStudio's temp folders.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { checker, needFfmpeg, openStudio, ROOT } from '../lib/studio-session.mjs';

const argv = process.argv.slice(2);
const HEADED = argv.includes('--headed'), KEEP = argv.includes('--keep');
delete process.env.WINKELAMP_DREAMS;   // the dreams folder is <tmp>/dreams, beside the temp shows folder
needFfmpeg('dream-check');
const { check, finish } = checker();

const PULSE = Object.keys(JSON.parse(readFileSync(path.join(ROOT, 'lab/pulse.json'), 'utf8')));
const WORDS = JSON.parse(readFileSync(path.join(ROOT, 'lab/dream-words.json'), 'utf8'));
const st = await openStudio({ query: 'dream.html?song=demo&dream=5199', headed: HEADED, keep: KEEP });
const { page, dirs, errors } = st;
const settle = (ms = 150) => page.waitForTimeout(ms);
const clips = () => page.evaluate(() => window.__dreamStudio.store.state.show.clips);
const screen = () => page.evaluate(() => window.__dreamStudio.screen.state());
const canvasVisibility = () => page.evaluate(() => getComputedStyle(document.getElementById('c')).visibility);
const notices = () => page.evaluate(() => [...document.querySelectorAll('.notice-text')].map((n) => n.textContent));

try {
  await page.waitForFunction(() => window.__dreamStudio?.player.duration > 0, null, { timeout: 30_000 });

  // a. the pulse is out of sight, the screen is black and says so
  await page.waitForFunction(() => /no mood yet/.test(window.__dreamStudio.screen.state().status), null, { timeout: 5000 });
  const s0 = await screen();
  check('the stage canvas is hidden and the screen black with "no mood yet"', (await canvasVisibility()) === 'hidden' && s0.mode === 'black' && /no mood yet/.test(s0.status), s0.status);

  // b. the palette: the pulse widgets first, then the others, never Dream
  const ids = await page.evaluate(() => window.__dreamStudio.panel.paletteRequest().metas.map((m) => m.id));
  check('the palette lists the pulse widgets first (fireworks-snap on top)', ids[0] === 'fireworks-snap' && PULSE.slice(0, 3).every((id, i) => ids[i] === id), ids.slice(0, 3).join(', '));
  check('the palette also lists widgets that are not on the pulse list, and never Dream', ids.some((id) => !PULSE.includes(id)) && !ids.includes('dream'), `${ids.length} widgets`);

  // c. M adds a mood on track 0 with its words, glue 0.28 and fade 2
  await page.keyboard.press('m'); await settle();
  let all = await clips();
  const A = all.find((c) => c.widget === 'dream');
  check('M adds a mood on track 0 with words, glue 0.28 and fade 2', !!A && A.track === 0 && !!A.world && A.knobs?.glue === 0.28 && A.fade === 2, JSON.stringify(A));
  check('the mood is untied (no sees)', !!A && A.sees === undefined);

  // d. a pulse widget over the same span lands above the mood row with its starting knob
  await page.evaluate((a) => window.__dreamStudio.store.dispatch({ type: 'edit', edit: { kind: 'addClip', widget: 'fireworks-snap', start: a.start, end: a.end } }), A);
  await settle();
  all = await clips();
  const P = all.find((c) => c.widget === 'fireworks-snap');
  check('fireworks-snap lands on track >= 2 with range 0.06', !!P && P.track >= 2 && P.knobs?.range === 0.06, JSON.stringify(P));

  // e. with the pulse clip selected, M makes a mood over its span, tied to it, with its widget's words
  await page.evaluate((id) => window.__dreamStudio.store.dispatch({ type: 'select', clip: id }), P.id);
  await page.keyboard.press('m'); await settle();
  all = await clips();
  const B = all.find((c) => c.widget === 'dream' && c.id !== A.id);
  check('M with a pulse clip selected: a mood over its span with sees = [its id] and its words', !!B && B.start === P.start && B.end === P.end && B.track === 1
    && JSON.stringify(B.sees) === JSON.stringify([P.id]) && B.world === WORDS['fireworks-snap'].words, JSON.stringify(B));

  // "Dreams from": ticking a box on the untied mood ties it
  await page.evaluate((id) => window.__dreamStudio.store.dispatch({ type: 'select', clip: id }), A.id);
  await settle(300);
  const box = page.locator(`.dream-from input[data-from="${P.id}"]`);
  check('the mood\'s tab has a "Dreams from" box for the pulse clip, with the hint', (await box.count()) === 1 && /Nothing ticked: it dreams from every pulse/.test(await page.locator('.dream-from').innerText()));
  await box.check(); await settle();
  const A2 = (await clips()).find((c) => c.id === A.id);
  check('ticking it sets sees (and the words)', JSON.stringify(A2.sees) === JSON.stringify([P.id]) && A2.world === WORDS['fireworks-snap'].words, JSON.stringify(A2.sees));
  await box.uncheck(); await settle();
  check('unticking it clears sees', (await clips()).find((c) => c.id === A.id).sees === undefined);

  // a third mood over the same time is refused
  await page.evaluate(() => window.__dreamStudio.store.dispatch({ type: 'select', clip: null }));
  await page.keyboard.press('m'); await settle();
  check('a third overlapping mood is refused with a notice', (await clips()).filter((c) => c.widget === 'dream').length === 2 && (await notices()).some((n) => /Two moods already play here/.test(n)));

  // f. no sidecar
  await page.waitForFunction(() => /no sidecar/.test(window.__dreamStudio.screen.state().status), null, { timeout: 8000 }).catch(() => {});
  const s1 = await screen();
  check('without the sidecar: not connected, and it says so', !s1.connected && /no sidecar/.test(s1.status), s1.status);

  // g. P peeks and goes back
  await page.keyboard.press('p'); await settle(300);
  const s2 = await screen();
  check('P peeks: the pulse shows', s2.mode === 'pulse' && (await canvasVisibility()) === 'visible', s2.mode);
  await page.keyboard.press('p'); await settle(300);
  const s3 = await screen();
  check('P again: back to the dream (black here), the stage hidden', s3.mode === 'black' && (await canvasVisibility()) === 'hidden', s3.mode);

  // h. Ctrl+S writes dreams/demo.json and not shows/demo.json
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => [...document.querySelectorAll('.notice-text')].some((n) => /Saved to dreams\/demo\.json/.test(n.textContent)), null, { timeout: 10_000 }).catch(() => {});
  check('Ctrl+S saves to dreams/demo.json and not to shows/', existsSync(path.join(dirs.tmp, 'dreams', 'demo.json')) && !existsSync(path.join(dirs.shows, 'demo.json')));

  // i. no page errors
  check('no page errors', errors.length === 0, errors.join(' | '));

  // j. the old studio does not offer Dream
  await page.goto(`${st.base}/?song=demo&dream=5199`);
  await page.waitForFunction(() => window.__studio?.player.duration > 0, null, { timeout: 30_000 });
  await page.keyboard.press('Control+p');
  await page.waitForSelector('dialog.palette[open] .palette-name b', { timeout: 5000 });
  const names = await page.$$eval('.palette-name b', (bs) => bs.map((b) => b.textContent));
  check('the old studio\'s palette has no Dream', names.length > 10 && !names.includes('Dream'), `${names.length} widgets`);
  check('no page errors in the old studio either', errors.length === 0, errors.join(' | '));
} finally {
  await st.close();
}
process.exit(finish('dream-check'));
