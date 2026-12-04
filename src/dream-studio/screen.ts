/**
 * The dream studio's screen: only the dream, over black. The stage canvas keeps drawing the pulse out of sight (hidden,
 * so the dream can still be made from it); an opaque black view lies over it and the dream is drawn on that at its mix,
 * kept inside the mood's region. Black means: no mood yet, between moods, no sidecar, or no answer yet. P peeks at the pulse.
 * The wire protocol is src/studio/ui/dream.ts's (u32 head length | JSON DreamFrame | JPEG), copied so that file stays as it is.
 * A mood tied to some pulse clips (its `sees`) sends the sight picture, only those clips on black, instead of the stage;
 * the dream is still shown alone over black: no lighten glow, no stage under it.
 */
import { DREAM } from '../studio/show/show';
import type { DreamFrame } from '../studio/show/dream';
import type { Conductor } from '../studio/show/conductor';
import { regionUi } from '../studio/ui/region-overlay';
import { blendMs, screenMode, screenStatus, type ScreenMode } from './screen-logic';

const SEND_W = 640, SEND_H = 360, RETRY_MS = 3000, FEATHER = 0.06;

export interface ScreenDeps {
  stage: HTMLElement;
  canvas: HTMLCanvasElement;
  audio: HTMLAudioElement;
  conductor: Conductor;
  peekButton: HTMLElement;
}

export interface Screen {
  peek(on?: boolean): void;
  state(): { peek: boolean; mode: ScreenMode; status: string; connected: boolean };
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

  let ws: WebSocket | null = null, trying: WebSocket | null = null, inFlight = false, retryAt = 0, sentAt = 0;
  let pendingReset = true, lastSight = false, warmed = '', maskKey = '', peeking = false, mode: ScreenMode = 'black', text = '';
  let cur: ImageBitmap | null = null, prev: ImageBitmap | null = null, curAt = 0, blend = 80;
  let ms = 0, fps = 0, got = 0, since = performance.now();
  const connected = () => ws?.readyState === WebSocket.OPEN;
  const drop = () => { cur?.close(); prev?.close(); cur = prev = null; };

  const close = () => {
    for (const s of [ws, trying]) { try { s?.close(); } catch { /* gone */ } }
    ws = trying = null; inFlight = false; warmed = '';
  };

  const connect = () => {
    retryAt = performance.now() + RETRY_MS;
    try {
      const s = new WebSocket(`ws://127.0.0.1:${port}`);
      trying = s;
      s.binaryType = 'arraybuffer';
      s.onopen = () => { if (trying === s) trying = null; ws = s; inFlight = false; pendingReset = true; };
      s.onclose = () => { if (trying === s) trying = null; if (ws === s) { ws = null; inFlight = false; } };
      s.onerror = () => { /* onclose follows; retried quietly */ };
      s.onmessage = (e) => {
        if (s !== ws) return;
        inFlight = false;
        if (!(e.data instanceof ArrayBuffer) || !e.data.byteLength) return;
        ms = performance.now() - sentAt; got++;
        createImageBitmap(new Blob([e.data], { type: 'image/jpeg' })).then((b) => {
          const now = performance.now();
          prev?.close(); prev = cur; cur = b;
          blend = prev ? blendMs(now - curAt) : blendMs(0);
          curAt = now;
        }, () => { /* a bad frame is skipped */ });
      };
    } catch { /* retried */ }
  };

  const send = (f: DreamFrame) => {
    const sock = ws;
    sctx.drawImage((f.sight && conductor.sightCanvas()) || canvas, 0, 0, SEND_W, SEND_H);   // a tied mood dreams from the seen clips alone
    inFlight = true; sentAt = performance.now();
    small.toBlob((blob) => {
      if (!blob || sock !== ws || !connected()) { if (sock === ws) inFlight = false; return; }
      void blob.arrayBuffer().then((jpg) => {
        if (sock !== ws || !connected()) return;
        const head = new TextEncoder().encode(JSON.stringify({ ...f, reset: f.reset || pendingReset }));
        const buf = new Uint8Array(4 + head.length + jpg.byteLength);
        new DataView(buf.buffer).setUint32(0, head.length, true);
        buf.set(head, 4); buf.set(new Uint8Array(jpg), 4 + head.length);
        pendingReset = false;
        sock!.send(buf);
      }).catch(() => { if (sock === ws) inFlight = false; });
    }, 'image/jpeg', 0.8);
  };

  /** Black, then the dream (the last two answers blended) inside the region with a soft edge, at the mix. No through, no glow. */
  const drawDream = (f: DreamFrame, w: number, h: number) => {
    lctx.globalCompositeOperation = 'source-over'; lctx.globalAlpha = 1;
    lctx.clearRect(0, 0, w, h);
    if (prev) lctx.drawImage(prev, 0, 0, w, h);
    lctx.globalAlpha = prev ? Math.min(1, (performance.now() - curAt) / blend) : 1;
    if (cur) lctx.drawImage(cur, 0, 0, w, h);
    lctx.globalAlpha = 1;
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
          if (!inFlight) send(f);
        }
      }
      mode = screenMode({ peek: peeking, connected: connected(), framed: !!cur, dreaming: !!f });
      const first = f?.worlds.slice().sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      text = screenStatus({ peek: peeking, hasMood: mood, connected: connected(), dreaming: !!f, world: first, fps: Math.round(fps), ms: Math.round(ms) });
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
  return { peek, state: () => ({ peek: peeking, mode, status: text, connected: connected() }) };
}
