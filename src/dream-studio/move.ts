/**
 * Hold-and-move, the WebGL2 part: a painted picture (two of them, cross-fading) is moved every animation frame by the
 * pulse: hits leave a TRACE (max of the faded trace and the pulse's brightness) that pushes the picture away, runs rings
 * out through it and lights it under a cloak. Textures and framebuffers are made once and reused. No WebGL2: createMover()
 * is null. A new picture fades in from what is on screen, a cross-fade cut short included (it is frozen into the previous
 * picture), so a quick repaint never jumps. The browser keeps only so many contexts: `lost` says it took this one back.
 */
import { decay } from './move-logic';

export const OUT_W = 640, OUT_H = 360;
/** the pulse (move source) and the trace are this size */
export const SRC_W = 320, SRC_H = 180;
/** how far a full push moves the picture, in picture widths per unit of trace gradient */
export const PUSH_AMOUNT = 0.035;
/** how far a full ripple moves the picture, same unit */
export const RIPPLE_AMOUNT = 0.012;
/** ring spacing (radians per unit of a mark's peak brightness) and ring speed (radians per second) */
export const RIPPLE_FREQ = 60, RIPPLE_SPEED = 14;
/** below this trace slope the rings fade out, so an evenly lit area does not slide as one block */
export const RIPPLE_EDGE = 0.02;
/** the trace's slope is averaged over GRADIENT_STEPS steps of GRADIENT_TEXELS trace texels either side: a blurred gradient,
    so a hit bulges the picture smoothly over about a dozen texels instead of folding a seam along its edge */
export const GRADIENT_TEXELS = 1, GRADIENT_STEPS = 12;
/** the cloak: how dark the picture stays (reveal 1), and how much a unit of trace lights it */
export const CLOAK_FLOOR = 0.06, CLOAK_LIGHT = 1.5;
/** how much a lit pulse pixel flashes the picture, at push or ripple 1 */
export const FLASH = 0.6;
/** the longest step the trace decays by, so a stalled tab does not wipe it oddly */
const MAX_DT = 0.1;

/** a number as a GLSL float, so a tuned constant never turns into an int */
const fl = (x: number): string => (Number.isInteger(x) ? x.toFixed(1) : String(x));

export interface MoveParams { fade: number; push: number; ripple: number; reveal: number; trace: number; dt: number; time: number }
export interface Mover {
  readonly canvas: HTMLCanvasElement;
  /** the browser took the context back: make a new mover */
  readonly lost: boolean;
  /** a new picture: what is on screen (the previous picture `fade` of the way, 0..1, to the current one) becomes the
      previous, and the screen's fade runs from it to this */
  setPicture(bmp: ImageBitmap, fade: number): void;
  /** one animation frame: `pulse` is the 320x180 move source */
  render(pulse: HTMLCanvasElement, p: MoveParams): void;
  /** the moved picture of the last frame without the cloak and the flash, handed to `draw` (a repaint grows from all of
      it, not only the lit marks); the shown frame is put back after */
  bare(draw: (c: HTMLCanvasElement) => void): void;
  /** forget the pictures and the trace: black */
  reset(): void;
}

const VERT = `#version 300 es
uniform float uFlip;
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = vec2(p.x, mix(p.y, 1.0 - p.y, uFlip));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const LUMA = 'float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }';

// trace (r) = max(trace * decay, pulse luma); peak (g) = the pulse's brightness when it last lit here, held while the mark fades
const TRACE_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uTrace, uPulse;
uniform float uK;
in vec2 vUv;
out vec4 o;
${LUMA}
void main() {
  vec4 old = texture(uTrace, vUv);
  float k = old.r * uK, p = luma(texture(uPulse, vUv).rgb);
  o = p >= k ? vec4(p, p, 0.0, 1.0) : vec4(k, old.g, 0.0, 1.0);
}`;

// what is on screen before the move: the previous picture part-way to the current one
const FREEZE_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uPrev, uCur;
uniform float uFade;
in vec2 vUv;
out vec4 o;
void main() { o = vec4(mix(texture(uPrev, vUv).rgb, texture(uCur, vUv).rgb, uFade), 1.0); }`;

const MAIN_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uPrev, uCur, uPulse, uTrace;
uniform float uFade, uPush, uRipple, uReveal, uFlash, uTime;
uniform vec2 uTexel;
in vec2 vUv;
out vec4 o;
${LUMA}
float tr(vec2 uv) { return texture(uTrace, uv).r; }
void main() {
  // the trace's slope (it points up the trace, toward the hit), averaged over a few texels: a blurred gradient
  vec2 g = vec2(0.0);
  for (int k = 1; k <= ${GRADIENT_STEPS}; k++) {
    float d = float(k) * ${fl(GRADIENT_TEXELS)};
    vec2 ex = vec2(uTexel.x * d, 0.0), ey = vec2(0.0, uTexel.y * d);
    g += vec2(tr(vUv + ex) - tr(vUv - ex), tr(vUv + ey) - tr(vUv - ey));
  }
  g *= 0.5 / ${fl(GRADIENT_STEPS)};
  // sampling toward the hit moves the picture away from it: a bulge
  vec2 uv2 = vUv + uPush * ${fl(PUSH_AMOUNT)} * g;
  vec2 tp = texture(uTrace, vUv).rg;
  // rings: the phase follows the mark's held peak and time, so they run out from the hit; none where the trace is flat
  float lg = length(g);
  vec2 n = g / max(lg, 1e-3) * smoothstep(0.0, ${fl(RIPPLE_EDGE)}, lg);
  uv2 += uRipple * ${fl(RIPPLE_AMOUNT)} * n * sin(${fl(RIPPLE_FREQ)} * tp.g + ${fl(RIPPLE_SPEED)} * uTime) * tp.r;
  vec3 col = mix(texture(uPrev, uv2).rgb, texture(uCur, uv2).rgb, uFade);
  col *= mix(1.0, ${fl(CLOAK_FLOOR)} + ${fl(CLOAK_LIGHT)} * tp.r, uReveal);
  col *= 1.0 + ${fl(FLASH)} * uFlash * luma(texture(uPulse, vUv).rgb) * max(uPush, uRipple);
  o = vec4(col, 1.0);
}`;

