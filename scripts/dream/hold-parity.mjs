// The live screen's own hold-and-move code, run on inputs scripts/dream/test_hold.py gives, so the test can hold the Python
// port in dream.py against it: move-logic.ts in node, move.ts (WebGL2) in a headless system Chrome.
//
//   node scripts/dream/hold-parity.mjs logic < cases.json      → the answers, as JSON on stdout
//   node scripts/dream/hold-parity.mjs mover <dir>             → reads <dir>/scenario.json, writes <dir>/result.json
//
// A mover scenario is steps: { op: 'set', pic, fade, patch? } (patch: { spot, rest }), { op: 'mark' } (an ask was sent),
// { op: 'reset' } and { op: 'render', pulse, params, bare }; each render gives the shown frame, and the bare one if asked.
//
// Local only, no ports: Chrome gets the page as content, never a server.
//
// Exit SKIP (3) when a tool this needs is missing here (esbuild or playwright not installed, no system Chrome to launch):
// test_hold.py skips the test then. Any other failure exits 1 and fails it.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP = 3;
const missing = (what, e) => {
  console.error(`${what}: ${String(e?.message ?? e).split('\n')[0]}`);
  process.exit(SKIP);
};
const need = async (name) => {
  try {
    return await import(name);
  } catch (e) {
    return missing(`${name} is not installed here (npm install)`, e);
  }
};

const { build } = await need('esbuild');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const bundle = async (file, format, globalName) => (await build({
  entryPoints: [path.join(ROOT, file)], bundle: true, write: false, format, globalName, platform: 'neutral', logLevel: 'error',
})).outputFiles[0].text;

const [mode, dir] = process.argv.slice(2);
if (mode === 'logic') {
  const L = await import(`data:text/javascript;base64,${Buffer.from(await bundle('src/dream-studio/move-logic.ts', 'esm')).toString('base64')}`);
  const S = await import(`data:text/javascript;base64,${Buffer.from(await bundle('src/dream-studio/screen-logic.ts', 'esm')).toString('base64')}`);
  const c = JSON.parse(readFileSync(0, 'utf8'));
  process.stdout.write(JSON.stringify({
    repaint: c.repaint.map((o) => L.shouldRepaint(o)),
    worlds: c.worlds.map((w) => L.worldsKey(w)),
    fade: c.fade.map((h) => L.fadeMs(h)),
    blend: c.blend.map((x) => S.blendMs(x)),
    decay: c.decay.map(([dt, tr]) => L.decay(dt, tr)),
    luma: c.luma.map((b) => L.meanLuma(new Uint8ClampedArray(b))),
    ask: (c.ask ?? []).map((o) => L.askKind(o)),
    rest: (c.rest ?? []).map(([dt, flow]) => L.flowRest(dt, flow)),
    weight: (c.weight ?? []).map(([mask, spot, rest]) => L.patchWeight(mask, spot, rest)),
    patchFade: (c.patchFade ?? []).map((x) => L.patchFadeMs(x)),
    answer: (c.answer ?? []).map((o) => L.answerFade(o)),
    kernel: L.maskKernel(),
  }));
} else if (mode === 'mover') {
  const { chromium } = await need('playwright');
  const scenario = JSON.parse(readFileSync(path.join(dir, 'scenario.json'), 'utf8'));
  const code = await bundle('src/dream-studio/move.ts', 'iife', 'MOVE');
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist'] });
  } catch (e) {
    missing('no system Chrome for playwright to launch', e);
  }
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><html><body></body></html>');
    await page.addScriptTag({ content: code });
    const result = await page.evaluate(async (sc) => {
      const bytes = (s) => Uint8ClampedArray.from(atob(s), (ch) => ch.charCodeAt(0));
      const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
      const M = /** @type {any} */ (window).MOVE;
      const mover = M.createMover();
      if (!mover) return { error: 'no WebGL2 here' };
      const pics = {};
      for (const [k, s] of Object.entries(sc.pictures)) {
        pics[k] = await createImageBitmap(new ImageData(bytes(s), sc.picW, sc.picH), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      }
      const pulse = Object.assign(document.createElement('canvas'), { width: M.SRC_W, height: M.SRC_H }), pctx = pulse.getContext('2d');
      const read = Object.assign(document.createElement('canvas'), { width: M.OUT_W, height: M.OUT_H });
      const rctx = read.getContext('2d', { willReadFrequently: true });
      const grab = (c) => { rctx.clearRect(0, 0, M.OUT_W, M.OUT_H); rctx.drawImage(c, 0, 0); return b64(new Uint8Array(rctx.getImageData(0, 0, M.OUT_W, M.OUT_H).data.buffer)); };
      const out = [];
      for (const s of sc.steps) {
        if (s.op === 'reset') mover.reset();
        else if (s.op === 'set') mover.setPicture(pics[s.pic], s.fade, s.patch);
        else if (s.op === 'mark') mover.markSent();
        else {
          pctx.putImageData(new ImageData(bytes(sc.pulses[s.pulse]), M.SRC_W, M.SRC_H), 0, 0);
          mover.render(pulse, s.params);
          const cap = { shown: grab(mover.canvas) };
          if (s.bare) mover.bare((c) => { cap.bare = grab(c); });
          out.push(cap);
        }
      }
      const gl = document.createElement('canvas').getContext('webgl2');
      const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
      return { out, w: M.OUT_W, h: M.OUT_H, renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER) };
    }, scenario);
    writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result));
  } finally {
    await browser.close();
  }
} else {
  console.error('usage: node scripts/dream/hold-parity.mjs logic < cases.json | mover <dir>');
  process.exit(2);
}
