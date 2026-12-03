"""Dream: a one-step diffusion model dreams over a show, frame by frame, at a pace live playback can keep.

  python scripts/dream/dream.py <show.mp4> --from 190 --to 205 --out renders/dream.mp4
      [--model sd-turbo|sdxl-turbo] [--size 768x448] [--worlds "a|b|c"] [--world-secs 5] [--fade 2.5]
      [--fps 30] [--look dream|under] [--sbs] [--seed 7] [feel knobs, see --help]

The dream is a latent that persists between frames: it never restarts, so it does not flicker. Each frame:
  z     = the dream, pulled toward the show's frame where something was newly drawn (an attack) or where it is lit
  D     = the model's one-step denoise of z, at a strength an attack raises and its aftermath lets fall
  dream = dream + rate * (D - dream), the rate high where the frame changed and low elsewhere: a quiet settling
The noise is one fixed field slowly rotated toward a second, so the dream drifts even in a held chord, and the prompt
walks through 'worlds' that cross-fade, so one dream turns into the next without a cut. Dream.step is the whole frame;
server.py runs the same step for the studio.
"""
import argparse, math, os, subprocess, sys, time

import numpy as np
import torch
import torch.nn.functional as F

MODELS = {
    'sd-turbo': ('stabilityai/sd-turbo', 'madebyollin/taesd', False),
    'sdxl-turbo': ('stabilityai/sdxl-turbo', 'madebyollin/taesdxl', True),
}
W, H = 1280, 720
DEV = 'cuda'

DEFAULT_WORLDS = [
    'macro photograph of glowing ink smoke blooming in dark water, soft light, depth of field',
    'molten amber glass flowing and dripping, warm backlight, macro photograph, bokeh',
    'frost crystals and moonlight spreading over dark glass, macro photograph, delicate',
    'a surreal dream, a glowing forest of glass reeds under a dark violet sky, mist, cinematic photograph',
    'silk ribbons turning into aurora over black water, surreal dream, soft light',
]

# The feel, per frame at 30 fps. Names match the CLI flags.
FEEL = {
    'strength': (0.62, 'denoise strength in a quiet moment: how far the model may wander from the show'),
    'strength_hit': (0.2, 'added on an attack, falling with it'),
    'keep': (0.4, 'how much of the last dream goes back in (glue); more drifts into the model\'s own look'),
    'rate': (0.45, 'how fast the dream follows the model in a quiet patch'),
    'rate_new': (0.5, 'added where something was newly drawn'),
    'drift': (0.10, 'noise rotation in radians a second, quiet'),
    'drift_loud': (0.5, 'added radians a second when loud'),
    'flow': (1.0, "how far the dream is carried along the show's own motion (optical flow); 0 leaves it in place"),
}
FLOW_W, FLOW_H = 320, 180


class Dream:
    def __init__(self, model='sd-turbo', size=(640, 384), seed=7, worlds=None, world_secs=5.0, fade=2.5, fps=30,
                 margin=64, graph=True, **feel):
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
        self.fps, self.world_secs, self.fade = fps, world_secs, fade
        self.set_worlds(worlds or DEFAULT_WORLDS)
        self.reset()

    def reset(self):
        self.dream, self.prev_lum, self.prev_gray, self.phase = None, None, None, 0.0

    def set_worlds(self, worlds):
        self.worlds = list(worlds)
        for w in self.worlds:
            self.embed(w)

    @torch.no_grad()
    def embed(self, prompt):
        if prompt not in self.cache:
            if self.xl:
                pe, _, pooled, _ = self.pipe.encode_prompt(prompt=prompt, device=DEV, num_images_per_prompt=1,
                                                           do_classifier_free_guidance=False)
                self.cache[prompt] = (pe, pooled)
            else:
                pe, _ = self.pipe.encode_prompt(prompt, DEV, 1, False)
                self.cache[prompt] = (pe, None)
        return self.cache[prompt]

    def cond_at(self, t):
        """The worlds in turn, each held world_secs and cross-faded into the next over its last `fade` seconds."""
        n = len(self.worlds)
        wi = int(t // self.world_secs) % n
        f = (t - (t // self.world_secs) * self.world_secs - (self.world_secs - self.fade)) / self.fade
        f = float(np.clip(f, 0, 1))
        f = f * f * (3 - 2 * f)
        c0, c1 = self.embed(self.worlds[wi]), self.embed(self.worlds[(wi + 1) % n])
        return (torch.lerp(c0[0], c1[0], f), None if c0[1] is None else torch.lerp(c0[1], c1[1], f)), wi, f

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
    def step(self, frame, t, loud=0.0, hit=0.0):
        """One show frame (uint8 HxWx3, any size) at song time t → the dream as a float tensor 1x3xhxw in -1..1."""
        k = self.feel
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
        self.phase += (k['drift'] + k['drift_loud'] * loud) / self.fps
        cond, self.world, self.fade_at = self.cond_at(t)
        den = self.denoise(z, min(0.95, k['strength'] + k['strength_hit'] * hit), cond)
        self.dream = self.dream + (k['rate'] + k['rate_new'] * m_new).clamp(0, 1) * (den - self.dream)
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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('src')
    ap.add_argument('--from', dest='t0', type=float, default=0)
    ap.add_argument('--to', dest='t1', type=float, default=10)
    ap.add_argument('--out', required=True)
    ap.add_argument('--model', default='sd-turbo', choices=list(MODELS))
    ap.add_argument('--size', default='640x384', help="the dream's own size, without its margin")
    ap.add_argument('--margin', type=int, default=64, help='black margin the model dreams into and we cut away')
    ap.add_argument('--fps', type=int, default=30)
    ap.add_argument('--worlds', default='|'.join(DEFAULT_WORLDS))
    ap.add_argument('--world-secs', type=float, default=5.0)
    ap.add_argument('--fade', type=float, default=2.5)
    ap.add_argument('--look', default='dream', choices=['dream', 'under'])
    ap.add_argument('--sbs', action='store_true', help='the show on the left, the dream on the right')
    ap.add_argument('--seed', type=int, default=7)
    for k, (v, h) in FEEL.items():
        ap.add_argument('--' + k.replace('_', '-'), dest=k, type=float, default=None, help=f'{h} (default {v})')
    a = ap.parse_args()

    sw, sh = (int(v) for v in a.size.lower().split('x'))
    dur = a.t1 - a.t0
    n = int(round(dur * a.fps))
    print(f'loading {a.model} at {sw}x{sh} ...', flush=True)
    d = Dream(a.model, (sw, sh), a.seed, [w.strip() for w in a.worlds.split('|') if w.strip()], a.world_secs, a.fade,
              a.fps, a.margin, **{k: getattr(a, k) for k in FEEL})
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
        img = d.step(frame, i / a.fps, lo, hi)
        torch.cuda.synchronize()
        core_ms.append((time.perf_counter() - t_start) * 1000)
        img = to_rgb(img, W, H)
        if a.look == 'under':
            img = np.maximum((img.astype(np.float32) * 0.9).astype(np.uint8), frame)
        out = np.concatenate([frame, img], axis=1) if a.sbs else img
        enc.stdin.write(np.ascontiguousarray(out).tobytes())
        if i % 30 == 0:
            print(f'frame {i}/{n}  {core_ms[-1]:.1f} ms  loud {lo:.2f} hit {hi:.2f} world {d.world} fade {d.fade_at:.2f}',
                  flush=True)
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
