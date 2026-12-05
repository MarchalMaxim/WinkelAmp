"""Dream: a one-step diffusion model dreams over a show, frame by frame, at a pace live playback can keep.

  python scripts/dream/dream.py <show.mp4> --from 190 --to 205 --out renders/dream.mp4
      [--model sd-turbo|sdxl-turbo] [--size 640x384] [--world "ink smoke in dark water"] [--fps 30]
      [--look dream|under] [--sbs] [--seed 7] [feel knobs, see --help]

The dream is a latent that persists between frames: it never restarts, so it does not flicker. Each frame:
  z     = the show's frame, glued to the last dream except where something was newly drawn (an attack)
  D     = the model's one-step denoise of z toward the world, at a given strength
  dream = dream + rate * (D - dream), the rate high where the frame changed and low elsewhere: a quiet settling
The noise is one fixed field slowly rotated toward a second, so the dream drifts even in a held chord. The world is a
blend of prompts weighted by the show's dream clips, so one world turns into the next without a cut. Dream.step is the
whole frame; server.py runs the same step for the studio.

Hold-and-move (--plan --replace, a frame whose hold is above 0): as on the Dream Studio's live screen, the dream paints a
picture only now and then and the pulse moves it every frame in between (Mover and HoldScreen below, a port of
src/dream-studio/move.ts, move-logic.ts and screen.ts; test_hold.py checks the two sides agree). With spot or flow on, it
is asked every frame and most answers are patches: let in where the hits since the last ask landed (spot) and, at the
flow's pace, everywhere else (flow); a whole picture still comes with the hold, a new world, a reset or a sight flip.
"""
import argparse, json, math, os, subprocess, sys, time

import numpy as np
import torch
import torch.nn.functional as F

MODELS = {
    'sd-turbo': ('stabilityai/sd-turbo', 'madebyollin/taesd', False),
    'sdxl-turbo': ('stabilityai/sdxl-turbo', 'madebyollin/taesdxl', True),
}
W, H = 1280, 720
DEV = 'cuda'
# The DreamFrame fields the dream reads, with the range it accepts.
FEEL_RANGE = {'strength': (0.05, 0.95), 'keep': (0.0, 0.8), 'rate': (0.0, 1.0), 'rate_new': (0.0, 1.0), 'drift': (0.0, 3.0)}

DEFAULT_WORLDS = [
    'macro photograph of glowing ink smoke blooming in dark water, soft light, depth of field',
    'molten amber glass flowing and dripping, warm backlight, macro photograph, bokeh',
    'frost crystals and moonlight spreading over dark glass, macro photograph, delicate',
    'a surreal dream, a glowing forest of glass reeds under a dark violet sky, mist, cinematic photograph',
    'silk ribbons turning into aurora over black water, surreal dream, soft light',
]

# The feel. Rates are per frame at 30 fps; step() scales them by the real time between frames. Names match the CLI flags.
FEEL = {
    'strength': (0.62, 'denoise strength: how far the model may wander from the show'),
    'keep': (0.4, 'how much of the last dream goes back in (glue); more drifts into the model\'s own look'),
    'rate': (0.45, 'how fast the dream follows the model in a quiet patch'),
    'rate_new': (0.5, 'added where something was newly drawn'),
    'drift': (0.10, 'noise rotation in radians a second'),
    'flow': (1.0, "how far the dream is carried along the show's own motion (optical flow); 0 leaves it in place"),
}
FLOW_W, FLOW_H = 320, 180


