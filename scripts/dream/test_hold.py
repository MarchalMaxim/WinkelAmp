"""Hold-and-move in dream.py against the live screen's code (src/dream-studio/move.ts, move-logic.ts, screen.ts).

  ~/.venvs/wa-dream/Scripts/python scripts/dream/test_hold.py [-v]      (or python -m pytest scripts/dream/test_hold.py)

Needs the dream venv (torch); the GPU tests skip without CUDA, the parity tests without node, esbuild, playwright or a
system Chrome (they run the TypeScript itself through scripts/dream/hold-parity.mjs: move-logic.ts in node, move.ts in a
headless system Chrome); any other failure of that helper fails them. No model is loaded: the screen's tests dream with a stub.
"""
import json, math, os, random, re, shutil, subprocess, sys, tempfile, unittest, base64

sys.dont_write_bytecode = True   # no __pycache__ left in scripts/dream
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)

import numpy as np
import torch

import dream as D

CUDA = torch.cuda.is_available()
NODE = shutil.which('node')


def ts_constants(rel):
    """Every `NAME = number` in a TypeScript file (`export const A = 1, B = 2;` included)."""
    with open(os.path.join(ROOT, rel), encoding='utf-8') as fh:
        src = fh.read()
    return {k: float(v) for k, v in re.findall(r'\b([A-Z][A-Z0-9_]*)\s*=\s*(-?[0-9]+(?:\.[0-9]+)?)\b', src)}


SKIP_EXIT = 3   # hold-parity.mjs exits so when a tool it needs is missing (esbuild, playwright, a system Chrome)


def helper(cmd, stdin=None, timeout=300):
    """Run a helper, give its stdout. A missing tool skips the test; any other failure fails it with the helper's stderr."""
    try:
        r = subprocess.run(cmd, input=stdin, cwd=ROOT, capture_output=True, text=True, encoding='utf-8', timeout=timeout)
    except FileNotFoundError as e:
        raise unittest.SkipTest(f'cannot run {cmd[0]}: {e}')
    err = (r.stderr or '').strip()
    if r.returncode == SKIP_EXIT:
        raise unittest.SkipTest(err.splitlines()[-1] if err else 'a tool the helper needs is missing')
    if r.returncode:
        lines = err.splitlines()   # node puts the message first and the stack after it: keep both ends
        lines = lines if len(lines) <= 24 else lines[:12] + ['...'] + lines[-8:]
        raise AssertionError(f'{" ".join(map(os.path.basename, cmd[:3]))} exited {r.returncode}:\n' + '\n'.join(lines))
    return r.stdout


def parity(mode, *args, stdin=None):
    return helper([NODE, os.path.join(HERE, 'hold-parity.mjs'), mode, *args], stdin=stdin)


class Constants(unittest.TestCase):
    """A constant tuned on one side must be tuned on the other: each Python one names the file it comes from."""

    def test_same_values_as_the_typescript(self):
        names = {
            'src/dream-studio/move-logic.ts': ['HIT_JUMP', 'MIN_GAP_MS', 'MIN_FADE_MS', 'MAX_FADE_MS'],
            'src/dream-studio/move.ts': ['SRC_W', 'SRC_H', 'PUSH_AMOUNT', 'RIPPLE_AMOUNT', 'RIPPLE_FREQ', 'RIPPLE_SPEED',
                                         'RIPPLE_EDGE', 'GRADIENT_TEXELS', 'GRADIENT_STEPS', 'CLOAK_FLOOR', 'CLOAK_LIGHT',
                                         'FLASH', 'MAX_DT'],
            'src/dream-studio/screen.ts': ['GROW_FROM', 'LUMA_W', 'LUMA_H'],
            'src/dream-studio/screen-logic.ts': ['MIN_BLEND_MS', 'MAX_BLEND_MS'],
        }
        for rel, keys in names.items():
            ts = ts_constants(rel)
            for k in keys:
                with self.subTest(constant=k, file=rel):
                    self.assertIn(k, ts, f'{k} is no longer in {rel}')
                    self.assertEqual(float(getattr(D, k)), ts[k], f'{k}: dream.py has {getattr(D, k)}, {rel} has {ts[k]}')

    def test_every_move_ts_constant_is_ported(self):
        ts = ts_constants('src/dream-studio/move.ts')
        missing = [k for k in ts if k not in ('OUT_W', 'OUT_H') and not hasattr(D, k)]   # OUT_*: the live canvas size only
        self.assertEqual(missing, [], 'move.ts has constants dream.py does not port')


