"""The dream sidecar for the studio: a WebSocket on 127.0.0.1 that dreams over the stage frames the page sends.

  npm run dream [-- --port 5177 --model sd-turbo --size 640x384 --worlds "a|b|c" --world-secs 6]

Binary in:  16-byte header (t, loud, hit as float32 LE, seq as uint32 LE) + a JPEG of the stage.
Binary out: a JPEG of the dream at the dream's working size.
Text in (JSON): {"reset":true}, {"worlds":[...]}, {"feel":{...}}.
The client keeps one frame in flight, so latency stays one step.
"""
import argparse, asyncio, io, json, os, re, struct, sys, time

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import websockets
from dream import Dream, FEEL, to_rgb

LOCAL = re.compile(r'^https?://(localhost|127\.0\.0\.1)(:\d+)?$')
HEAD = struct.Struct('<fffI')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=5177)
    ap.add_argument('--model', default='sd-turbo')
    ap.add_argument('--size', default='640x384')
    ap.add_argument('--worlds', default='', help='prompt worlds, separated by |')
    ap.add_argument('--world-secs', type=float, default=6.0)
    ap.add_argument('--fade', type=float, default=3.0)
    ap.add_argument('--seed', type=int, default=7)
    ap.add_argument('--quality', type=int, default=85)
    a = ap.parse_args()
    w, h = (int(v) for v in a.size.split('x'))
    print(f'loading {a.model} at {w}x{h}...', flush=True)
    worlds = [x.strip() for x in a.worlds.split('|') if x.strip()] or None
    dream = Dream(model=a.model, size=(w, h), seed=a.seed, worlds=worlds, world_secs=a.world_secs, fade=a.fade)
    dream.step(np.zeros((360, 640, 3), np.uint8), 0.0)   # warm the kernels before the first client waits on them
    dream.reset()
    lock = asyncio.Lock()   # one GPU, one dream: clients take turns
    stats = {'n': 0, 'ms': 0.0, 't0': time.time()}

    def run(frame, t, loud, hit):
        t0 = time.perf_counter()
        rgb = to_rgb(dream.step(frame, t, loud, hit), w, h)
        buf = io.BytesIO()
        Image.fromarray(rgb).save(buf, 'JPEG', quality=a.quality)
        return buf.getvalue(), (time.perf_counter() - t0) * 1000

    async def handler(ws):
        origin = ws.request.headers.get('Origin')
        if origin and not LOCAL.match(origin):
            await ws.close(1008, 'local pages only')
            return
        print('client connected', flush=True)
        loop = asyncio.get_running_loop()
        try:
            async for msg in ws:
                if isinstance(msg, str):
                    try:
                        c = json.loads(msg)
                        async with lock:   # never under a step running in the executor thread
                            if c.get('reset'): dream.reset()
                            if isinstance(c.get('worlds'), list) and c['worlds']: dream.set_worlds([str(x) for x in c['worlds']])
                            if isinstance(c.get('feel'), dict): dream.feel.update({k: float(v) for k, v in c['feel'].items() if k in FEEL})
                    except (ValueError, TypeError, AttributeError) as e:
                        print('bad control message:', e, flush=True)
                    continue
                if len(msg) <= HEAD.size: continue
                t, loud, hit, _seq = HEAD.unpack_from(msg)
                try:
                    frame = np.asarray(Image.open(io.BytesIO(msg[HEAD.size:])).convert('RGB'))
                except Exception as e:
                    print('bad frame:', e, flush=True)
                    await ws.send(b'')   # an empty answer keeps the client's one-in-flight rule moving
                    continue
                try:
                    async with lock:
                        out, ms = await loop.run_in_executor(None, run, frame, t, min(1, max(0, loud)), min(1, max(0, hit)))
                except Exception as e:   # a failed step answers empty, as a bad frame does, and the dream goes on
                    print('step failed:', e, flush=True)
                    await ws.send(b'')
                    continue
                await ws.send(out)
                stats['n'] += 1; stats['ms'] += ms
                if time.time() - stats['t0'] >= 3:
                    dt = time.time() - stats['t0']
                    print(f"{stats['n'] / dt:.1f} fps, step {stats['ms'] / stats['n']:.1f} ms", flush=True)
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
