/**
 * The dream studio's screen: only the dream, over black. The stage canvas keeps drawing the pulse out of sight (hidden,
 * so the dream can still be made from it); an opaque black view lies over it and the dream is drawn on that at its mix,
 * kept inside the mood's region. Black means: no mood yet, between moods, no sidecar, or no answer yet. P peeks at the pulse.
 * The wire protocol is src/studio/ui/dream.ts's (u32 head length | JSON DreamFrame | JPEG), copied so that file stays as it is.
 * A mood tied to some pulse clips (its `sees`) sends the sight picture, only those clips on black, instead of the stage;
 * the dream is still shown alone over black: no lighten glow, no stage under it.
 * Hold-and-move (a mood's `hold` above 0): the dream paints a picture only now and then and the pulse moves it every animation
 * frame (move.ts); a repaint grows from the picture on screen with the pulse's new hits lightened over it.
 * Patching (hold above 0 and `spot` or `flow` on, move-logic.ts askKind): the dream is asked again whenever nothing is in
 * flight, as with hold 0, but most answers are patches: let in where the hits since the last ask landed (spot) and, at
 * the flow's pace, everywhere else (flow); the rest of the picture holds. A whole picture still comes with the hold, a new
 * world, a reset or a sight flip, and patches that come while it fades in carry its fade on (answerFade).
 */
import { DREAM } from '../studio/show/show';
import type { DreamFrame } from '../studio/show/dream';
import type { Conductor } from '../studio/show/conductor';
import { regionUi } from '../studio/ui/region-overlay';
import { answered, blendMs, holdStatus, screenMode, screenStatus, type ScreenMode, type SentAsk } from './screen-logic';
import { answerFade, askKind, continuous, flowRest, meanLuma, worldsKey, type AskKind } from './move-logic';
import { createMover, SRC_H, SRC_W, type Mover } from './move';

const SEND_W = 640, SEND_H = 360, RETRY_MS = 3000, FEATHER = 0.06;
/** a repaint is sent over the picture on screen at this strength, with the pulse lightened on top */
const GROW_FROM = 0.6;
const LUMA_W = 32, LUMA_H = 18;

export interface ScreenDeps {
  stage: HTMLElement;
  canvas: HTMLCanvasElement;
  audio: HTMLAudioElement;
  conductor: Conductor;
  peekButton: HTMLElement;
}

export interface Screen {
  peek(on?: boolean): void;
  state(): { peek: boolean; mode: ScreenMode; status: string; connected: boolean; holding: boolean; repaints: number };
}

const hasMood = (c: Conductor): boolean => c.current.clips.some((x) => x.widget === DREAM && !!x.world?.trim());
const worldsOf = (c: Conductor): string[] => [...new Set(c.current.clips.filter((x) => x.widget === DREAM && x.world?.trim()).map((x) => x.world!.trim()))];