class Dream:
    def __init__(self, model='sd-turbo', size=(640, 384), seed=7, margin=64, graph=True, **feel):
        from diffusers import AutoPipelineForText2Image, AutoencoderTiny
        import cv2
        torch.backends.cudnn.benchmark = True
        self.cv2, self.dis, self.grids = cv2, cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_ULTRAFAST), {}
        self.use_graph, self.graph = graph, None
        repo, tiny, self.xl = MODELS[model]
        self.pipe = AutoPipelineForText2Image.from_pretrained(repo, torch_dtype=torch.float16, variant='fp16').to(DEV)
        self.pipe.set_progress_bar_config(disable=True)
        self.taesd = AutoencoderTiny.from_pretrained(tiny, torch_dtype=torch.float16).to(DEV)
        self.unet = self.pipe.unet.to(memory_format=torch.channels_last)
        self.ab = self.pipe.scheduler.alphas_cumprod.to(DEV, torch.float32)
        self.pred = self.pipe.scheduler.config.prediction_type
        # The model dreams on a black-margined canvas and the margin is cut away: its learned corner signatures go with it.
        self.w, self.h, self.m = size[0], size[1], margin
        self.lw, self.lh, self.lm = (self.w + 2 * margin) // 8, (self.h + 2 * margin) // 8, margin // 8
        g = torch.Generator(DEV).manual_seed(seed)
        self.na = torch.randn((1, 4, self.lh, self.lw), generator=g, device=DEV)
        self.nb = torch.randn((1, 4, self.lh, self.lw), generator=g, device=DEV)
        if self.xl:
            th, tw = self.h + 2 * margin, self.w + 2 * margin
            self.time_ids = torch.tensor([[th, tw, 0, 0, th, tw]], device=DEV, dtype=torch.float16)
        self.cache = {}
        self.feel = {k: v[0] for k, v in FEEL.items()}
        self.feel.update({k: v for k, v in feel.items() if v is not None})
        self.reset()

    def reset(self):
        self.dream, self.prev_lum, self.prev_gray, self.phase = None, None, None, 0.0

    @torch.no_grad()
    def embed(self, prompt):
        if prompt not in self.cache:
            if len(self.cache) >= 64:   # a world typed key by key leaves a trail of half-words
                self.cache.pop(next(iter(self.cache)))
            if self.xl:
                pe, _, pooled, _ = self.pipe.encode_prompt(prompt=prompt, device=DEV, num_images_per_prompt=1,
                                                           do_classifier_free_guidance=False)
                self.cache[prompt] = (pe, pooled)
            else:
                pe, _ = self.pipe.encode_prompt(prompt, DEV, 1, False)
                self.cache[prompt] = (pe, None)
        return self.cache[prompt]

    def cond_of(self, worlds):
        """[(text, weight), ...] → one conditioning: the worlds' embeddings blended by their share of the weight."""
        ws = [(t.strip(), max(0.0, float(w))) for t, w in worlds if t and t.strip()] or [(DEFAULT_WORLDS[0], 1.0)]
        total = sum(w for _, w in ws)
        es = [(self.embed(t), w / total if total > 0 else 1 / len(ws)) for t, w in ws]
        pe = sum(e[0] * w for e, w in es)
        return pe, None if es[0][0][1] is None else sum(e[1] * w for e, w in es)

    def latent_map(self, m, blur):
        lm = self.lm
        t = F.pad(F.interpolate(m[None, None], size=(self.lh - 2 * lm, self.lw - 2 * lm), mode='area'), (lm,) * 4)
        if blur:
            t = F.avg_pool2d(F.pad(t, (blur,) * 4, mode='replicate'), 2 * blur + 1, stride=1)
        return t

    def warp(self, x, fl, amt, pad=0):
        """Carry x (1xCxHxW) along the flow fl (where each pixel of this frame was in the last one); pad = margin cells."""
        _, _, hh, ww = x.shape
        ih, iw = hh - 2 * pad, ww - 2 * pad
        f = F.interpolate(torch.from_numpy(fl).to(DEV).permute(2, 0, 1)[None], size=(ih, iw), mode='area')
        f = F.pad(f * torch.tensor([iw / fl.shape[1], ih / fl.shape[0]], device=DEV)[None, :, None, None], (pad,) * 4) * amt
        if (hh, ww) not in self.grids:
            ys, xs = torch.meshgrid(torch.linspace(-1, 1, hh, device=DEV), torch.linspace(-1, 1, ww, device=DEV), indexing='ij')
            self.grids[(hh, ww)] = torch.stack([xs, ys], -1)[None]
        g = self.grids[(hh, ww)] + torch.stack([f[:, 0] * 2 / (ww - 1), f[:, 1] * 2 / (hh - 1)], -1)
        return F.grid_sample(x, g.to(x.dtype), mode='bilinear', padding_mode='border', align_corners=True)

    @torch.no_grad()
    def step(self, frame, worlds, dt=1 / 30, **feel):
        """One show frame (uint8 HxWx3, any size), the worlds [(text, weight), ...] and the seconds since the last frame
        → the dream as a float tensor 1x3xhxw in -1..1. feel overrides the defaults for this frame only."""
        k = {**self.feel, **{a: float(b) for a, b in feel.items() if b is not None}}
        n = 30 * min(max(dt, 0.0), 0.1)   # the frames' worth of time at 30 fps, so live at 15 fps feels like a 30 fps render
        x = torch.from_numpy(frame).to(DEV).permute(2, 0, 1)[None].half() / 255.0
        x = F.interpolate(x, size=(self.h, self.w), mode='area')
        e = self.taesd.encode(F.pad(x * 2 - 1, (self.m,) * 4, value=-1.0)).latents.float()
        lum = x[0].float().mean(0)
        cv2 = self.cv2
        gray = cv2.cvtColor(cv2.resize(np.ascontiguousarray(frame), (FLOW_W, FLOW_H), interpolation=cv2.INTER_AREA),
                            cv2.COLOR_RGB2GRAY)
        fl = self.dis.calc(gray, self.prev_gray, None) if self.prev_gray is not None and k['flow'] > 0 else None
        self.prev_gray = gray
        if fl is not None and self.dream is not None:
            # The dream rides the widgets' motion, and what merely moved is not counted as newly drawn.
            self.dream = self.warp(self.dream, fl, k['flow'], self.lm)
            self.prev_lum = self.warp(self.prev_lum[None, None], fl, 1.0)[0, 0]
        new = ((lum - self.prev_lum) * 4.0).clamp(0, 1) if self.prev_lum is not None else torch.zeros_like(lum)
        self.prev_lum = lum
        if self.dream is None:
            self.dream = e.clone()
        m_new = self.latent_map(new, 2)
        # Mostly the live frame, so the model cannot drift off into its own attractor; a share of the last dream glues.
        z = e + (k['keep'] * (1 - m_new)) * (self.dream - e)
        self.phase += k['drift'] * n / 30
        den = self.denoise(z, min(0.95, max(0.05, k['strength'])), self.cond_of(worlds))
        rate = 1 - (1 - (k['rate'] + k['rate_new'] * m_new).clamp(0, 1)) ** n
        self.dream = self.dream + rate * (den - self.dream)
        m = self.m
        return self.taesd.decode(self.dream.half()).sample[..., m:m + self.h, m:m + self.w].clamp(-1, 1)

    def denoise(self, z, strength, cond):
        t = int(min(999, max(1, round(strength * 999))))
        a = self.ab[t]
        eps = math.cos(self.phase) * self.na + math.sin(self.phase) * self.nb
        xt = a.sqrt() * z + (1 - a).sqrt() * eps
        out = self.unet_call(xt.half().contiguous(memory_format=torch.channels_last), t, *cond).float()
        if self.pred == 'v_prediction':
            return a.sqrt() * xt - (1 - a).sqrt() * out
        return (xt - (1 - a).sqrt() * out) / a.sqrt()

    def _fwd(self):
        kw = {'added_cond_kwargs': {'text_embeds': self.spool, 'time_ids': self.time_ids}} if self.xl else {}
        return self.unet(self.sx, self.st, encoder_hidden_states=self.spe, **kw).sample

    def unet_call(self, x, t, pe, pooled):
        """The UNet, replayed from a CUDA graph: one step is mostly kernel launches, and a graph sends them all at once."""
        if self.graph is None:
            self.sx, self.spe = x.clone(), pe.clone()
            self.st = torch.tensor([t], device=DEV, dtype=torch.long)
            self.spool = pooled.clone() if pooled is not None else None
            if self.use_graph:
                try:
                    s = torch.cuda.Stream()
                    s.wait_stream(torch.cuda.current_stream())
                    with torch.cuda.stream(s):
                        for _ in range(3):
                            self._fwd()
                    torch.cuda.current_stream().wait_stream(s)
                    self.g = torch.cuda.CUDAGraph()
                    with torch.cuda.graph(self.g):
                        self.sout = self._fwd()
                    self.graph = True
                except Exception as err:
                    print(f'cuda graph off: {err}', flush=True)
                    self.graph = False
            else:
                self.graph = False
        self.sx.copy_(x)
        self.st.fill_(t)
        self.spe.copy_(pe)
        if pooled is not None:
            self.spool.copy_(pooled)
        if self.graph:
            self.g.replay()
            return self.sout
        return self._fwd()


