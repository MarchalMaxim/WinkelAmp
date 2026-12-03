/**
 * The dream, live: while the show has a dream clip, each frame the stage goes to the Python sidecar (npm run dream) with
 * what the Conductor says the dream is (its worlds, how far, where); the sidecar's one-step diffusion model answers with a
 * picture, and the page lays it over the stage inside the clip's region, mix deep. Key D switches it off and on (A/B).
 * Feedback while composing only: it is never part of a show, and nothing here throws into the studio.
 * A dream clip with `sees` sends the sight picture (the seen clips on black) instead of the stage and glows over it (lighten).
 * Wire: page → sidecar, a binary message `u32 N | N bytes of JSON (a DreamFrame) | JPEG of the stage`, or the text
 * {"worlds":[…]} to embed worlds ahead; sidecar → page, one JPEG of the dream of the whole stage, or nothing (skip).
 */
import { DREAM } from '../show/show';
import type { DreamFrame } from '../show/dream';
import type { Conductor } from '../show/conductor';
import { regionUi } from './region-overlay';

const SEND_W = 640, SEND_H = 360, RETRY_MS = 3000, FEATHER = 0.06, MIN_BLEND_MS = 30, MAX_BLEND_MS = 400;

export interface DreamDeps {
  stage: HTMLElement;
  canvas: HTMLCanvasElement;
  audio: HTMLAudioElement;
  conductor: Conductor;
}

/** The sidecar's port: ?dream=<port>, else 5177. */
export function dreamPort(params: URLSearchParams): number {
  const n = Number(params.get('dream'));
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : 5177;
}

const hasDream = (c: Conductor): boolean => c.current.clips.some((x) => x.widget === DREAM && !!x.world?.trim());
const worldsOf = (c: Conductor): string[] => [...new Set(c.current.clips.filter((x) => x.widget === DREAM && x.world?.trim()).map((x) => x.world!.trim()))];

export function mountDream(port: number, d: DreamDeps): void {
  const { stage, canvas, conductor } = d;
  const view = document.createElement('canvas');
  view.style.cssText = 'position:absolute;pointer-events:none;display:none';
  const status = document.createElement('div');
  status.style.cssText = 'position:absolute;left:8px;bottom:8px;padding:2px 6px;font:11px/1.4 monospace;color:#cbd;background:#0009;border-radius:3px;pointer-events:none;display:none';
  // Just above the canvas, so the region handles and the stage's buttons stay on top of the dream.
  canvas.after(view); stage.append(status);
  const small = document.createElement('canvas');
  small.width = SEND_W; small.height = SEND_H;
  const sctx = small.getContext('2d')!, vctx = view.getContext('2d')!;
  const layer = document.createElement('canvas'), lctx = layer.getContext('2d')!;
  const mask = document.createElement('canvas'), mctx = mask.getContext('2d')!;

  let on = true, ws: WebSocket | null = null, trying: WebSocket | null = null, inFlight = false, retryAt = 0, sentAt = 0;
  let pendingReset = true, warmed = '', maskKey = '';
  let cur: ImageBitmap | null = null, prev: ImageBitmap | null = null, curAt = 0, blendMs = 100;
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
          blendMs = prev ? Math.min(MAX_BLEND_MS, Math.max(MIN_BLEND_MS, now - curAt)) : MIN_BLEND_MS;
          curAt = now;
        }, () => { /* a bad frame is skipped */ });
      };
    } catch { /* retried */ }
  };

  const send = (f: DreamFrame) => {
    const sock = ws;
    sctx.drawImage((f.sight && conductor.sightCanvas()) || canvas, 0, 0, SEND_W, SEND_H);   // a sight frame dreams from the seen clips alone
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

  /** The dream over the stage: opaque dream (the last two answers blended), the stage's lit pixels on top by `through`,
      kept inside the region with a soft edge, then laid over the stage at `mix`. */
  const draw = (f: DreamFrame) => {
    if (!cur) { view.style.display = 'none'; return; }
    const r = regionUi().pictureRect(stage, canvas), w = Math.max(1, Math.round(r.w)), h = Math.max(1, Math.round(r.h));
    Object.assign(view.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px`, display: '' });
    for (const c of [view, layer, mask]) if (c.width !== w || c.height !== h) { c.width = w; c.height = h; maskKey = ''; }
    lctx.globalCompositeOperation = 'source-over'; lctx.globalAlpha = 1;
    if (prev) lctx.drawImage(prev, 0, 0, w, h);
    lctx.globalAlpha = prev ? Math.min(1, (performance.now() - curAt) / blendMs) : 1;
    lctx.drawImage(cur, 0, 0, w, h);
    lctx.globalAlpha = f.through; lctx.globalCompositeOperation = 'lighten';
    if (f.through > 0 && !f.sight) lctx.drawImage(canvas, 0, 0, w, h);
    lctx.globalAlpha = 1; lctx.globalCompositeOperation = 'source-over';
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
    // A sight dream is a glow, stage + mix × (max(stage, dream) − stage): CSS 'lighten' at the layer's alpha is exactly that.
    view.style.mixBlendMode = f.sight ? 'lighten' : 'normal';
    vctx.clearRect(0, 0, w, h);
    vctx.globalAlpha = f.mix; vctx.drawImage(layer, 0, 0); vctx.globalAlpha = 1;
  };

  const tick = () => {
    requestAnimationFrame(tick);
    try {
      const now = performance.now();
      if (!hasDream(conductor)) { if (ws || trying) close(); drop(); view.style.display = 'none'; status.style.display = 'none'; return; }
      if (now - since >= 1000) { fps = got * 1000 / (now - since); got = 0; since = now; }
      const f = on ? conductor.dreamNow() : null;   // every frame, so a run's start is never missed
      if (f?.reset) pendingReset = true;
      status.style.display = '';
      const first = f?.worlds.slice().sort((a, b) => b[1] - a[1])[0]?.[0].split(/\s+/).slice(0, 4).join(' ') ?? '';
      status.textContent = !on ? 'dream off (D)' : !connected() ? 'no sidecar: npm run dream' : `dream · ${first || 'resting'} · ${fps.toFixed(0)} fps · ${ms.toFixed(0)} ms`;
      if (!ws && !trying && now >= retryAt) connect();
      if (connected()) {
        const key = worldsOf(conductor).join('\n');
        if (key !== warmed) { warmed = key; ws!.send(JSON.stringify({ worlds: worldsOf(conductor) })); }
      }
      if (!f) { drop(); view.style.display = 'none'; return; }
      if (!connected()) { view.style.display = 'none'; return; }
      if (inFlight && now - sentAt > 3000) inFlight = false;   // a sidecar that never answered must not stall the dream
      if (!inFlight) send(f);
      draw(f);
    } catch { /* feedback only: never into the studio */ }
  };

  d.audio.addEventListener('seeked', () => { pendingReset = true; drop(); });
  window.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() !== 'd' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.defaultPrevented) return;
    const el = document.activeElement as HTMLElement | null;
    const typing = el && (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT'
      || (el.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button'].includes((el as HTMLInputElement).type)));
    if (typing) return;   // a knob just dragged keeps the focus: D still compares
    if (!hasDream(conductor)) return;
    on = !on; pendingReset = true; drop();
    e.preventDefault();
  });
  requestAnimationFrame(tick);
}
