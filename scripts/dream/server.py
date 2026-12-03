"""The dream sidecar for the studio: a WebSocket on 127.0.0.1 that dreams over the stage frames the page sends.

  npm run dream [-- --port 5177 --model sd-turbo --size 640x384]

Binary in:  u32 LE length, that many bytes of JSON (a DreamFrame, see src/studio/show/dream.ts), then a JPEG of the
            stage. DreamFrame: {t, worlds: [[text, weight], ...], mix, strength, keep, rate, drift, through, reset,
            region}. The sidecar reads worlds, strength, keep, rate, drift and reset; the page composites the rest.
Binary out: a JPEG of the dream for the whole stage at the dream's working size; empty means skip this frame.
Text in:    {"worlds": [...]} embeds those worlds ahead of their first frame.
The client keeps one frame in flight, so latency stays one step. Rates follow the wall clock between frames, so a
paused stage still settles into a world typed while paused.
"""
import argparse, asyncio, io, json, os, re, struct, sys, time

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import websockets
from dream import Dream, DEFAULT_WORLDS, to_rgb

LOCAL = re.compile(r'^https?://(localhost|127\.0\.0\.1)(:\d+)?$')
LEN = struct.Struct('<I')
# The DreamFrame fields the sidecar uses, with the range it accepts.
FEEL_RANGE = {'strength': (0.05, 0.95), 'keep': (0.0, 0.8), 'rate': (0.0, 1.0), 'drift': (0.0, 3.0)}


def worlds_of(f):
    out = []
    for item in f.get('worlds') or []:
        if isinstance(item, (list, tuple)) and len(item) == 2 and isinstance(item[0], str):
            try:
                out.append((item[0][:400], float(item[1])))
            except (TypeError, ValueError):
                pass
    return out


def feel_of(f):
    out = {}
    for k, (lo, hi) in FEEL_RANGE.items():
        v = f.get(k)
        if isinstance(v, (int, float)) and np.isfinite(v):
            out[k] = min(hi, max(lo, float(v)))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=5177)
    ap.add_argument('--model', default='sd-turbo')
    ap.add_argument('--size', default='640x384')
    ap.add_argument('--seed', type=int, default=7)
    ap.add_argument('--quality', type=int, default=85)
    a = ap.parse_args()
    w, h = (int(v) for v in a.size.split('x'))
    print(f'loading {a.model} at {w}x{h}...', flush=True)
    dream = Dream(model=a.model, size=(w, h), seed=a.seed)
    dream.step(np.zeros((360, 640, 3), np.uint8), [(DEFAULT_WORLDS[0], 1.0)])   # warm the kernels before a client waits
    dream.reset()
    lock = asyncio.Lock()   # one GPU, one dream: clients take turns
    stats = {'n': 0, 'ms': 0.0, 't0': time.time(), 'world': ''}
    clock = {'at': None}

    def run(frame, f):
        t0 = time.perf_counter()
        if f.get('reset') or clock['at'] is None:
            dream.reset()
            dt = 1 / 30
        else:
            dt = t0 - clock['at']
        clock['at'] = t0
        worlds = worlds_of(f)
        if worlds:
            stats['world'] = max(worlds, key=lambda x: x[1])[0]
        rgb = to_rgb(dream.step(frame, worlds, dt, **feel_of(f)), w, h)
        buf = io.BytesIO()
        Image.fromarray(rgb).save(buf, 'JPEG', quality=a.quality)
        return buf.getvalue(), (time.perf_counter() - t0) * 1000

    def warm(worlds):
        for x in worlds:
            dream.embed(x)

    async def handler(ws):
        origin = ws.request.headers.get('Origin')
        if origin and not LOCAL.match(origin):
            await ws.close(1008, 'local pages only')
            return
        print('client connected', flush=True)
        clock['at'] = None   # a new page starts a new dream
        loop = asyncio.get_running_loop()
        try:
            async for msg in ws:
                if isinstance(msg, str):
                    try:
                        c = json.loads(msg)
                        if isinstance(c, dict) and isinstance(c.get('worlds'), list):
                            async with lock:   # never under a step running in the executor thread
                                await loop.run_in_executor(None, warm, [str(x)[:400] for x in c['worlds'] if x])
                    except (ValueError, TypeError) as e:
                        print('bad control message:', e, flush=True)
                    continue
                try:
                    (n,) = LEN.unpack_from(msg)
                    f = json.loads(msg[LEN.size:LEN.size + n].decode('utf-8'))
                    if not isinstance(f, dict):
                        raise ValueError('the header is not an object')
                    frame = np.asarray(Image.open(io.BytesIO(msg[LEN.size + n:])).convert('RGB'))
                except Exception as e:
                    print('bad frame:', e, flush=True)
                    await ws.send(b'')   # an empty answer keeps the client's one-in-flight rule moving
                    continue
                try:
                    async with lock:
                        out, ms = await loop.run_in_executor(None, run, frame, f)
                except Exception as e:   # a failed step answers empty, as a bad frame does, and the dream goes on
                    print('step failed:', e, flush=True)
                    await ws.send(b'')
                    continue
                await ws.send(out)
                stats['n'] += 1; stats['ms'] += ms
                if time.time() - stats['t0'] >= 3:
                    dt = time.time() - stats['t0']
                    print(f"{stats['n'] / dt:.1f} fps, step {stats['ms'] / stats['n']:.1f} ms, {stats['world'][:50]}",
                          flush=True)
                    stats.update(n=0, ms=0.0, t0=time.time())
        except websockets.ConnectionClosed:
            pass
        print('client left', flush=True)

    async def serve():
        async with websockets.serve(handler, '127.0.0.1', a.port, max_size=8 << 20):
            print(f'dream server on ws://127.0.0.1:{a.port}', flush=True)
            await asyncio.Future()

    try:
        asyncio.run(serve())
    except OSError as e:
        sys.exit(f'port {a.port} is not free ({e}); pass --port')
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