class Logic(unittest.TestCase):
    """Pure parts, by hand."""

    def ask(self, **o):
        base = dict(now=10_000, last_sent_at=9_000, hold=3, has_picture=True, worlds_key='a', last_worlds_key='a',
                    sight=False, last_sight=False, reset=False, hit_jump=0.0)
        base.update(o)
        return D.should_repaint(**base)

    def test_should_repaint(self):
        self.assertFalse(self.ask())
        self.assertFalse(self.ask(in_flight=True, reset=True, has_picture=False, hold=0))
        for o in ({'has_picture': False}, {'reset': True}, {'worlds_key': 'b'}, {'sight': True}):
            self.assertTrue(self.ask(**o), o)
        self.assertFalse(self.ask(last_sent_at=7_001))
        self.assertTrue(self.ask(last_sent_at=7_000))
        self.assertTrue(self.ask(hit_jump=D.HIT_JUMP + 0.01, last_sent_at=10_000 - D.MIN_GAP_MS))
        self.assertFalse(self.ask(hit_jump=D.HIT_JUMP + 0.01, last_sent_at=10_000 - D.MIN_GAP_MS + 1))
        self.assertFalse(self.ask(hit_jump=D.HIT_JUMP, last_sent_at=8_000))

    def test_worlds_key_fade_decay(self):
        self.assertEqual(D.worlds_key([['ink', 0.9], ['amber', 0.1]]), D.worlds_key([['amber', 0.5], ['ink', 0.5]]))
        self.assertNotEqual(D.worlds_key([['ink', 1]]), D.worlds_key([['ink', 0.95], ['amber', 0.05]]))
        self.assertEqual(D.worlds_key([]), '')
        self.assertEqual((D.fade_ms(0.1), D.fade_ms(2), D.fade_ms(8)), (150, 1000, 1200))
        self.assertAlmostEqual(D.decay(1, 1), math.exp(-1), places=12)
        self.assertLess(D.decay(0.1, 0.2), D.decay(0.1, 2))

    def test_hold_knobs(self):
        self.assertEqual(D.hold_knobs({}), {'hold': 0.0, 'push': 0.0, 'ripple': 0.0, 'reveal': 0.0, 'trace': 1.0})
        self.assertEqual(D.hold_knobs({'hold': 3, 'push': 0.5, 'trace': None, 'reveal': True})['hold'], 3.0)
        self.assertEqual(D.hold_knobs({'hold': float('nan'), 'trace': 'x'}), D.hold_knobs({}))


class Helper(unittest.TestCase):
    """How a helper's exit reads: SKIP_EXIT skips (a missing tool), another failure fails with its stderr, 0 gives stdout."""

    def run_py(self, code):
        return helper([sys.executable, '-c', code], timeout=60)

    def test_exits(self):
        self.assertEqual(self.run_py('print("ok", end="")'), 'ok')
        with self.assertRaises(unittest.SkipTest) as c:
            self.run_py(f'import sys; sys.stderr.write("no system Chrome for playwright to launch: x"); sys.exit({SKIP_EXIT})')
        self.assertIn('no system Chrome', str(c.exception))
        with self.assertRaises(AssertionError) as c:
            self.run_py('raise ValueError("a real failure")')
        self.assertIn('a real failure', str(c.exception))
        with self.assertRaises(unittest.SkipTest):
            helper([os.path.join(ROOT, 'no-such-program-here.exe')])