def to_rgb(img, w, h):
    y = F.interpolate(img.float(), size=(h, w), mode='bicubic', align_corners=False)
    return ((y.clamp(-1, 1) + 1) * 127.5)[0].permute(1, 2, 0).byte().cpu().numpy()


def ffmpeg_frames(path, t0, dur, fps):
    cmd = ['ffmpeg', '-v', 'error', '-ss', f'{t0}', '-t', f'{dur}', '-i', path,
           '-vf', f'fps={fps},scale={W}:{H}:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE)
    n = W * H * 3
    while True:
        b = p.stdout.read(n)
        if len(b) < n:
            break
        yield np.frombuffer(b, np.uint8).reshape(H, W, 3)
    p.wait()


def audio_drives(path, t0, dur, fps):
    """Per output frame: loud (0..1, no lag) and hit (an onset envelope: instant rise, ~0.5 s fall)."""
    sr = 22050
    cmd = ['ffmpeg', '-v', 'error', '-ss', f'{t0}', '-t', f'{dur}', '-i', path, '-vn', '-ac', '1', '-ar', f'{sr}',
           '-f', 'f32le', '-']
    a = np.frombuffer(subprocess.run(cmd, stdout=subprocess.PIPE, check=True).stdout, np.float32)
    hop, n = sr / fps, int(round(dur * fps))
    rms, flux = np.zeros(n, np.float32), np.zeros(n, np.float32)
    win, prev = np.hanning(2048).astype(np.float32), None
    for i in range(n):
        c = int(i * hop)
        seg = a[c:c + int(hop)]
        rms[i] = math.sqrt(float(np.mean(seg * seg))) if len(seg) else 0.0
        fr = a[c:c + 2048]
        mag = np.abs(np.fft.rfft(np.pad(fr, (0, 2048 - len(fr))) * win))
        if prev is not None:
            flux[i] = float(np.sum(np.maximum(mag - prev, 0)))
        prev = mag
    loud = np.clip(rms / (np.percentile(rms, 97) + 1e-6), 0, 1)
    f = flux / (np.percentile(flux, 98) + 1e-6)
    f = np.clip(f - np.median(f) * 1.5, 0, None)
    hit, h, k = np.zeros(n, np.float32), 0.0, math.exp(-1.0 / (0.5 * fps))
    for i in range(n):
        h = max(h * k, min(1.0, float(f[i])))
        hit[i] = h
    return loud, hit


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


def stage_mask(w, h, region, feather=0.06):
    """The studio's region mask (src/studio/ui/dream.ts): a rect blurred by feather x the smaller side / 2, an edge on the
    stage's border running past it. A box blurred by a Gaussian is a product of two erf ramps, so it is exact and cheap."""
    if not region:
        return None
    x, y, rw, rh = region
    edge = feather * min(w, h)
    out, sig = 2 * edge, edge / 2
    x0 = -out if x <= 0.001 else x * w
    y0 = -out if y <= 0.001 else y * h
    x1 = w + out if x + rw >= 0.999 else (x + rw) * w
    y1 = h + out if y + rh >= 0.999 else (y + rh) * h

    def ramp(n, a, b):
        c = (torch.arange(n, device=DEV, dtype=torch.float32) + 0.5)
        s = sig * math.sqrt(2)
        return 0.5 * (torch.erf((c - a) / s) - torch.erf((c - b) / s))
    return ramp(h, y0, y1)[:, None] * ramp(w, x0, x1)[None, :]


# ── Hold-and-move ────────────────────────────────────────────────────────────────────────────────────────────────────────
# The Dream Studio's live screen when a mood holds (src/dream-studio/screen.ts): the dream paints a picture only now and
# then, and between repaints the pulse moves it every frame. Ported so an overnight render looks like the live screen:
# move.ts (the WebGL mover), move-logic.ts (when to repaint) and screen.ts (what a repaint is sent, what an answer does).
# Every constant keeps its name and says where it lives: tune one side, then the other (test_hold.py compares them).
# Patching (spot, flow): the cross-fade has a weight per pixel, 1 for a whole picture; a patch's is the rest's share, up
# to 1 where the hits since its ask landed (the trace's fresh channel, blurred into the sent mask when it is asked).

HIT_JUMP = 0.06                            # move-logic.ts HIT_JUMP: a mean-luma rise between two frames that is a big hit
MIN_GAP_MS = 500                           # move-logic.ts MIN_GAP_MS: the least gap between two repaints, even for a big hit
MIN_FADE_MS, MAX_FADE_MS = 150, 1200       # move-logic.ts MIN_FADE_MS, MAX_FADE_MS: the cross-fade to a new picture
SRC_W, SRC_H = 320, 180                    # move.ts SRC_W, SRC_H: the pulse (the move source) and the trace
PUSH_AMOUNT = 0.035                        # move.ts PUSH_AMOUNT: picture widths a full push moves per unit of trace slope
RIPPLE_AMOUNT = 0.012                      # move.ts RIPPLE_AMOUNT: the same for a full ripple
RIPPLE_FREQ, RIPPLE_SPEED = 60, 14         # move.ts RIPPLE_FREQ, RIPPLE_SPEED: ring spacing, ring speed (radians a second)
RIPPLE_EDGE = 0.02                         # move.ts RIPPLE_EDGE: below this trace slope the rings fade out
GRADIENT_TEXELS, GRADIENT_STEPS = 1, 12    # move.ts GRADIENT_TEXELS, GRADIENT_STEPS: the blurred slope of the trace
CLOAK_FLOOR, CLOAK_LIGHT = 0.06, 1.5       # move.ts CLOAK_FLOOR, CLOAK_LIGHT: the dark of reveal 1, the light of a unit of trace
FLASH = 0.6                                # move.ts FLASH: how much a lit pulse pixel flashes the picture
MAX_DT = 0.1                               # move.ts MAX_DT: the longest step the trace decays by
GROW_FROM = 0.6                            # screen.ts GROW_FROM: the moved picture's strength under the pulse in a repaint
LUMA_W, LUMA_H = 32, 18                    # screen.ts LUMA_W, LUMA_H: the tiny pulse whose mean luma finds big hits
MIN_BLEND_MS, MAX_BLEND_MS = 30, 80        # screen-logic.ts MIN_BLEND_MS, MAX_BLEND_MS: the cross-fade between plain answers
MASK_BLUR = 6                              # move-logic.ts MASK_BLUR: the hit mask's blur, trace texels either side (sigma half that)
MASK_GAIN = 4                              # move-logic.ts MASK_GAIN: a hit takes 1 - exp(-spot * MASK_GAIN * mask) of a patch
PATCH_FADE_MS, PATCH_FADE_SHARE = 150, 0.75  # move-logic.ts PATCH_FADE_MS, PATCH_FADE_SHARE: a patch fades over this share of
                                           # the time since the last answer, at most this long
FLOW_TAU = 0.15                            # move-logic.ts FLOW_TAU: flow 1's time constant, seconds (flow f: FLOW_TAU / f^2)
REST_MAX_DT = 0.5                          # move-logic.ts REST_MAX_DT: the longest gap between answers the rest flows by, seconds


def should_repaint(now, last_sent_at, hold, has_picture, worlds_key, last_worlds_key, sight, last_sight, reset, hit_jump,
                   in_flight=False):
    """move-logic.ts shouldRepaint: whether to ask the dream for a new picture now (times in ms)."""
    if in_flight:
        return False
    if not has_picture or reset or worlds_key != last_worlds_key or sight != last_sight:
        return True
    since = now - last_sent_at
    if since >= hold * 1000:
        return True
    return hit_jump > HIT_JUMP and since >= MIN_GAP_MS


def continuous(hold, spot, flow):
    """move-logic.ts continuous: a picture holds and keeps being patched."""
    return hold > 0 and (spot > 0 or flow > 0)


def ask_kind(now, last_full_at, hold, has_picture, worlds_key, last_worlds_key, sight, last_sight, reset, hit_jump,
             in_flight=False, spot=0.0, flow=0.0):
    """move-logic.ts askKind: 'full', 'patch' or None (ask nothing now); times in ms, the hold counting from the last full
    ask. Not patching: should_repaint, every ask a full one."""
    if not continuous(hold, spot, flow):
        return 'full' if should_repaint(now, last_full_at, hold, has_picture, worlds_key, last_worlds_key, sight, last_sight,
                                        reset, hit_jump, in_flight) else None
    if in_flight:
        return None
    if not has_picture or reset or worlds_key != last_worlds_key or sight != last_sight:
        return 'full'
    return 'full' if now - last_full_at >= hold * 1000 else 'patch'


def worlds_key(worlds):
    """move-logic.ts worldsKey: the worlds playing by name, weights and order not counted, sorted as JavaScript sorts
    strings (by UTF-16 code unit)."""
    return '\n'.join(sorted((str(w[0]) for w in worlds), key=lambda s: s.encode('utf-16-be', 'surrogatepass')))


def fade_ms(hold):
    """move-logic.ts fadeMs: the cross-fade to a new picture, half the hold within limits."""
    return min(MAX_FADE_MS, max(MIN_FADE_MS, hold * 1000 / 2))


def flow_rest(dt, flow):
    """move-logic.ts flowRest: how far a patch takes the rest of the picture toward the new one, an exponential follow over
    the seconds since the last answer."""
    return 1 - math.exp(-min(REST_MAX_DT, max(0.0, dt)) / (FLOW_TAU / (flow * flow))) if flow > 0 else 0.0


def patch_weight(mask, spot, rest):
    """move-logic.ts patchWeight (move.ts WEIGHT_FRAG): a patch's weight at a pixel of hit mask `mask`. What it leaves of
    the old picture is a product of exponentials of the fresh hits and the time, so it adds up the same however often the
    dream is asked (every frame here, about 15 times a second live)."""
    s = 1 - math.exp(-max(0.0, spot) * MASK_GAIN * max(0.0, mask))
    r = min(1.0, max(0.0, rest))
    return min(1.0, max(0.0, r * (1 - s) + s))


def patch_fade_ms(since_ms):
    """move-logic.ts patchFadeMs: a patch's fade, about one answer interval, at most PATCH_FADE_MS, never 0."""
    return max(1.0, min(PATCH_FADE_MS, PATCH_FADE_SHARE * since_ms))


def answer_fade(kind, hold, shown, whole, ms, since_ms):
    """move-logic.ts answerFade → (whole, ms): how an answer is laid in. A patch that comes while a whole picture still
    fades in carries that fade on, whole, over its remaining time."""
    if kind == 'full':
        return True, fade_ms(hold)
    if whole and shown < 1:
        return True, max(1.0, ms * (1 - shown))
    return False, patch_fade_ms(since_ms)


def mask_kernel():
    """move-logic.ts maskKernel: the hit mask's blur weights, taps -MASK_BLUR..MASK_BLUR, summing to 1."""
    s = max(1e-6, MASK_BLUR / 2)
    w = [math.exp(-(k * k) / (2 * s * s)) for k in range(-MASK_BLUR, MASK_BLUR + 1)]
    total = 0.0
    for x in w:   # left to right, as the TypeScript's reduce (sum() compensates and could differ in the last bit)
        total += x
    return [x / total for x in w]


def blend_ms(interval):
    """screen-logic.ts blendMs: the cross-fade between plain answers, about one answer interval within limits."""
    return min(MAX_BLEND_MS, max(MIN_BLEND_MS, interval))


def decay(dt, trace_seconds):
    """move-logic.ts decay: the per-frame multiplier of a mark that lasts trace_seconds."""
    return math.exp(-dt / max(1e-3, trace_seconds))


def luma(c):
    """move.ts LUMA, per pixel: 1x3xHxW → 1x1xHxW."""
    return 0.299 * c[:, 0:1] + 0.587 * c[:, 1:2] + 0.114 * c[:, 2:3]


def mean_luma(c):
    """move-logic.ts meanLuma over a 1x3xHxW picture in 0..1."""
    return float(luma(c).mean())


def hold_knobs(f):
    """A plan frame's hold-and-move knobs, as Conductor.dreamNow gives them (missing: 0; trace missing: 1)."""
    def num(k, d):
        v = f.get(k)
        return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else d
    return {'hold': num('hold', 0.0), 'push': num('push', 0.0), 'ripple': num('ripple', 0.0),
            'reveal': num('reveal', 0.0), 'trace': num('trace', 1.0), 'spot': num('spot', 0.0), 'flow': num('flow', 0.0)}


def _sample(tex, grid):
    """GLSL texture() with LINEAR filtering and CLAMP_TO_EDGE: tex 1xCxHxW (top row first), grid NxhxWx2 in -1..1."""
    return F.grid_sample(tex, grid, mode='bilinear', padding_mode='border', align_corners=False)


def _smoothstep(e0, e1, x):
    t = ((x - e0) / (e1 - e0)).clamp(0, 1)
    return t * t * (3 - 2 * t)


class Mover:
    """move.ts's createMover in torch on the GPU, its picture at w x h (the dream's working size), its trace and pulse at
    SRC_W x SRC_H as there. Pictures are 1x3xhxw floats in 0..1, top row first: the shaders' texture space, where v runs
    down the picture, so their offsets carry over sign for sign."""

    def __init__(self, w, h):
        self.w, self.h = w, h
        ys = (torch.arange(h, device=DEV, dtype=torch.float32) + 0.5) / h
        xs = (torch.arange(w, device=DEV, dtype=torch.float32) + 0.5) / w
        vv, uu = torch.meshgrid(ys, xs, indexing='ij')
        self.uv = torch.stack([uu, vv])[None]   # 1x2xhxw: each output pixel's centre, as MAIN_FRAG's vUv
        self.grid = (self.uv * 2 - 1).permute(0, 2, 3, 1)   # the same in grid_sample's units, 1xhxwx2
        k = torch.tensor(mask_kernel(), device=DEV)
        self.kx, self.ky = k.view(1, 1, 1, -1), k.view(1, 1, -1, 1)   # BLUR_FRAG across, then down
        # MAIN_FRAG's gradient taps, in grid units (2 per texture width): +x, -x, +y, -y, k texel steps away
        self.taps = [torch.tensor([[2 * d / SRC_W, 0.0], [-2 * d / SRC_W, 0.0], [0.0, 2 * d / SRC_H], [0.0, -2 * d / SRC_H]],
                                  device=DEV).view(4, 1, 1, 2)
                     for d in (k * GRADIENT_TEXELS for k in range(1, GRADIENT_STEPS + 1))]
        self.reset()

    def reset(self):
        """move.ts reset: the pictures, the trace and the masks forgotten, black; the weight whole."""
        self.prev = torch.zeros(1, 3, self.h, self.w, device=DEV)
        self.cur = self.prev
        # r: the trace, g: the held peak, b: the fresh hits since the last ask, the rises above the trace summed (TRACE_FRAG)
        self.trace = torch.zeros(1, 3, SRC_H, SRC_W, device=DEV)
        self.pulse = torch.zeros(1, 3, SRC_H, SRC_W, device=DEV)
        self.sent = torch.zeros(1, 1, SRC_H, SRC_W, device=DEV)   # the sent mask (markSent)
        self.weight = None   # the fade's weight per trace texel, 1x1xSRC_HxSRC_W; None: 1 everywhere, a whole picture
        self.keep = 1.0      # 0: the fresh hits start again on the next trace pass

    def mark_sent(self):
        """move.ts markSent (BLUR_FRAG across, then down, edges clamped): the fresh hits since the last ask become the sent
        mask, and the next trace pass gathers them again."""
        m = F.conv2d(F.pad(self.trace[:, 2:3], (MASK_BLUR, MASK_BLUR, 0, 0), mode='replicate'), self.kx)
        self.sent = F.conv2d(F.pad(m, (0, 0, MASK_BLUR, MASK_BLUR), mode='replicate'), self.ky)
        self.keep = 0.0

    def set_picture(self, pic, fade, patch=None):
        """move.ts setPicture: what is on screen (the previous picture `fade` of the way, times the weight, to the current
        one, FREEZE_FRAG) becomes the previous, and pic the current: whole, or with patch = (spot, rest) weighted by the
        sent mask (WEIGHT_FRAG)."""
        f = min(1.0, max(0.0, fade))
        if self.weight is None:
            self.prev = self.prev * (1 - f) + self.cur * f
        else:
            k = f * _sample(self.weight, self.grid)
            self.prev = self.prev * (1 - k) + self.cur * k
        self.cur = pic
        if patch is None:
            self.weight = None
        else:
            s = 1 - torch.exp(-max(0.0, patch[0]) * MASK_GAIN * self.sent.clamp(min=0))
            r = min(1.0, max(0.0, patch[1]))
            self.weight = (r * (1 - s) + s).clamp(0, 1)

    def render(self, pulse, fade, push, ripple, reveal, trace, dt, time):
        """move.ts render: pulse (1x3xSRC_HxSRC_W in 0..1) marks the trace (TRACE_FRAG), then the picture pass (MAIN_FRAG).
        → (bare, shown): the moved picture without the cloak and the flash (what a repaint grows from, move.ts bare) and
        with them (what is on screen), each 1x3xhxw in 0..1."""
        self.pulse = pulse
        k = decay(min(MAX_DT, max(0.0, dt)), trace)
        old, p = self.trace[:, 0:1] * k, luma(pulse)
        lit = p >= old
        # the rises above the trace as it was (not decayed), summed since the last ask, at most 1
        fresh = (self.trace[:, 2:3] * self.keep + (p - self.trace[:, 0:1]).clamp(min=0)).clamp(max=1)
        self.trace = torch.cat([torch.where(lit, p, old), torch.where(lit, p, self.trace[:, 1:2]), fresh], 1)
        self.keep = 1.0

        grid = self.grid
        tr4 = self.trace[:, 0:1].expand(4, 1, SRC_H, SRC_W)
        g = torch.zeros_like(self.uv)
        for tap in self.taps:
            s = _sample(tr4, grid + tap)
            g = g + torch.cat([s[0:1] - s[1:2], s[2:3] - s[3:4]], 1)
        g = g * (0.5 / GRADIENT_STEPS)
        # sampling toward the hit moves the picture away from it: a bulge
        uv2 = self.uv + push * PUSH_AMOUNT * g
        tp = _sample(self.trace[:, 0:2], grid)
        lg = g.norm(dim=1, keepdim=True)
        n = g / lg.clamp(min=1e-3) * _smoothstep(0.0, RIPPLE_EDGE, lg)
        uv2 = uv2 + ripple * RIPPLE_AMOUNT * n * torch.sin(RIPPLE_FREQ * tp[:, 1:2] + RIPPLE_SPEED * (time % 1000)) * tp[:, 0:1]
        # mix(prev(uv2), cur(uv2), fade * weight(uv2)): whole, both pictures are this size, so mixing first samples the same
        f = min(1.0, max(0.0, fade))
        g2 = (uv2 * 2 - 1).permute(0, 2, 3, 1)
        if self.weight is None:
            col = _sample(self.prev * (1 - f) + self.cur * f, g2)
        else:   # the weight is sampled where the picture is, so a patch moves with it
            k = f * _sample(self.weight, g2)
            col = _sample(self.prev, g2) * (1 - k) + _sample(self.cur, g2) * k
        shown = col * (1 + (CLOAK_FLOOR + CLOAK_LIGHT * tp[:, 0:1] - 1) * reveal)
        shown = shown * (1 + FLASH * luma(_sample(pulse, grid)) * max(push, ripple))
        return col.clamp(0, 1), shown.clamp(0, 1)


class HoldScreen:
    """screen.ts's tick for the frames of a mood that holds, one call per video frame. The sidecar is the Dream, stepped as
    server.py steps it (dt from the clock between steps, 1/30 after a reset), and it answers on the frame it is asked:
    offline nothing is in flight. Frames that do not hold are dreamt by the caller (the old path), which tells this screen
    with answered(), as the live screen sees those answers too."""

    def __init__(self, dream, fps):
        self.d, self.fps = dream, fps
        self.mover = Mover(dream.w, dream.h)
        self.holding, self.hold_s, self.has, self.prev_luma, self.repaints = False, 0.0, False, -1.0, 0
        self.pending_reset, self.last_sight = True, False   # a new connection: its first answer starts the dream again
        # full_at (the last full ask: the hold counts from it), cur_at, step_at: frames
        self.full_at, self.sent_worlds, self.sent_sight = -math.inf, '', False
        self.prev_pic = self.cur_pic = None   # the last two answers, as the dream gave them (1x3xhxw, -1..1)
        self.cur_at, self.blend, self.whole = 0, 80.0, True   # the running fade: its start, ms, and whether it is a whole picture
        self.step_at = None   # server.py's clock: the frame of the last step

    def ms(self, frames):
        """Frames as ms. Times are kept in frames and only their differences made ms, so a hold of whole frames lands on
        its frame (3333.33 ms after 6333.33 ms is a hair under 3000)."""
        return frames * 1000.0 / self.fps

    def shown_fade(self, i):
        return min(1.0, self.ms(i - self.cur_at) / self.blend) if self.cur_pic is not None else 0.0

    @staticmethod
    def pic(img):
        return (img.float().clamp(-1, 1) + 1) / 2

    def drop(self):
        self.prev_pic = self.cur_pic = None
        if self.has:
            self.mover.reset()
            self.has = False

    def seed(self):
        """Going into hold: start from the last answers, so the screen never blanks; the trace starts clean."""
        self.mover.reset()
        if self.prev_pic is not None:
            self.mover.set_picture(self.pic(self.prev_pic), 1)
        if self.cur_pic is not None:
            self.mover.set_picture(self.pic(self.cur_pic), 1)
        self.has, self.whole = self.cur_pic is not None, True

    def frame(self, i, f, src):
        """Frame i: f its DreamFrame (or None), src the pulse picture (the master's frame, or the sight's for a sight frame),
        uint8 HxWx3. → the picture on screen (1x3xhxw in 0..1) while the mood holds, else None: the caller dreams it."""
        was = self.holding
        knobs = hold_knobs(f) if f is not None else None
        self.holding = knobs is not None and knobs['hold'] > 0
        if self.holding:
            self.hold_s = knobs['hold']
        if self.holding and not was:
            self.seed()
        elif was and not self.holding:
            self.mover.reset()
            self.has = False
        if self.holding != was:
            self.prev_luma = -1.0
        shown = bare = x = None
        hit = 0.0
        if self.holding:
            # the pulse, small: it moves the picture every frame, and its brightness says whether a hit just landed
            x = torch.from_numpy(src).to(DEV).permute(2, 0, 1)[None].float() / 255
            pulse = F.interpolate(x, size=(SRC_H, SRC_W), mode='area')
            lum = mean_luma(F.interpolate(pulse, size=(LUMA_H, LUMA_W), mode='area'))
            hit = 0.0 if self.prev_luma < 0 else lum - self.prev_luma
            self.prev_luma = lum
            bare, shown = self.mover.render(pulse, self.shown_fade(i), knobs['push'], knobs['ripple'], knobs['reveal'],
                                            knobs['trace'], 1 / self.fps, float(f.get('t') or 0))
        if f is None:
            self.drop()
        elif f.get('reset') or bool(f.get('sight')) != self.last_sight:   # a new input picture: the dream starts again
            self.pending_reset = True
        self.last_sight = f is not None and bool(f.get('sight'))
        if self.holding:   # offline nothing is in flight: patching asks every frame
            kind = ask_kind(self.ms(i - self.full_at), 0.0, knobs['hold'], self.has, worlds_key(f.get('worlds') or []),
                            self.sent_worlds, bool(f.get('sight')), self.sent_sight, self.pending_reset, hit, False,
                            knobs['spot'], knobs['flow'])
            if kind:
                self.repaint(i, f, x, bare, kind, knobs)
        return shown

    def sent(self, i, f, kind='full'):
        """What screen.ts's send() notes, whatever the mode (a plain answer's ask is a full one)."""
        self.sent_worlds, self.sent_sight = worlds_key(f.get('worlds') or []), bool(f.get('sight'))
        if kind == 'full':
            self.full_at = i
        self.pending_reset = False
        self.step_at = i

    def answered(self, i, f, img):
        """A frame that did not hold was dreamt (img, the dream's answer): noted as the live screen notes a plain answer."""
        self.sent(i, f)
        self.blend = blend_ms(self.ms(i - self.cur_at)) if self.cur_pic is not None else blend_ms(0)
        self.prev_pic, self.cur_pic, self.cur_at, self.whole = self.cur_pic, img, i, True

    def repaint(self, i, f, x, bare, kind='full', knobs=None):
        """screen.ts send() in hold mode, server.py's step and the answer: the moved picture without its cloak and flash,
        dimmed, with the pulse lightened over it, is dreamt over, and the new picture fades in from what is on screen,
        whole or as a patch (answer_fade; a patch's weight from the hits since this ask and the rest's share of the time
        since the last answer)."""
        h, w = self.mover.h, self.mover.w
        comp = GROW_FROM * bare if self.has else torch.zeros(1, 3, h, w, device=DEV)
        comp = torch.maximum(comp, F.interpolate(x, size=(h, w), mode='area'))
        self.mover.mark_sent()   # the hits since the last ask are where this answer, if a patch, comes in
        reset, step_at = self.pending_reset, self.step_at
        self.sent(i, f, kind)
        if reset or step_at is None:
            self.d.reset()
            dt = 1 / 30
        else:
            dt = (i - step_at) / self.fps
        frame = (comp.clamp(0, 1) * 255 + 0.5).byte()[0].permute(1, 2, 0).contiguous().cpu().numpy()
        img = self.d.step(frame, worlds_of(f), dt, **feel_of(f))
        # the answer: what is on screen, a fade cut short included, becomes the picture this one fades from
        fade, since = self.shown_fade(i), self.ms(i - self.cur_at)
        whole, dur = answer_fade(kind, self.hold_s, fade, self.whole, self.blend, since)
        self.prev_pic, self.cur_pic = self.cur_pic, img
        patch = None if whole else (knobs['spot'], flow_rest(since / 1000, knobs['flow']))
        self.mover.set_picture(self.pic(img), fade, patch)
        self.blend, self.whole, self.has = dur, whole, True
        self.cur_at = i
        self.repaints += 1


def probe_master(path):
    out = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate',
                          '-of', 'csv=p=0', path], stdout=subprocess.PIPE, check=True, text=True).stdout.strip().split(',')
    num, den = out[2].split('/')
    return int(out[0]), int(out[1]), float(num) / float(den)


