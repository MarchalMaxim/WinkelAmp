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
            'src/dream-studio/move-logic.ts': ['HIT_JUMP', 'MIN_GAP_MS', 'MIN_FADE_MS', 'MAX_FADE_MS', 'MASK_BLUR', 'MASK_GAIN',
                                               'PATCH_FADE_MS', 'PATCH_FADE_SHARE', 'FLOW_TAU', 'REST_MAX_DT'],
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
        self.assertEqual(D.hold_knobs({}), {'hold': 0.0, 'push': 0.0, 'ripple': 0.0, 'reveal': 0.0, 'trace': 1.0, 'spot': 0.0, 'flow': 0.0})
        self.assertEqual(D.hold_knobs({'hold': 3, 'push': 0.5, 'trace': None, 'reveal': True})['hold'], 3.0)
        self.assertEqual(D.hold_knobs({'hold': float('nan'), 'trace': 'x'}), D.hold_knobs({}))
        self.assertEqual({k: D.hold_knobs({'spot': 0.8, 'flow': 0.2})[k] for k in ('spot', 'flow')}, {'spot': 0.8, 'flow': 0.2})

    def kind(self, **o):
        base = dict(now=10_000, last_full_at=9_000, hold=3, has_picture=True, worlds_key='a', last_worlds_key='a',
                    sight=False, last_sight=False, reset=False, hit_jump=0.0, in_flight=False, spot=0.8, flow=0.2)
        base.update(o)
        return D.ask_kind(**base)

    def test_ask_kind(self):
        # patching: asks whenever nothing is in flight, a patch unless a whole picture is due
        self.assertEqual(self.kind(), 'patch')
        self.assertEqual(self.kind(spot=0), 'patch')
        self.assertEqual(self.kind(flow=0), 'patch')
        self.assertIsNone(self.kind(in_flight=True, reset=True))
        for o in ({'has_picture': False}, {'reset': True}, {'worlds_key': 'b'}, {'sight': True}):
            self.assertEqual(self.kind(**o), 'full', o)
        self.assertEqual(self.kind(last_full_at=7_000), 'full', 'the hold counts from the last full ask')
        self.assertEqual(self.kind(last_full_at=7_001), 'patch')
        self.assertEqual(self.kind(hit_jump=1.0), 'patch', 'a big hit is patched in, not a whole picture')
        # not patching: should_repaint, every ask full
        self.assertIsNone(self.kind(spot=0, flow=0))
        self.assertEqual(self.kind(spot=0, flow=0, hit_jump=D.HIT_JUMP + 0.01), 'full')
        self.assertEqual(self.kind(spot=0, flow=0, last_full_at=7_000), 'full')
        self.assertEqual(self.kind(hold=0), 'full', 'hold 0: a new picture whenever nothing is in flight')
        self.assertFalse(D.continuous(0, 1, 1))
        self.assertTrue(D.continuous(1, 0, 0.1))

    def test_rest_weight_fade_kernel(self):
        self.assertEqual(D.flow_rest(1 / 30, 0), 0.0)
        self.assertAlmostEqual(D.flow_rest(0.15, 1), 1 - math.exp(-1), places=12)
        self.assertAlmostEqual(D.flow_rest(0.6, 0.5), D.flow_rest(0.5, 0.5), places=12, msg='dt is clamped to REST_MAX_DT')
        self.assertAlmostEqual(D.flow_rest(0.6, 0.5), 1 - math.exp(-0.5 / 0.6), places=12, msg='flow 0.5: tau 0.6 s')
        self.assertAlmostEqual((1 - D.flow_rest(1 / 30, 0.2)) ** 30, (1 - D.flow_rest(1 / 15, 0.2)) ** 15, places=12,
                               msg='a second of answers flows as far at 30 and at 15 a second')
        self.assertEqual(D.patch_weight(0, 1, 0.25), 0.25)
        self.assertAlmostEqual(D.patch_weight(1 / D.MASK_GAIN, 1, 0), 1 - math.exp(-1), places=12)
        self.assertAlmostEqual(D.patch_weight(1, 0.8, 0), 1 - math.exp(-0.8 * D.MASK_GAIN), places=12)
        self.assertAlmostEqual(D.patch_weight(0.5 / D.MASK_GAIN, 0.8, 0.5), 1 - 0.5 * math.exp(-0.4), places=12)
        self.assertEqual(D.patch_weight(1, -1, 2), 1.0)
        self.assertEqual(D.patch_weight(-1, 1, -1), 0.0)
        one = 1 - D.patch_weight(0.25, 0.8, D.flow_rest(1 / 15, 0.2))
        four = (1 - D.patch_weight(0.25 / 4, 0.8, D.flow_rest(1 / 60, 0.2))) ** 4
        self.assertAlmostEqual(four, one, places=12, msg='4 asks with a quarter of the hits and the time each let in as much as one')
        self.assertEqual((D.patch_fade_ms(1000 / 30), D.patch_fade_ms(1000), D.patch_fade_ms(0)), (0.75 * (1000 / 30), 150, 1))
        self.assertEqual(D.answer_fade('full', 6, 0.3, False, 50, 66), (True, 1200))
        self.assertEqual(D.answer_fade('patch', 6, 0.25, True, 1200, 66), (True, 900), 'a whole fade carries on')
        self.assertEqual(D.answer_fade('patch', 6, 1, True, 1200, 66), (False, 0.75 * 66))
        self.assertEqual(D.answer_fade('patch', 6, 0.5, False, 40, 66), (False, 0.75 * 66))
        k = D.mask_kernel()
        self.assertEqual(len(k), 2 * D.MASK_BLUR + 1)
        self.assertAlmostEqual(sum(k), 1, places=12)
        self.assertEqual(k, k[::-1])
        self.assertEqual(max(k), k[D.MASK_BLUR])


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
        ask = []
        for _ in range(3000):
            hold = rnd.choice([0, 0.25, 1, 3, 6, rnd.uniform(0, 8)])
            now = rnd.uniform(0, 60_000)
            since = rnd.choice([hold * 1000, hold * 1000 - 1e-9, D.MIN_GAP_MS, D.MIN_GAP_MS - 1, rnd.uniform(0, 9000)])
            ask.append({'now': now, 'lastFullAt': now - since, 'hold': hold, 'hasPicture': rnd.random() < 0.9,
                        'worldsKey': rnd.choice(['a', 'b']), 'lastWorldsKey': rnd.choice(['a', 'a', 'b']),
                        'sight': rnd.random() < 0.1, 'lastSight': rnd.random() < 0.1, 'reset': rnd.random() < 0.1,
                        'hitJump': rnd.choice([D.HIT_JUMP, D.HIT_JUMP + 1e-9, -0.2, rnd.uniform(-0.1, 0.3)]),
                        'inFlight': rnd.random() < 0.05, 'spot': rnd.choice([0, 0, 0.5, 1, -0.1, rnd.random()]),
                        'flow': rnd.choice([0, 0, 0.2, 1, rnd.random()])})
        rests = [[dt, fl] for dt in (0, 1e-4, 1 / 30, 1 / 15, 0.5, 0.6, -1) for fl in (0, 1e-3, 0.2, 0.5, 1, -0.5)]
        rests += [[rnd.uniform(-0.1, 1), rnd.uniform(-0.2, 1.2)] for _ in range(200)]
        weights = [[m, s, r] for m in (0, 0.1, 0.25, 0.3, 1) for s in (0, 0.8, 1, -1) for r in (0, 0.01, 1, 1.5, -0.2)]
        weights += [[rnd.uniform(-0.1, 1), rnd.uniform(-0.2, 1.2), rnd.uniform(-0.2, 1.2)] for _ in range(200)]
        pfades = [0, 1e-3, 1000 / 30, 1000 / 15, 199.99, 200, 1000, -5] + [rnd.uniform(0, 400) for _ in range(100)]
        answers = [{'kind': rnd.choice(['full', 'patch', 'patch']), 'hold': rnd.choice([0.5, 3, 6, rnd.uniform(0, 8)]),
                    'shown': rnd.choice([0, 0.25, 1, 1 - 1e-12, rnd.random()]), 'whole': rnd.random() < 0.5,
                    'ms': rnd.choice([30, 150, 1200, 1e-3, rnd.uniform(0, 1200)]), 'sinceMs': rnd.choice([1000 / 30, 0, rnd.uniform(0, 600)])}
                   for _ in range(500)]
        got = json.loads(parity('logic', stdin=json.dumps({'repaint': repaint, 'worlds': sets, 'fade': fades, 'blend': blends,
                                                           'decay': decays, 'luma': lumas, 'ask': ask, 'rest': rests,
                                                           'weight': weights, 'patchFade': pfades, 'answer': answers})))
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
        kinds = [D.ask_kind(o['now'], o['lastFullAt'], o['hold'], o['hasPicture'], o['worldsKey'], o['lastWorldsKey'], o['sight'],
                            o['lastSight'], o['reset'], o['hitJump'], o['inFlight'], o['spot'], o['flow']) for o in ask]
        self.assertEqual(kinds, got['ask'])
        self.assertEqual({k for k in kinds}, {'full', 'patch', None})
        for (dt, fl), ts in zip(rests, got['rest']):
            self.assertAlmostEqual(D.flow_rest(dt, fl), ts, delta=1e-12)
        for w, ts in zip(weights, got['weight']):   # exp, as flow_rest: the last bit may differ between the two maths libraries
            self.assertAlmostEqual(D.patch_weight(*w), ts, delta=1e-12)
        self.assertEqual([D.patch_fade_ms(x) for x in pfades], got['patchFade'])
        mine_a = [D.answer_fade(o['kind'], o['hold'], o['shown'], o['whole'], o['ms'], o['sinceMs']) for o in answers]
        self.assertEqual(mine_a, [(a['whole'], a['ms']) for a in got['answer']])
        self.assertEqual({w for w, _ in mine_a}, {True, False})
        self.assertEqual(len(D.mask_kernel()), len(got['kernel']))
        for a, b in zip(D.mask_kernel(), got['kernel']):
            self.assertAlmostEqual(a, b, delta=1e-15)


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

    @staticmethod
    def dot(m, y, x, v=1.0):
        """A pulse of one lit trace texel."""
        p = torch.zeros(1, 3, D.SRC_H, D.SRC_W, device=D.DEV)
        p[..., y, x] = v
        return p

    def test_fresh_hits_and_the_sent_mask(self):
        m = D.Mover(64, 36)
        black = torch.zeros(1, 3, D.SRC_H, D.SRC_W, device=D.DEV)
        fresh = lambda: float(m.trace[0, 2, 50, 100])
        m.render(self.dot(m, 50, 100, 0.3), 1, 0, 0, 0, 1, 1 / 30, 0)
        self.assertAlmostEqual(fresh(), 0.3, places=6, msg='a rise from nothing is all fresh')
        m.render(self.dot(m, 50, 100, 0.3), 1, 0, 0, 0, 1, 1 / 30, 0)
        self.assertAlmostEqual(fresh(), 0.3, places=6, msg='a light that stays on adds nothing')
        m.render(self.dot(m, 50, 100, 0.5), 1, 0, 0, 0, 1, 1 / 30, 0)
        self.assertAlmostEqual(fresh(), 0.5, places=6, msg='the rises add up')
        m.render(black, 1, 0, 0, 0, 1, 1 / 30, 0)
        m.render(self.dot(m, 50, 100, 0.4), 1, 0, 0, 0, 1, 1 / 30, 0)   # under the faded trace: nothing fresh
        self.assertAlmostEqual(fresh(), 0.5, places=6)
        m.render(self.dot(m, 50, 100, 1.0), 1, 0, 0, 0, 1, 1 / 30, 0)   # above it: the rise from the trace as it was
        self.assertAlmostEqual(fresh(), 1.0, places=6, msg='at most 1')
        m.mark_sent()
        k = torch.tensor(D.mask_kernel(), device=D.DEV)
        want = torch.zeros(D.SRC_H, D.SRC_W, device=D.DEV)
        want[50 - D.MASK_BLUR:51 + D.MASK_BLUR, 100 - D.MASK_BLUR:101 + D.MASK_BLUR] = k[:, None] * k[None, :]
        self.assertLess(float((m.sent[0, 0] - want).abs().max()), 1e-6, 'the kernel across and down')
        m.render(self.dot(m, 10, 10, 0.4), 1, 0, 0, 0, 1, 1 / 30, 0)
        self.assertEqual(float(m.trace[0, 2, 50, 100]), 0, 'after an ask the fresh hits start again')
        self.assertAlmostEqual(float(m.trace[0, 2, 10, 10]), 0.4, places=6, msg='with that frame\'s own rise')
        m.reset()
        m.render(self.dot(m, 0, 0), 1, 0, 0, 0, 1, 1 / 30, 0)
        m.mark_sent()
        edge = sum(D.mask_kernel()[:D.MASK_BLUR + 1])   # the taps past the corner read the corner itself
        self.assertAlmostEqual(float(m.sent[0, 0, 0, 0]), edge * edge, places=6)

    def test_a_patch_lets_in_where_hits_landed(self):
        m = D.Mover(320, 180)
        a, b, c = (torch.full((1, 3, 180, 320), v, device=D.DEV) for v in (0.2, 0.8, 0.5))
        y, x = torch.meshgrid(torch.arange(D.SRC_H, device=D.DEV), torch.arange(D.SRC_W, device=D.DEV), indexing='ij')
        disc = (((x - 160) ** 2 + (y - 90) ** 2) < 25 ** 2).float().expand(1, 3, D.SRC_H, D.SRC_W).contiguous()
        m.set_picture(a, 1)
        m.render(disc, 1, 0, 0, 0, 1, 1 / 30, 0)
        m.mark_sent()
        m.set_picture(b, 1, (1.0, 0.1))   # spot 1: the disc (mask 1) takes 1 - exp(-MASK_GAIN) of b; elsewhere a tenth of it
        heart = 1 - 0.9 * math.exp(-D.MASK_GAIN)
        black = torch.zeros(1, 3, D.SRC_H, D.SRC_W, device=D.DEV)
        bare, _ = m.render(black, 1, 0, 0, 0, 1, 1 / 30, 0)
        self.assertAlmostEqual(float(bare[0, 0, 90, 160]), 0.2 + heart * 0.6, places=4)
        self.assertAlmostEqual(float(bare[0, 0, 5, 5]), 0.2 + 0.1 * 0.6, places=4)
        bare, _ = m.render(black, 0.5, 0, 0, 0, 1, 1 / 30, 0)   # half way through its fade
        self.assertAlmostEqual(float(bare[0, 0, 90, 160]), 0.2 + 0.5 * heart * 0.6, places=4)
        m.set_picture(c, 0.5)   # a whole picture comes mid-fade: frozen as shown, by the patch's own weight
        self.assertAlmostEqual(float(m.prev[0, 0, 90, 160]), 0.2 + 0.5 * heart * 0.6, places=4)
        self.assertAlmostEqual(float(m.prev[0, 0, 5, 5]), 0.2 + 0.05 * 0.6, places=4)
        bare, _ = m.render(black, 1, 0, 0, 0, 1, 1 / 30, 0)
        self.assertLess(float((bare - 0.5).abs().max()), 1e-5, 'and it comes in whole')
        # with push the weight is sampled where the picture moved: the patch moves with it
        m.set_picture(a, 1)
        m.render(disc.roll(-80, -1), 1, 0, 0, 0, 1, 1 / 30, 0)   # a new hit, left of the first
        m.mark_sent()
        m.set_picture(b, 1, (1.0, 0.0))
        still, _ = m.render(black, 1, 0, 0, 0, 1, 1 / 30, 0)
        moved, _ = m.render(black, 1, 1, 0, 0, 1, 1 / 30, 0)
        self.assertGreater(float((moved - still).abs().max()), 0.05)

    def test_hits_let_in_alike_at_15_and_60_asks_a_second(self):
        """A burst that grows over 8 frames at 60 fps, patched in at spot 0.8 by an ask every frame (a render) or every 4th
        (the live screen at 15 answers a second): the new picture comes in as far either way."""
        y, x = torch.meshgrid(torch.arange(D.SRC_H, device=D.DEV), torch.arange(D.SRC_W, device=D.DEV), indexing='ij')
        r2 = ((x - 160) ** 2 + (y - 90) ** 2).float()
        a, b = (torch.full((1, 3, D.SRC_H, D.SRC_W), v, device=D.DEV) for v in (0.0, 1.0))
        black = torch.zeros(1, 3, D.SRC_H, D.SRC_W, device=D.DEV)
        shares = {}
        for every in (1, 4):
            m = D.Mover(D.SRC_W, D.SRC_H)
            m.set_picture(a, 1)
            for k in range(8):
                burst = (r2 < (6 + 8 * k) ** 2).float().expand(1, 3, D.SRC_H, D.SRC_W).contiguous()
                m.render(burst, 1, 0, 0, 0, 1.5, 1 / 60, 0)
                if (k + 1) % every == 0:
                    m.mark_sent()
                    m.set_picture(b, 1, (0.8, 0.0))   # each patch has landed when the next comes (its fade is shorter)
            bare, _ = m.render(black, 1, 0, 0, 0, 1.5, 1 / 60, 0)
            shares[every] = bare[0, 0]
        for yx in ((90, 180), (90, 205), (90, 120), (60, 160), (5, 5)):
            with self.subTest(at=yx):
                self.assertAlmostEqual(float(shares[1][yx]), float(shares[4][yx]), places=5)
        self.assertGreater(float(shares[1][90, 205]), 0.9, 'the burst came in')
        self.assertEqual(float(shares[1][5, 5]), 0.0, 'and nothing far from it')