@unittest.skipUnless(NODE, 'needs node to run the TypeScript')
class LogicParity(unittest.TestCase):
    """The same inputs through move-logic.ts and screen-logic.ts (in node) and through dream.py: the same decisions."""

    def test_same_answers(self):
        rnd = random.Random(7)
        worlds = ['ink', 'amber', 'Ash', 'ash', 'é', 'z', '\U0001F525 fire', 'Ａ wide', 'a b', 'a', '']
        repaint = []
        for _ in range(3000):
            hold = rnd.choice([0.25, 0.5, 1, 1.5, 3, 8, rnd.uniform(0, 8)])
            now = rnd.uniform(0, 60_000)
            since = rnd.choice([hold * 1000, hold * 1000 - 1e-9, D.MIN_GAP_MS, D.MIN_GAP_MS - 1, rnd.uniform(0, 9000)])
            repaint.append({'now': now, 'lastSentAt': now - since, 'hold': hold, 'hasPicture': rnd.random() < 0.9,
                            'worldsKey': rnd.choice(['a', 'b']), 'lastWorldsKey': rnd.choice(['a', 'a', 'b']),
                            'sight': rnd.random() < 0.1, 'lastSight': rnd.random() < 0.1, 'reset': rnd.random() < 0.1,
                            'hitJump': rnd.choice([D.HIT_JUMP, D.HIT_JUMP + 1e-9, -0.2, rnd.uniform(-0.1, 0.3)]),
                            'inFlight': rnd.random() < 0.05})
        sets = [[[w, rnd.random()] for w in rnd.sample(worlds, rnd.randint(0, 5))] for _ in range(300)]
        fades = [0, 0.1, 0.3, 0.30000001, 2, 2.4, 8, -1] + [rnd.uniform(0, 9) for _ in range(100)]
        blends = [0, 29.9, 30, 55.5, 80, 81, -5] + [rnd.uniform(0, 200) for _ in range(100)]
        decays = [[0, 1], [1, 1], [0.5, 2], [0.1, 0], [0.033, 1e-4]] + [[rnd.uniform(0, 0.2), rnd.uniform(0, 4)] for _ in range(100)]
        lumas = [[], [0, 0, 0, 255], [255, 255, 255, 255]] + [[rnd.randrange(256) for _ in range(4 * rnd.randint(1, 600))] for _ in range(50)]
        got = json.loads(parity('logic', stdin=json.dumps({'repaint': repaint, 'worlds': sets, 'fade': fades, 'blend': blends,
                                                           'decay': decays, 'luma': lumas})))
        mine = [D.should_repaint(o['now'], o['lastSentAt'], o['hold'], o['hasPicture'], o['worldsKey'], o['lastWorldsKey'],
                                 o['sight'], o['lastSight'], o['reset'], o['hitJump'], o['inFlight']) for o in repaint]
        self.assertEqual(mine, got['repaint'])
        self.assertIn(True, mine)
        self.assertIn(False, mine)
        self.assertEqual([D.worlds_key(w) for w in sets], got['worlds'])
        self.assertEqual([D.fade_ms(h) for h in fades], got['fade'])
        self.assertEqual([D.blend_ms(x) for x in blends], got['blend'])
        for (dt, tr), ts in zip(decays, got['decay']):
            self.assertAlmostEqual(D.decay(dt, tr), ts, delta=1e-12 * max(1.0, abs(ts)))
        for b, ts in zip(lumas, got['luma']):
            n = len(b) // 4
            mine_l = D.mean_luma(torch.tensor(b, dtype=torch.float64).view(n, 4)[:, :3].T.reshape(1, 3, 1, n) / 255) if n else 0.0
            self.assertAlmostEqual(mine_l, ts, places=9)