def plan_main(a):
    """--plan: every frame of a rendered master, dreamt as the studio would dream it, from a plan of one DreamFrame (or null)
    per frame (npm run render-show writes it). The frames are composited here exactly as the page does.
    With --replace only the dream is seen: black where the plan has no dream, and the dream over black where it has one
    (a sight frame dreams from the sight video, any other from the master); no glow, no stage under it."""
    plan = [json.loads(l) for l in open(a.plan, encoding='utf-8') if l.strip()]
    mw, mh, fps = probe_master(a.master)
    sw, sh = (int(v) for v in a.size.lower().split('x'))
    print(f'loading {a.model} at {sw}x{sh} ...', flush=True)
    d = Dream(a.model, (sw, sh), a.seed, a.margin, **{k: getattr(a, k) for k in FEEL})
    torch.backends.cudnn.benchmark = False   # the same plan must give the same pixels
    torch.backends.cudnn.deterministic = True
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    def decoder(path):
        return subprocess.Popen(['ffmpeg', '-v', 'error', '-i', path, '-vf', 'scale=in_color_matrix=bt709:in_range=tv,format=rgb24',
                                 '-f', 'rawvideo', '-'], stdout=subprocess.PIPE)
    dec = decoder(a.master)
    sight_dec = decoder(a.sight) if a.sight else None   # the seen clips' drawing on black, a frame per master frame
    enc = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{mw}x{mh}',
                            '-r', f'{fps}', '-i', '-', '-i', a.master, '-map', '0:v', '-map', '1:a?',
                            '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,'
                                   'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
                            '-c:v', 'libx264', '-crf', '16', '-preset', 'medium', '-colorspace', 'bt709', '-color_primaries', 'bt709',
                            '-color_trc', 'bt709', '-color_range', 'tv', '-c:a', 'copy', '-shortest', '-movflags', '+faststart', a.out],
                           stdin=subprocess.PIPE)
    size, n, prev_null, prev_sight, t0, dreamt = mw * mh * 3, len(plan), True, False, time.perf_counter(), 0
    # Hold-and-move is the Dream Studio's (its screen is --replace's); the studio's own dream ignores hold, as its page does.
    screen = HoldScreen(d, fps) if a.replace else None
    held = 0
    for i, f in enumerate(plan):
        b = dec.stdout.read(size)
        if len(b) < size:
            print(f'warning  the master has {i} frames, the plan {n}', flush=True)
            break
        frame = np.frombuffer(b, np.uint8).reshape(mh, mw, 3)
        sight = None
        if sight_dec:
            sb = sight_dec.stdout.read(size)
            if len(sb) < size:
                raise SystemExit(f'the sight video has {i} frames, the master more')
            sight = np.frombuffer(sb, np.uint8).reshape(mh, mw, 3)
        glow = f is not None and bool(f.get('sight'))
        if glow and sight is None:
            raise SystemExit('the plan has sight frames: pass --sight <video>')
        shown = screen.frame(i, f, sight if glow else frame) if screen else None   # a picture while a mood holds
        if f is None:
            out = np.zeros_like(frame) if a.replace else frame
        else:
            if shown is None:
                if f.get('reset') or prev_null or glow != prev_sight:   # a new input picture: the dream starts again
                    d.reset()
                img = d.step(sight if glow else frame, worlds_of(f), 1 / fps, **feel_of(f))
                if screen:
                    screen.answered(i, f, img)
                layer = (F.interpolate(img.float(), size=(mh, mw), mode='bicubic', align_corners=False).clamp(-1, 1) + 1) / 2
            else:   # the held picture as the pulse moved it this frame
                layer = F.interpolate(shown, size=(mh, mw), mode='bicubic', align_corners=False).clamp(0, 1)
                held += 1
            stage = torch.from_numpy(frame).to(DEV).permute(2, 0, 1)[None].float() / 255
            under = torch.zeros_like(stage) if a.replace else stage
            t = min(1.0, max(0.0, float(f.get('through') or 0)))
            if t > 0 and not glow and not a.replace:
                layer = (1 - t) * layer + t * torch.maximum(layer, stage)
            k = min(1.0, max(0.0, float(f.get('mix') or 0)))
            m = stage_mask(mw, mh, f.get('region'))
            k = k if m is None else k * m[None, None]
            if glow and not a.replace:   # the dream of the sight lights the stage: never darkens it, nothing else on the stage changes
                layer = torch.maximum(stage, layer)
            res = under * (1 - k) + layer * k
            prev_sight = glow
            out = (res.clamp(0, 1) * 255 + 0.5).byte()[0].permute(1, 2, 0).contiguous().cpu().numpy()
            dreamt += 1
        prev_null = f is None
        if f is None:
            prev_sight = False
        enc.stdin.write(out.tobytes())
        if (i + 1) % 300 == 0 or i + 1 == n:
            rate = (i + 1) / (time.perf_counter() - t0)
            more = f', {held} held, {screen.repaints} painted' if held else ''
            print(f'dream frame {i + 1}/{n}  {rate:.1f} fps  ETA {(n - i - 1) / rate:.0f} s  ({dreamt} dreamt{more})', flush=True)
    enc.stdin.close()
    dec.stdout.close()
    if enc.wait() != 0:
        raise SystemExit('ffmpeg could not write the dream video')
    dec.wait()
    if sight_dec:
        sight_dec.stdout.close()
        sight_dec.wait()
    more = f' ({held} held, {screen.repaints} painted)' if held else ''
    print(f'dream done: {a.out}  {n} frames, {dreamt} dreamt{more}, {n / (time.perf_counter() - t0):.1f} fps', flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('src', nargs='?')
    ap.add_argument('--plan', help='a jsonl of one DreamFrame (or null) per frame of --master: dream the whole master')
    ap.add_argument('--master', help='with --plan: the rendered video to dream over')
    ap.add_argument('--sight', help='with --plan: the sight video (render-show writes it), a frame per master frame: the input of the plan frames with sight: true')
    ap.add_argument('--replace', action='store_true', help='with --plan: only the dream is seen, black where no mood plays; the master is only its input')
    ap.add_argument('--from', dest='t0', type=float, default=0)
    ap.add_argument('--to', dest='t1', type=float, default=10)
    ap.add_argument('--out', required=True)
    ap.add_argument('--model', default='sd-turbo', choices=list(MODELS))
    ap.add_argument('--size', default='640x384', help="the dream's own size, without its margin")
    ap.add_argument('--margin', type=int, default=64, help='black margin the model dreams into and we cut away')
    ap.add_argument('--fps', type=int, default=30)
    ap.add_argument('--world', default=DEFAULT_WORLDS[0], help='the prompt the dream leans toward')
    ap.add_argument('--hit', type=float, default=0.2, help='added to strength on an attack, falling with it')
    ap.add_argument('--loud', type=float, default=0.5, help='added drift, radians a second, when loud')
    ap.add_argument('--look', default='dream', choices=['dream', 'under'])
    ap.add_argument('--sbs', action='store_true', help='the show on the left, the dream on the right')
    ap.add_argument('--seed', type=int, default=7)
    for k, (v, h) in FEEL.items():
        ap.add_argument('--' + k.replace('_', '-'), dest=k, type=float, default=None, help=f'{h} (default {v})')
    a = ap.parse_args()
    if a.plan:
        if not a.master:
            ap.error('--plan needs --master')
        return plan_main(a)
    if not a.src:
        ap.error('a source video, or --plan with --master')

    sw, sh = (int(v) for v in a.size.lower().split('x'))
    dur = a.t1 - a.t0
    n = int(round(dur * a.fps))
    print(f'loading {a.model} at {sw}x{sh} ...', flush=True)
    d = Dream(a.model, (sw, sh), a.seed, a.margin, **{k: getattr(a, k) for k in FEEL})
    loud, hit = audio_drives(a.src, a.t0, dur, a.fps)

    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    silent = a.out + '.silent.mp4'
    ow = W * 2 if a.sbs else W
    enc = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{ow}x{H}',
                            '-r', f'{a.fps}', '-i', '-', '-c:v', 'libx264', '-crf', '16', '-preset', 'medium',
                            '-pix_fmt', 'yuv420p', silent], stdin=subprocess.PIPE)
    core_ms = []
    for i, frame in enumerate(ffmpeg_frames(a.src, a.t0, dur, a.fps)):
        if i >= n:
            break
        lo, hi = float(loud[i]), float(hit[i])
        torch.cuda.synchronize()
        t_start = time.perf_counter()
        img = d.step(frame, [(a.world, 1.0)], 1 / a.fps, strength=d.feel['strength'] + a.hit * hi,
                     drift=d.feel['drift'] + a.loud * lo)
        torch.cuda.synchronize()
        core_ms.append((time.perf_counter() - t_start) * 1000)
        img = to_rgb(img, W, H)
        if a.look == 'under':
            img = np.maximum((img.astype(np.float32) * 0.9).astype(np.uint8), frame)
        out = np.concatenate([frame, img], axis=1) if a.sbs else img
        enc.stdin.write(np.ascontiguousarray(out).tobytes())
        if i % 30 == 0:
            print(f'frame {i}/{n}  {core_ms[-1]:.1f} ms  loud {lo:.2f} hit {hi:.2f}', flush=True)
    enc.stdin.close()
    enc.wait()
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', silent, '-ss', f'{a.t0}', '-t', f'{dur}', '-i', a.src,
                    '-map', '0:v', '-map', '1:a?', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', a.out],
                   check=True)
    os.remove(silent)
    ms = np.array(core_ms[5:] or core_ms)
    print(f'done: {a.out}  dream step {np.median(ms):.1f} ms median, p95 {np.percentile(ms, 95):.1f} ms '
          f'= {1000 / np.median(ms):.0f} fps live', flush=True)


if __name__ == '__main__':
    sys.exit(main())