export function createMover(): Mover | null {
  const canvas = document.createElement('canvas');
  canvas.width = OUT_W; canvas.height = OUT_H;
  // A lost context is not waited for (no preventDefault): the screen sees `lost` and makes a new mover.
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
  if (!gl) return null;

  const program = (frag: string): WebGLProgram => {
    const p = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, frag]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link');
    return p;
  };
  const tex = (w: number, h: number, half: boolean): WebGLTexture => {
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    if (half) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    return t;
  };
  const target = (w: number, h: number, half: boolean) => {
    const t = tex(w, h, half), f = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { t, f, ok: gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE };
  };

  let traceProg: WebGLProgram, freezeProg: WebGLProgram, mainProg: WebGLProgram;
  try { traceProg = program(TRACE_FRAG); freezeProg = program(FREEZE_FRAG); mainProg = program(MAIN_FRAG); } catch { return null; }

  // The trace wants more than 8 bits (it decays slowly): half floats where they can be drawn to, else bytes.
  const half = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
  let pair = [target(SRC_W, SRC_H, half), target(SRC_W, SRC_H, half)];
  if (!pair.every((x) => x.ok)) pair = [target(SRC_W, SRC_H, false), target(SRC_W, SRC_H, false)];
  let read = 0;   // pair[read] holds the trace
  // What was on screen when a new picture came, at the screen's size: two, so one is drawn while the other is read.
  const frozen = [target(OUT_W, OUT_H, false), target(OUT_W, OUT_H, false)];
  const blackT = tex(1, 1, false), picT = tex(1, 1, false), pulseTex = tex(SRC_W, SRC_H, false);
  gl.bindTexture(gl.TEXTURE_2D, blackT);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
  let prevT = blackT, curT = blackT, last: MoveParams | null = null;   // prevT: black or a frozen one; curT: black or picT
  const clearTrace = () => {
    for (const x of pair) { gl.bindFramebuffer(gl.FRAMEBUFFER, x.f); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };
  const bind = (unit: number, t: WebGLTexture) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); };
  const u = (p: WebGLProgram, n: string) => gl.getUniformLocation(p, n);
  const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
  clearTrace();
  gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);

  const setPicture = (bmp: ImageBitmap, fade: number) => {
    // What is on screen now (the previous picture part-way to the current one) is frozen into the previous picture.
    const dst = frozen[0].t === prevT ? frozen[1] : frozen[0];
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.f); gl.viewport(0, 0, OUT_W, OUT_H);
    gl.useProgram(freezeProg);
    bind(0, prevT); bind(1, curT);
    gl.uniform1i(u(freezeProg, 'uPrev'), 0); gl.uniform1i(u(freezeProg, 'uCur'), 1);
    gl.uniform1f(u(freezeProg, 'uFade'), clamp01(fade)); gl.uniform1f(u(freezeProg, 'uFlip'), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    prevT = dst.t;
    // The current picture is in the frozen one now, so its texture takes the new picture.
    gl.bindTexture(gl.TEXTURE_2D, picT);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
    curT = picT;
  };

  // The picture pass: shown with the cloak and the flash, or bare without them.
  const picture = (p: MoveParams, shown: boolean) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, OUT_W, OUT_H);
    gl.useProgram(mainProg);
    bind(0, prevT); bind(1, curT); bind(2, pulseTex); bind(3, pair[read].t);
    for (const [n, i] of [['uPrev', 0], ['uCur', 1], ['uPulse', 2], ['uTrace', 3]] as const) gl.uniform1i(u(mainProg, n), i);
    gl.uniform1f(u(mainProg, 'uFlip'), 1);
    gl.uniform1f(u(mainProg, 'uFade'), clamp01(p.fade));
    gl.uniform1f(u(mainProg, 'uPush'), p.push); gl.uniform1f(u(mainProg, 'uRipple'), p.ripple);
    gl.uniform1f(u(mainProg, 'uReveal'), shown ? p.reveal : 0); gl.uniform1f(u(mainProg, 'uFlash'), shown ? 1 : 0);
    gl.uniform1f(u(mainProg, 'uTime'), p.time % 1000);
    gl.uniform2f(u(mainProg, 'uTexel'), 1 / SRC_W, 1 / SRC_H);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const render = (pulse: HTMLCanvasElement, p: MoveParams) => {
    bind(2, pulseTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, pulse);
    // trace pass
    const dst = pair[1 - read];
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.f); gl.viewport(0, 0, SRC_W, SRC_H);
    gl.useProgram(traceProg);
    bind(3, pair[read].t);
    gl.uniform1i(u(traceProg, 'uTrace'), 3); gl.uniform1i(u(traceProg, 'uPulse'), 2);
    gl.uniform1f(u(traceProg, 'uK'), decay(Math.min(MAX_DT, Math.max(0, p.dt)), p.trace));
    gl.uniform1f(u(traceProg, 'uFlip'), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    read = 1 - read;
    last = p;
    picture(p, true);
  };

  const bare = (draw: (c: HTMLCanvasElement) => void) => {
    if (last) picture(last, false);
    draw(canvas);
    if (last) picture(last, true);
  };

  const reset = () => { prevT = curT = blackT; clearTrace(); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); };
  return { canvas, get lost() { return gl.isContextLost(); }, setPicture, render, bare, reset };
}