def picture_bytes(w, h, seed):
    """A picture with edges and texture, RGBA uint8."""
    r = np.random.default_rng(seed)
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    c = np.stack([0.5 + 0.5 * np.sin(x / (9 + seed) + y / 23), 0.5 + 0.5 * np.cos(y / (7 + seed) - x / 31),
                  ((x // 40 + y // 40) % 2) * 0.7 + 0.15], -1)
    c = np.clip(c + r.normal(0, 0.05, c.shape), 0, 1)
    return np.concatenate([np.round(c * 255).astype(np.uint8), np.full((h, w, 1), 255, np.uint8)], -1)


def pulse_bytes(k):
    """Pulse frame k (SRC_W x SRC_H RGBA): discs that light and go, a soft bar."""
    h, w = D.SRC_H, D.SRC_W
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    c = np.zeros((h, w, 3), np.float32)
    if k in (1, 2):
        c += ((x - 100) ** 2 + (y - 70) ** 2 < 22 ** 2)[..., None] * np.array([1.0, 0.9, 0.7])
    if k in (5,):
        c += ((x - 230) ** 2 + (y - 110) ** 2 < 14 ** 2)[..., None] * np.array([0.6, 0.8, 1.0])
    if k >= 7:
        c += (np.exp(-((y - 140) / 6) ** 2) * (x > 40) * (x < 280))[..., None] * 0.9
    c = np.clip(c, 0, 1)
    return np.concatenate([np.round(c * 255).astype(np.uint8), np.full((h, w, 1), 255, np.uint8)], -1)


@unittest.skipUnless(CUDA, 'needs CUDA')
class MoverByHand(unittest.TestCase):
    def test_no_trace_no_move(self):
        m = D.Mover(64, 36)
        pic = torch.rand(1, 3, 36, 64, device=D.DEV)
        m.set_picture(pic, 1)
        bare, shown = m.render(torch.zeros(1, 3, D.SRC_H, D.SRC_W, device=D.DEV), 1, 1, 1, 0, 1, 1 / 30, 5)
        self.assertLess(float((bare - pic).abs().max()), 1e-3)
        self.assertLess(float((shown - pic).abs().max()), 1e-3)

    def test_a_hit_bulges_lights_and_fades(self):
        m = D.Mover(320, 180)
        y, x = torch.meshgrid(torch.arange(180, device=D.DEV), torch.arange(320, device=D.DEV), indexing='ij')
        pic = ((x // 8) % 2).float().expand(1, 3, 180, 320).contiguous()   # stripes, so a move shows
        m.set_picture(pic, 1)
        hit = (((x - 160) ** 2 + (y - 90) ** 2) < 20 ** 2).float().expand(1, 3, 180, 320).contiguous()
        bare, shown = m.render(hit, 1, 1, 0, 1, 1, 1 / 30, 0)
        self.assertGreater(float((bare - pic).abs().mean()), 1e-3, 'a hit with push 1 moves the picture')
        self.assertLess(float(shown[..., 0:20, 0:20].max()), D.CLOAK_FLOOR + 1e-4, 'reveal 1 keeps the unlit picture dark')
        self.assertGreater(float(shown[..., 85:95, 155:165].max()), 0.9, 'and lights it where the hit is')
        trace0 = float(m.trace[0, 0, 90, 160])
        black = torch.zeros(1, 3, D.SRC_H, D.SRC_W, device=D.DEV)
        for _ in range(30):
            m.render(black, 1, 1, 0, 1, 1, 1 / 30, 0)
        self.assertAlmostEqual(float(m.trace[0, 0, 90, 160]), trace0 * math.exp(-1), places=4)
        self.assertAlmostEqual(float(m.trace[0, 1, 90, 160]), trace0, places=5, msg='the held peak stays while the mark fades')

    def test_freeze(self):
        m = D.Mover(8, 4)
        a, b, c = (torch.full((1, 3, 4, 8), v, device=D.DEV) for v in (0.2, 0.6, 1.0))
        m.set_picture(a, 0)          # black stays on screen, a fades in
        self.assertEqual(float(m.prev.max()), 0)
        m.set_picture(b, 0.5)        # cut short half way: a half on screen is frozen
        self.assertAlmostEqual(float(m.prev.mean()), 0.1, places=6)
        m.set_picture(c, 2)          # a fade past its end counts as done
        self.assertAlmostEqual(float(m.prev.mean()), 0.6, places=6)


@unittest.skipUnless(CUDA and NODE, 'needs CUDA and node (Chrome runs move.ts)')
class MoverParity(unittest.TestCase):
    """move.ts itself in a headless Chrome and the torch Mover, the same pictures, pulses and steps: the same frames."""

    def test_same_frames_as_move_ts(self):
        W, H = 640, 360   # move.ts OUT_W x OUT_H; pictures this size too, so its freeze is texel for texel
        pics = {'A': picture_bytes(W, H, 1), 'B': picture_bytes(W, H, 2)}
        pulses = [pulse_bytes(k) for k in range(12)]
        p = lambda k, fade, **o: {'fade': fade, 'push': o.get('push', 0.8), 'ripple': o.get('ripple', 0.6),
                                  'reveal': o.get('reveal', 0.4), 'trace': o.get('trace', 1.0), 'dt': 1 / 30, 'time': 12.3 + k / 30}
        steps = [{'op': 'set', 'pic': 'A', 'fade': 0}]
        steps += [{'op': 'render', 'pulse': k, 'params': p(k, min(1, k / 3)), 'bare': k == 2} for k in range(5)]
        steps += [{'op': 'set', 'pic': 'B', 'fade': 0.37}]
        steps += [{'op': 'render', 'pulse': k, 'params': p(k, (k - 4) / 6, push=1, ripple=1, reveal=1, trace=0.5), 'bare': k == 9}
                  for k in range(5, 12)]
        steps += [{'op': 'reset'}, {'op': 'set', 'pic': 'B', 'fade': 0.5},
                  {'op': 'render', 'pulse': 11, 'params': p(12, 0.25, push=0, ripple=0, reveal=0), 'bare': True}]
        enc = lambda a: base64.b64encode(np.ascontiguousarray(a).tobytes()).decode()
        tmp = tempfile.mkdtemp(prefix='hold-parity-')
        try:
            with open(os.path.join(tmp, 'scenario.json'), 'w') as fh:
                json.dump({'picW': W, 'picH': H, 'pictures': {k: enc(v) for k, v in pics.items()},
                           'pulses': [enc(x) for x in pulses], 'steps': steps}, fh)
            parity('mover', tmp)
            with open(os.path.join(tmp, 'result.json'), encoding='utf-8') as fh:
                res = json.load(fh)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
        if res.get('error'):
            self.skipTest(res['error'])
        self.assertEqual((res['w'], res['h']), (W, H))
        t = lambda a: torch.from_numpy(a[..., :3].astype(np.float32) / 255).permute(2, 0, 1)[None].to(D.DEV)
        m, frames = D.Mover(W, H), []
        for s in steps:
            if s['op'] == 'reset':
                m.reset()
            elif s['op'] == 'set':
                m.set_picture(t(pics[s['pic']]), s['fade'])
            else:
                q = s['params']
                bare, shown = m.render(t(pulses[s['pulse']]), q['fade'], q['push'], q['ripple'], q['reveal'], q['trace'], q['dt'], q['time'])
                frames.append(('shown', shown))
                if s['bare']:
                    frames.append(('bare', bare))
        theirs = []
        for cap in res['out']:
            theirs.append(('shown', cap['shown']))
            if 'bare' in cap:
                theirs.append(('bare', cap['bare']))
        self.assertEqual([k for k, _ in frames], [k for k, _ in theirs])
        worst = []
        for i, ((kind, mine), (_, b)) in enumerate(zip(frames, theirs)):
            gl = np.frombuffer(base64.b64decode(b), np.uint8).reshape(H, W, 4)[..., :3].astype(np.float32)
            me = (mine[0].permute(1, 2, 0).cpu().numpy() * 255)
            d = np.abs(me - gl)
            worst.append((i, kind, float(d.mean()), float(np.percentile(d, 99.9)), float(d.max())))
        print(f"\n  move.ts ran on: {res.get('renderer')}")
        for i, kind, mean, p999, mx in worst:
            print(f'  frame {i:2d} {kind:5s}  mean |diff| {mean:.3f}  99.9 % {p999:.2f}  max {mx:.1f}  (of 255)')
        for i, kind, mean, p999, mx in worst:
            with self.subTest(frame=i, kind=kind):
                self.assertLess(mean, 0.6, 'on average within about half a level')
                self.assertLess(p999, 6.0, 'all but a few pixels within a few levels')


class StubDream:
    """A Dream that paints flat colours (the n-th step paints n/10 grey) and remembers how it was asked."""

    def __init__(self, w=96, h=54):
        self.w, self.h, self.calls, self.resets = w, h, [], 0

    def reset(self):
        self.resets += 1

    def step(self, frame, worlds, dt, **feel):
        self.calls.append({'frame': frame.copy(), 'worlds': worlds, 'dt': dt, 'feel': feel})
        v = min(1.0, len(self.calls) / 10)
        return torch.full((1, 3, self.h, self.w), v * 2 - 1, device=D.DEV)


def plan_frame(i, fps=30, **o):
    f = {'t': i / fps, 'worlds': [['cracking red earth', 1.0]], 'mix': 1, 'strength': 0.6, 'keep': 0.3, 'rate': 0.6, 'drift': 0.1,
         'rate_new': 0.5, 'through': 0, 'reset': i == 0, 'region': None, 'sight': False, 'hold': 3, 'push': 0.5, 'ripple': 0.2,
         'reveal': 0.3, 'trace': 1.5}
    f.update(o)
    return f


def stage(lit=0.0, box=None):
    """A 320x180 master frame: black, a white box (x0, y0, x1, y1) where something is drawn."""
    a = np.zeros((180, 320, 3), np.uint8)
    if box:
        x0, y0, x1, y1 = box
        a[y0:y1, x0:x1] = int(255 * lit)
    return a


@unittest.skipUnless(CUDA, 'needs CUDA')
class Screen(unittest.TestCase):
    """HoldScreen: when it repaints, what it sends, how the sidecar is stepped, what it shows."""

    def run_plan(self, plan, srcs, d=None, fps=30):
        d = d or StubDream()
        s = D.HoldScreen(d, fps)
        painted, shown = [], []
        for i, (f, src) in enumerate(zip(plan, srcs)):
            n = s.repaints
            shown.append(s.frame(i, f, src))
            if s.repaints > n:
                painted.append(i)
        return s, d, painted, shown

    def test_when_it_repaints(self):
        n = 200
        plan = [plan_frame(i, worlds=[['cracking red earth', 0.9], ['grey ash', 0.1]] if i >= 100 else [['cracking red earth', 1.0]])
                for i in range(n)]
        big, small = (40, 20, 280, 160), (10, 10, 30, 30)   # 58 % of the frame lit; 0.7 %
        srcs = [stage(1, big) if 40 <= i < 43 else stage(1, small) if i == 150 else stage() for i in range(n)]
        s, d, painted, shown = self.run_plan(plan, srcs)
        # the first frame (no picture), the big hit, the new world, then the hold (3 s = 90 frames) after it
        self.assertEqual(painted, [0, 40, 100, 190])
        self.assertEqual(d.resets, 1, 'only the run\'s start resets the dream')
        self.assertAlmostEqual(d.calls[0]['dt'], 1 / 30)
        self.assertAlmostEqual(d.calls[1]['dt'], 40 / 30, msg='dt is the time since the last step, as server.py takes it')
        self.assertEqual(d.calls[0]['feel'], D.feel_of(plan[0]))
        # the big hit's repaint: the pulse lightened over the moved picture at GROW_FROM
        sent = d.calls[1]['frame'].astype(np.float32) / 255
        self.assertGreater(sent[27, 48].min(), 0.99, 'the hit is in what is sent')
        on_screen = float(shown[39][0, :, 2, 2].mean())   # a corner the hit does not reach
        self.assertAlmostEqual(float(sent[2, 2].mean()), D.GROW_FROM * on_screen / (1 + (D.CLOAK_FLOOR - 1) * 0.3), delta=2 / 255,
                               msg='the bare picture (no cloak), dimmed to GROW_FROM')
        # the first picture fades in from black over fade_ms(3) = 1200 ms (36 frames), then holds
        lum = [float(x.mean()) for x in shown]
        self.assertEqual(lum[0], 0.0)
        self.assertTrue(all(b >= a - 1e-6 for a, b in zip(lum[1:36], lum[2:37])), 'a steady fade in')
        for i in range(1, n):
            self.assertGreater(lum[i], 0.0, f'frame {i} is black inside the mood')
            self.assertTrue(torch.isfinite(shown[i]).all())

    def test_a_fade_cut_short_is_frozen(self):
        plan = [plan_frame(i, hold=0.5) for i in range(40)]
        s, d, painted, shown = self.run_plan(plan, [stage() for _ in plan])
        self.assertEqual(painted, [0, 15, 30])   # hold 0.5 s at 30 fps; fade_ms(0.5) = 250 ms: each fade ends before the next
        plan = [plan_frame(i, hold=3) for i in range(60)]
        srcs = [stage(1, (0, 0, 320, 180)) if i in (20, 21) else stage() for i in range(60)]   # a big hit at 20, mid-fade
        s, d, painted, shown = self.run_plan(plan, srcs)
        self.assertEqual(painted, [0, 20])
        # at 20 the first picture (0.1 grey) was 20/36 of the way in: that is frozen, and the second (0.2) fades in from it
        prev = float(s.mover.prev.mean())
        self.assertAlmostEqual(prev, 0.1 * 20 / 36, places=4)

    def test_sight_flip_and_reset_and_none(self):
        plan = [plan_frame(i) for i in range(10)] + [None] * 3 + [plan_frame(i, reset=(i == 13)) for i in range(13, 20)]
        plan += [plan_frame(i, sight=True) for i in range(20, 25)]
        s, d, painted, shown = self.run_plan(plan, [stage() for _ in plan])
        self.assertEqual(painted, [0, 13, 20])
        self.assertEqual(d.resets, 3, 'the start, the new run after the gap, and the sight flip')
        self.assertTrue(all(x is None for x in shown[10:13]))
        self.assertEqual(float(shown[13].mean()), 0.0, 'after a gap the picture starts from black again')

    def test_going_into_hold_keeps_the_last_answer(self):
        d, s = StubDream(), None
        s = D.HoldScreen(d, 30)
        for i in range(10):   # the old path: a plain answer every frame
            f = plan_frame(i, hold=0)
            self.assertIsNone(s.frame(i, f, stage()))
            s.answered(i, f, d.step(stage(), [], 1 / 30))
        shown = s.frame(10, plan_frame(10, hold=3, reveal=0), stage())
        self.assertEqual(s.repaints, 0, 'no repaint the moment it starts to hold: it has a picture and the same worlds')
        self.assertAlmostEqual(float(shown.mean()), 1.0, places=4)   # the 10th answer (white), nothing lit, no cloak
        for i in range(11, 99):
            s.frame(i, plan_frame(i, hold=3), stage())
        self.assertEqual(s.repaints, 0)
        s.frame(99, plan_frame(99, hold=3), stage())
        self.assertEqual(s.repaints, 1, 'the hold counts from the last plain answer (frame 9)')


if __name__ == '__main__':
    unittest.main()
