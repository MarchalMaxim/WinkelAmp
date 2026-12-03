/**
 * The dream overlay (?dream or ?dream=<port>): the stage is sent to the Python sidecar (npm run dream), which
 * dreams over it with a one-step diffusion model; the answer is drawn over the stage. Key D cycles
 * off / dream (replaces the stage) / under (dream below, the stage's lit pixels on top). Feedback while composing only:
 * it is never part of a show or a render, and nothing here throws into the studio.
 */
import { regionUi } from './region-overlay';

const SEND_W = 640, SEND_H = 360, RETRY_MS = 3000;
const MODES = ['off', 'dream', 'under'] as const;
type Mode = (typeof MODES)[number];

export interface DreamDeps {
  stage: HTMLElement;
  canvas: HTMLCanvasElement;
  audio: HTMLAudioElement;
  /** The song's drives right now (loud, hit). */
  features: () => { loud: number; hit: number };
  time: () => number;
}

/** The port from ?dream=<port>, 5177 for a bare ?dream, null when the flag is absent. */
export function dreamPort(params: URLSearchParams): number | null {
  if (!params.has('dream')) return null;
  const n = Number(params.get('dream'));
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : 5177;
}

export function mountDream(port: number, d: DreamDeps): void {
  const { stage, canvas } = d;
  const view = document.createElement('canvas');
  view.style.cssText = 'position:absolute;pointer-events:none;display:none';
  const status = document.createElement('div');
  status.style.cssText = 'position:absolute;left:8px;bottom:8px;padding:2px 6px;font:11px/1.4 monospace;color:#cbd;background:#0009;border-radius:3px;pointer-events:none';
  // Just above the canvas, so the region handles and the stage's buttons stay on top of the dream.
  canvas.after(view); stage.append(status);
  const small = document.createElement('canvas');
  small.width = SEND_W; small.height = SEND_H;
  const sctx = small.getContext('2d')!, vctx = view.getContext('2d')!;

  let mode: Mode = 'dream', ws: WebSocket | null = null, trying: WebSocket | null = null, inFlight = false, seq = 0, sentAt = 0;
  let last: ImageBitmap | null = null, ms = 0, fps = 0, got = 0, since = performance.now(), retryAt = 0;
  const connected = () => ws?.readyState === WebSocket.OPEN;

  const connect = () => {
    retryAt = performance.now() + RETRY_MS;
    try {
      const s = new WebSocket(`ws://127.0.0.1:${port}`);
      trying = s;
      s.binaryType = 'arraybuffer';
      s.onopen = () => { trying = null; ws = s; inFlight = false; s.send('{"reset":true}'); };
      s.onclose = () => { if (trying === s) trying = null; if (ws === s) { ws = null; inFlight = false; } };
      s.onerror = () => { /* onclose follows; retried quietly */ };
      s.onmessage = (e) => {
        inFlight = false;
        if (!(e.data instanceof ArrayBuffer) || !e.data.byteLength) return;
        ms = performance.now() - sentAt; got++;
        createImageBitmap(new Blob([e.data], { type: 'image/jpeg' })).then((b) => { last?.close(); last = b; }, () => { /* a bad frame is skipped */ });
      };
    } catch { /* retried */ }
  };

  const send = () => {
    sctx.drawImage(canvas, 0, 0, SEND_W, SEND_H);
    inFlight = true; sentAt = performance.now();
    const sock = ws;
    small.toBlob((blob) => {
      if (!blob || !connected()) { inFlight = false; return; }
      void blob.arrayBuffer().then((jpg) => {
        if (!connected() || sock !== ws) { inFlight = false; return; }
        const f = d.features(), buf = new ArrayBuffer(16 + jpg.byteLength), dv = new DataView(buf);
        dv.setFloat32(0, d.time(), true); dv.setFloat32(4, f.loud || 0, true); dv.setFloat32(8, f.hit || 0, true); dv.setUint32(12, seq++ >>> 0, true);
        new Uint8Array(buf, 16).set(new Uint8Array(jpg));
        sock!.send(buf);
      }).catch(() => { inFlight = false; });
    }, 'image/jpeg', 0.8);
  };

  const draw = () => {
    if (!last) return;
    const r = regionUi().pictureRect(stage, canvas), w = Math.max(1, Math.round(r.w)), h = Math.max(1, Math.round(r.h));
    Object.assign(view.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
    if (view.width !== w || view.height !== h) { view.width = w; view.height = h; }
    vctx.globalCompositeOperation = 'source-over';
    vctx.drawImage(last, 0, 0, w, h);
    if (mode === 'under') { vctx.globalCompositeOperation = 'lighten'; vctx.drawImage(canvas, 0, 0, w, h); }
  };

  const tick = () => {
    requestAnimationFrame(tick);
    try {
      const now = performance.now();
      if (now - since >= 1000) { fps = got * 1000 / (now - since); got = 0; since = now; }
      status.style.display = '';
      status.textContent = `dream ${mode} · ${connected() ? `${fps.toFixed(0)} fps · ${ms.toFixed(0)} ms` : `no sidecar on ${port} (npm run dream)`}`;
      if (!ws && !trying && now >= retryAt) connect();
      view.style.display = mode === 'off' || !last || !connected() ? 'none' : '';
      if (mode === 'off') return;
      if (connected() && !inFlight) send();
      if (!view.style.display) draw();
    } catch { /* feedback only: never into the studio */ }
  };

  const reset = () => { last?.close(); last = null; if (connected()) ws!.send('{"reset":true}'); };
  d.audio.addEventListener('seeked', reset);
  window.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() !== 'd' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.defaultPrevented) return;
    const el = document.activeElement as HTMLElement | null;
    if (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) return;
    mode = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
    e.preventDefault();
  });
  connect();
  requestAnimationFrame(tick);
}