@unittest.skipUnless(CUDA and NODE, 'needs CUDA and node (Chrome runs move.ts)')
class MoverParity(unittest.TestCase):
    """move.ts itself in a headless Chrome and the torch Mover, the same pictures, pulses and steps: the same frames."""

    W, H = 640, 360   # move.ts OUT_W x OUT_H; pictures this size too, so its freeze is texel for texel

    @staticmethod
    def p(k, fade, **o):
        return {'fade': fade, 'push': o.get('push', 0.8), 'ripple': o.get('ripple', 0.6), 'reveal': o.get('reveal', 0.4),
                'trace': o.get('trace', 1.0), 'dt': 1 / 30, 'time': 12.3 + k / 30}

    def test_same_frames_as_move_ts(self):
        p = self.p
        steps = [{'op': 'set', 'pic': 'A', 'fade': 0}]
        steps += [{'op': 'render', 'pulse': k, 'params': p(k, min(1, k / 3)), 'bare': k == 2} for k in range(5)]
        steps += [{'op': 'set', 'pic': 'B', 'fade': 0.37}]
        steps += [{'op': 'render', 'pulse': k, 'params': p(k, (k - 4) / 6, push=1, ripple=1, reveal=1, trace=0.5), 'bare': k == 9}
                  for k in range(5, 12)]
        steps += [{'op': 'reset'}, {'op': 'set', 'pic': 'B', 'fade': 0.5},
                  {'op': 'render', 'pulse': 11, 'params': p(12, 0.25, push=0, ripple=0, reveal=0), 'bare': True}]
        self.same_frames(steps)

    def test_patches_same_frames_as_move_ts(self):
        """The fresh hits, their blur into the sent mask, a patch's weight, the freeze by the old weight (a patch cut short,
        then a whole picture after patches) and the main mix by the weight, moved with the picture."""
        p = self.p
        steps = [{'op': 'set', 'pic': 'A', 'fade': 1}]
        steps += [{'op': 'render', 'pulse': k, 'params': p(k, 1, reveal=0.2), 'bare': False} for k in range(3)]
        steps += [{'op': 'mark'}, {'op': 'set', 'pic': 'B', 'fade': 1, 'patch': {'spot': 1, 'rest': 0.1}}]
        steps += [{'op': 'render', 'pulse': 3, 'params': p(3, 0.5, reveal=0), 'bare': False},
                  {'op': 'render', 'pulse': 4, 'params': p(4, 1, reveal=0), 'bare': True},
                  {'op': 'render', 'pulse': 5, 'params': p(5, 1, push=1, ripple=1, reveal=0.3), 'bare': False}]
        steps += [{'op': 'mark'}, {'op': 'set', 'pic': 'A', 'fade': 0.6, 'patch': {'spot': 0.7, 'rest': 0.0}}]
        steps += [{'op': 'render', 'pulse': 6, 'params': p(6, 0.3, reveal=0), 'bare': True}]
        steps += [{'op': 'set', 'pic': 'B', 'fade': 0.45}]   # a whole picture after patches, frozen by the patch's weight
        steps += [{'op': 'render', 'pulse': 7, 'params': p(7, 0.2, reveal=0), 'bare': False},
                  {'op': 'render', 'pulse': 8, 'params': p(8, 0.7, push=1, reveal=0.5), 'bare': True}]
        steps += [{'op': 'mark'}, {'op': 'render', 'pulse': 9, 'params': p(9, 1, reveal=0), 'bare': False},   # the bar, on since 7: nothing fresh
                  {'op': 'mark'}, {'op': 'set', 'pic': 'A', 'fade': 1, 'patch': {'spot': 1, 'rest': 0.3}}]
        steps += [{'op': 'render', 'pulse': k, 'params': p(k, (k - 9) / 2, push=1, ripple=0.5, reveal=0), 'bare': k == 11}
                  for k in (10, 11)]
        self.same_frames(steps)

    def same_frames(self, steps):
        W, H = self.W, self.H
        pics = {'A': picture_bytes(W, H, 1), 'B': picture_bytes(W, H, 2)}
        pulses = [pulse_bytes(k) for k in range(12)]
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
                patch = s.get('patch')
                m.set_picture(t(pics[s['pic']]), s['fade'], patch and (patch['spot'], patch['rest']))
            elif s['op'] == 'mark':
                m.mark_sent()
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