export function mountScreen(port: number, d: ScreenDeps): Screen {
  const { stage, canvas, conductor } = d;
  const view = document.createElement('canvas');
  view.style.cssText = 'position:absolute;pointer-events:none;background:#000';
  const status = document.createElement('div');
  status.style.cssText = 'position:absolute;left:8px;bottom:8px;padding:2px 6px;font:11px/1.4 monospace;color:#cbd;background:#0009;border-radius:3px;pointer-events:none';
  // Just above the canvas, so the region handles and the stage's buttons stay on top of the dream.
  canvas.after(view); stage.append(status);
  canvas.style.visibility = 'hidden';
  const small = document.createElement('canvas');
  small.width = SEND_W; small.height = SEND_H;
  const sctx = small.getContext('2d')!, vctx = view.getContext('2d')!;
  const layer = document.createElement('canvas'), lctx = layer.getContext('2d')!;
  const mask = document.createElement('canvas'), mctx = mask.getContext('2d')!;

  // Hold-and-move: the move source (the pulse, small), its tiny luma readback, and with no WebGL the picture on screen
  // (still) and the one it fades from (base: what was on screen when the current picture came). Without WebGL a patch has
  // no mask: it lays the whole answer in at the rest's share (baseAlpha), so flow works and spot does nothing.
  const msrc = document.createElement('canvas'); msrc.width = SRC_W; msrc.height = SRC_H;
  const msctx = msrc.getContext('2d')!;
  const tiny = document.createElement('canvas'); tiny.width = LUMA_W; tiny.height = LUMA_H;
  const tctx = tiny.getContext('2d', { willReadFrequently: true })!;
  const still = document.createElement('canvas'); still.width = SEND_W; still.height = SEND_H;
  const stctx = still.getContext('2d')!;
  const base = document.createElement('canvas'); base.width = SEND_W; base.height = SEND_H;
  const bctx = base.getContext('2d')!;
  let mover: Mover | null = null, moverTried = false, moverHas = false, decoding = false;
  let holding = false, holdSeconds = 0, repaints = 0, prevLuma = -1, sentWorlds = '', sentSight = false, lastTick = performance.now();
  // Patching: the mood's spot and flow (at the last hold frame), when the last full picture was asked for and came, whether
  // the running fade lays a whole picture in, and (no WebGL) how much of the answer it lays in.
  let spot = 0, flow = 0, fullAt = 0, wholeAt = 0, whole = true, baseAlpha = 1;
  // The asks out, oldest first, each answer laid in by its own ask's kind; masked: the ask whose hits are in the sent mask.
  let asks: SentAsk[] = [], masked: SentAsk | null = null;

  let ws: WebSocket | null = null, trying: WebSocket | null = null, inFlight = false, retryAt = 0, sentAt = 0;
  let pendingReset = true, lastSight = false, warmed = '', maskKey = '', peeking = false, mode: ScreenMode = 'black', text = '';
  let cur: ImageBitmap | null = null, prev: ImageBitmap | null = null, curAt = 0, blend = 80;
  let ms = 0, fps = 0, got = 0, since = performance.now();
  const connected = () => ws?.readyState === WebSocket.OPEN;
  const drop = () => {
    cur?.close(); prev?.close(); cur = prev = null;
    if (moverHas) { mover?.reset(); moverHas = false; bctx.clearRect(0, 0, SEND_W, SEND_H); }
  };
  /** Going into hold mode, or a new mover: start from the last answers already here, so the screen never blanks; the trace
      starts clean. They are laid in whole. */
  const seed = () => {
    mover?.reset();
    if (prev) mover?.setPicture(prev, 1);
    if (cur) mover?.setPicture(cur, 1);
    bctx.clearRect(0, 0, SEND_W, SEND_H);
    if (prev) bctx.drawImage(prev, 0, 0, SEND_W, SEND_H);
    moverHas = !!cur; whole = true; baseAlpha = 1;
  };

  const close = () => {
    for (const s of [ws, trying]) { try { s?.close(); } catch { /* gone */ } }
    ws = trying = null; inFlight = false; asks = []; warmed = '';
  };

  const connect = () => {
    retryAt = performance.now() + RETRY_MS;
    try {
      const s = new WebSocket(`ws://127.0.0.1:${port}`);
      trying = s;
      s.binaryType = 'arraybuffer';
      s.onopen = () => { if (trying === s) trying = null; ws = s; inFlight = false; asks = []; pendingReset = true; };
      s.onclose = () => { if (trying === s) trying = null; if (ws === s) { ws = null; inFlight = false; asks = []; } };
      s.onerror = () => { /* onclose follows; retried quietly */ };
      s.onmessage = (e) => {
        if (s !== ws) return;
        const ans = answered(asks, masked);   // the oldest ask's answer; a patch whose mask a newer ask took is dropped
        asks = ans.out; inFlight = ans.inFlight;
        if (!(e.data instanceof ArrayBuffer) || !e.data.byteLength || !ans.layIn) return;
        const kind: AskKind = ans.ask?.kind ?? 'full';
        ms = performance.now() - (ans.ask?.at ?? sentAt); got++; repaints++;
        decoding = true;   // an answer is here: hold mode does not ask again while it decodes
        createImageBitmap(new Blob([e.data], { type: 'image/jpeg' })).then((b) => {
          decoding = false;
          const now = performance.now(), shown = cur ? Math.min(1, (now - curAt) / blend) : 0;
          prev?.close(); prev = cur; cur = b;
          if (kind === 'full') wholeAt = now;
          if (holding) {
            // What is on screen, a fade cut short included, becomes the picture this one fades from: no jump. A patch is
            // weighted by the hits since its ask and the rest's share of the time since the last answer.
            const a = answerFade({ kind, hold: holdSeconds, shown, whole, ms: blend, sinceMs: now - curAt });
            const rest = flowRest((now - curAt) / 1000, flow);
            blend = a.ms; whole = a.whole; moverHas = true;
            if (mover) mover.setPicture(b, shown, a.whole ? undefined : { spot, rest });
            else { bctx.clearRect(0, 0, SEND_W, SEND_H); bctx.drawImage(still, 0, 0); baseAlpha = a.whole ? 1 : rest; }
          } else { blend = prev ? blendMs(now - curAt) : blendMs(0); whole = true; baseAlpha = 1; }
          curAt = now;
        }, () => { decoding = false; /* a bad frame is skipped */ });
      };
    } catch { /* retried */ }
  };

  const send = (f: DreamFrame, kind: AskKind = 'full') => {
    const sock = ws, pulse = (f.sight && conductor.sightCanvas()) || canvas;   // a tied mood dreams from the seen clips alone
    if (holding) {
      // The picture on screen, dimmed, with the pulse lightened over it: the new picture grows from the marked one.
      sctx.globalCompositeOperation = 'source-over'; sctx.globalAlpha = 1; sctx.fillStyle = '#000'; sctx.fillRect(0, 0, SEND_W, SEND_H);
      // The moved picture without its cloak and flash: the cloak only hides it, the new picture grows from all of it.
      if (moverHas) {
        sctx.globalAlpha = GROW_FROM;
        if (mover) mover.bare((c) => sctx.drawImage(c, 0, 0, SEND_W, SEND_H)); else sctx.drawImage(still, 0, 0, SEND_W, SEND_H);
        sctx.globalAlpha = 1;
      }
      sctx.globalCompositeOperation = 'lighten'; sctx.drawImage(pulse, 0, 0, SEND_W, SEND_H);
      sctx.globalCompositeOperation = 'source-over';
      mover?.markSent();   // the hits since the last ask are where this answer, if a patch, comes in
    } else sctx.drawImage(pulse, 0, 0, SEND_W, SEND_H);
    sentWorlds = worldsKey(f.worlds); sentSight = !!f.sight;   // also before hold mode, so going into it does not repaint at once
    inFlight = true; sentAt = performance.now();
    const ask: SentAsk = { kind, at: sentAt };
    asks.push(ask);
    if (holding) masked = ask;   // markSent above put this ask's hits in the sent mask
    if (kind === 'full') fullAt = sentAt;   // a plain answer too: the hold counts from it
    // Not sent after all: no answer will come for it.
    const unsent = () => { if (sock === ws) { asks = asks.filter((a) => a !== ask); inFlight = asks.length > 0; } };
    small.toBlob((blob) => {
      if (!blob || sock !== ws || !connected()) { unsent(); return; }
      void blob.arrayBuffer().then((jpg) => {
        if (sock !== ws || !connected()) return;
        const head = new TextEncoder().encode(JSON.stringify({ ...f, reset: f.reset || pendingReset }));
        const buf = new Uint8Array(4 + head.length + jpg.byteLength);
        new DataView(buf.buffer).setUint32(0, head.length, true);
        buf.set(head, 4); buf.set(new Uint8Array(jpg), 4 + head.length);
        pendingReset = false;
        sock!.send(buf);
      }).catch(unsent);
    }, 'image/jpeg', 0.8);
  };

  /** Black, then the dream (the last two answers blended) inside the region with a soft edge, at the mix. No through, no glow. */
  const drawDream = (f: DreamFrame, w: number, h: number) => {
    lctx.globalCompositeOperation = 'source-over'; lctx.globalAlpha = 1;
    lctx.clearRect(0, 0, w, h);
    if (holding) lctx.drawImage(mover?.canvas ?? still, 0, 0, w, h);
    else {
      if (prev) lctx.drawImage(prev, 0, 0, w, h);
      lctx.globalAlpha = prev ? Math.min(1, (performance.now() - curAt) / blend) : 1;
      if (cur) lctx.drawImage(cur, 0, 0, w, h);
      lctx.globalAlpha = 1;
    }
    if (f.region) {
      const key = `${w}x${h}${f.region.join(',')}`;
      if (key !== maskKey) {
        maskKey = key;
        const [x, y, rw, rh] = f.region, edge = FEATHER * Math.min(w, h);
        mctx.clearRect(0, 0, w, h);
        mctx.filter = `blur(${edge / 2}px)`; mctx.fillStyle = '#fff';
        // An edge on the stage's border runs past it, so the blur softens only the edges inside the picture.
        const out = 2 * edge, x0 = x <= 0.001 ? -out : x * w, y0 = y <= 0.001 ? -out : y * h;
        const x1 = x + rw >= 0.999 ? w + out : (x + rw) * w, y1 = y + rh >= 0.999 ? h + out : (y + rh) * h;
        mctx.fillRect(x0, y0, x1 - x0, y1 - y0);
        mctx.filter = 'none';
      }
      lctx.globalCompositeOperation = 'destination-in'; lctx.drawImage(mask, 0, 0);
      lctx.globalCompositeOperation = 'source-over';
    }
    vctx.globalAlpha = 1; vctx.fillStyle = '#000'; vctx.fillRect(0, 0, w, h);
    vctx.globalAlpha = f.mix; vctx.drawImage(layer, 0, 0); vctx.globalAlpha = 1;
  };

  const tick = () => {
    requestAnimationFrame(tick);
    try {
      const now = performance.now(), mood = hasMood(conductor);
      if (now - since >= 1000) { fps = got * 1000 / (now - since); got = 0; since = now; }
      const f = mood ? conductor.dreamNow() : null;   // every frame, so a run's start is never missed
      const wasHolding = holding;
      holding = !!f && f.hold > 0;
      if (holding) { holdSeconds = f!.hold; spot = f!.spot; flow = f!.flow; }
      // The browser keeps only so many contexts: a mover whose context it took is made again, and seeded, on a hold frame.
      if (mover?.lost) { mover = null; moverTried = false; }
      let fresh = false;
      if (holding && !moverTried) { moverTried = true; mover = createMover(); fresh = true; }
      if (holding && (!wasHolding || fresh)) seed();
      else if (!holding && wasHolding) { mover?.reset(); moverHas = false; }
      if (holding !== wasHolding) { stctx.clearRect(0, 0, SEND_W, SEND_H); prevLuma = -1; }
      let hitJump = 0;
      if (holding) {
        // The pulse, small: it moves the picture every frame, and its brightness says whether a hit just landed.
        msctx.drawImage((f!.sight && conductor.sightCanvas()) || canvas, 0, 0, SRC_W, SRC_H);
        tctx.drawImage(msrc, 0, 0, LUMA_W, LUMA_H);
        const luma = meanLuma(tctx.getImageData(0, 0, LUMA_W, LUMA_H).data);
        hitJump = prevLuma < 0 ? 0 : luma - prevLuma; prevLuma = luma;
        const fade = cur ? Math.min(1, (now - curAt) / blend) : 0;
        if (mover) mover.render(msrc, { fade, push: f!.push, ripple: f!.ripple, reveal: f!.reveal, trace: f!.trace, dt: (now - lastTick) / 1000, time: now / 1000 });
        else {
          stctx.globalAlpha = 1; stctx.clearRect(0, 0, SEND_W, SEND_H);
          stctx.drawImage(base, 0, 0);
          stctx.globalAlpha = fade * baseAlpha;
          if (cur) stctx.drawImage(cur, 0, 0, SEND_W, SEND_H);
          stctx.globalAlpha = 1;
        }
      }
      lastTick = now;
      if (!mood) { if (ws || trying) close(); drop(); }
      else {
        if (f?.reset || (f && !!f.sight !== lastSight)) pendingReset = true;   // a new input picture: the dream starts again, as in dream.py
        lastSight = !!f?.sight;
        if (!ws && !trying && now >= retryAt) connect();
        if (connected()) {
          const key = worldsOf(conductor).join('\n');
          if (key !== warmed) { warmed = key; ws!.send(JSON.stringify({ worlds: worldsOf(conductor) })); }
        }
        if (!f) drop();
        else if (connected()) {
          if (inFlight && now - sentAt > 3000) inFlight = false;   // a sidecar that never answered must not stall the dream
          if (holding) {
            const kind = askKind({ now, lastFullAt: fullAt, hold: f.hold, hasPicture: moverHas, worldsKey: worldsKey(f.worlds), lastWorldsKey: sentWorlds,
              sight: !!f.sight, lastSight: sentSight, reset: pendingReset, hitJump, inFlight: inFlight || decoding, spot: f.spot, flow: f.flow });
            if (kind) send(f, kind);
          } else if (!inFlight) send(f);
        }
      }
      mode = screenMode({ peek: peeking, connected: connected(), framed: !!cur, dreaming: !!f });
      const first = f?.worlds.slice().sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      text = holding && mode === 'dream' ? holdStatus({ world: first, hold: holdSeconds, agoSeconds: (now - wholeAt) / 1000, webgl: !!mover,
        patching: continuous({ hold: holdSeconds, spot, flow }) })
        : screenStatus({ peek: peeking, hasMood: mood, connected: connected(), dreaming: !!f, world: first, fps: Math.round(fps), ms: Math.round(ms) });
      status.textContent = text;
      canvas.style.visibility = mode === 'pulse' ? 'visible' : 'hidden';
      if (mode === 'pulse') { view.style.display = 'none'; return; }
      const r = regionUi().pictureRect(stage, canvas), w = Math.max(1, Math.round(r.w)), h = Math.max(1, Math.round(r.h));
      Object.assign(view.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px`, display: '', mixBlendMode: 'normal' });
      for (const c of [view, layer, mask]) if (c.width !== w || c.height !== h) { c.width = w; c.height = h; maskKey = ''; }
      if (mode === 'dream' && f) drawDream(f, w, h);
      else { vctx.globalAlpha = 1; vctx.fillStyle = '#000'; vctx.fillRect(0, 0, w, h); }
    } catch { /* feedback only: never into the studio */ }
  };

  const peek = (on = !peeking) => { peeking = on; d.peekButton.setAttribute('aria-pressed', String(on)); };
  d.peekButton.addEventListener('click', () => peek());
  d.audio.addEventListener('seeked', () => { pendingReset = true; drop(); });
  requestAnimationFrame(tick);
  return { peek, state: () => ({ peek: peeking, mode, status: text, connected: connected(), holding, repaints }) };
}