class SeqDream(StubDream):
    """A StubDream whose n-th step (from 1) paints value(n) grey."""

    def __init__(self, value, w=96, h=54):
        super().__init__(w, h)
        self.value = value

    def step(self, frame, worlds, dt, **feel):
        self.calls.append({'frame': frame.copy(), 'worlds': worlds, 'dt': dt, 'feel': feel})
        return torch.full((1, 3, self.h, self.w), self.value(len(self.calls)) * 2 - 1, device=D.DEV)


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

    def test_patching_asks_every_frame(self):
        n = 100
        plan = [plan_frame(i, hold=1, spot=0.8, flow=0.2, worlds=[['grey ash', 1.0]] if i >= 75 else [['cracking red earth', 1.0]])
                for i in range(n)]
        srcs = [stage(1, (40, 20, 280, 160)) if 40 <= i < 43 else stage() for i in range(n)]   # a big hit at 40
        d, fulls, wholes = StubDream(), [], []
        s = D.HoldScreen(d, 30)
        for i, (f, src) in enumerate(zip(plan, srcs)):
            s.frame(i, f, src)
            if s.full_at == i:
                fulls.append(i)
            wholes.append(s.whole)
        self.assertEqual(s.repaints, n, 'offline nothing is in flight: an ask every frame')
        self.assertEqual(fulls, [0, 30, 60, 75], 'the hold counts from the last full picture, a big hit is patched in, a new world is whole')
        self.assertEqual(d.resets, 1)
        # the first picture fades in over fade_ms(1) = 500 ms (15 frames), the patches meanwhile carrying its fade on
        self.assertTrue(all(wholes[:14]))
        self.assertFalse(any(wholes[17:29]))

    def test_flow_alike_at_15_and_30_answers_a_second(self):
        tau = D.FLOW_TAU / 0.5 ** 2
        for fps in (15, 30):
            with self.subTest(fps=fps):
                d = SeqDream(lambda n, fps=fps: 0.2 if n - 1 < 2 * fps else 1.0)   # the dream turns white at 2 s
                plan = [plan_frame(i, fps, hold=8, spot=0, flow=0.5, push=0, ripple=0, reveal=0) for i in range(3 * fps + 1)]
                s, d, painted, shown = self.run_plan(plan, [stage() for _ in plan], d, fps)
                self.assertEqual(len(painted), len(plan))
                self.assertAlmostEqual(float(shown[2 * fps].mean()), 0.2, places=4, msg='the first picture, whole')
                self.assertAlmostEqual(float(shown[3 * fps].mean()), 1 - 0.8 * math.exp(-1 / tau), places=4,
                                       msg='a second later the rest has followed by exp(-1 / tau), whatever the rate')

    def test_a_hit_patches_where_it_landed(self):
        d = SeqDream(lambda n: 0.2 if n <= 60 else 0.9)   # the dream brightens from frame 60
        plan = [plan_frame(i, hold=8, spot=1, flow=0, push=0, ripple=0, reveal=0) for i in range(100)]
        srcs = [stage(1, (135, 65, 185, 115)) if i == 70 else stage() for i in range(100)]   # a square at the centre, one frame
        s, d, painted, shown = self.run_plan(plan, srcs, d)
        centre, corner = (lambda x: float(x[0, :, 27, 48].mean())), (lambda x: float(x[0, :, 3, 3].mean()))
        lit = 0.2 + 0.7 * (1 - math.exp(-D.MASK_GAIN))   # spot 1 over the square's heart (mask 1)
        self.assertAlmostEqual(centre(shown[69]), 0.2, places=4, msg='flow 0: the brighter dream does not come in')
        self.assertAlmostEqual(centre(shown[70]), 0.2, places=4)
        self.assertAlmostEqual(centre(shown[71]), lit, places=3, msg='where the hit landed the new picture is in')
        self.assertAlmostEqual(corner(shown[71]), 0.2, places=4, msg='the rest holds')
        self.assertAlmostEqual(centre(shown[99]), lit, places=3, msg='and stays')
        self.assertAlmostEqual(corner(shown[99]), 0.2, places=4)


if __name__ == '__main__':
    unittest.main()
