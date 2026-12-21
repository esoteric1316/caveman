import { lookDefines } from './look';

export const VERTEX_SHADER = `
attribute vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`;

/**
 * The whole eye in one fragment shader: almond lids, sclera shading, textured
 * iris, pupil and highlight, then the VHS treatment (cool chromatic split,
 * scanlines, grain, tracking streak, flicker). WebGL 1 / GLSL ES 1.0.
 */
export const FRAGMENT_SHADER = `
precision highp float;
uniform vec2 u_res;
uniform vec2 u_center;
uniform float u_halfW;
uniform float u_dpr;
uniform float u_time;
uniform vec2 u_gaze;
uniform float u_openU;
uniform float u_openL;
uniform float u_pupil;
uniform float u_tilt;
uniform vec2 u_shift;
uniform float u_vhs;
uniform float u_noise;
uniform float u_flicker;
uniform float u_seed;
uniform vec2 u_streak;
uniform float u_opaque;
${lookDefines()}

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) { v += a * vnoise(p); p *= 2.03; a *= 0.5; }
  return v;
}

float lidShape(float x) { return pow(clamp(1.0 - x * x, 0.0, 1.0), 0.82); }
float upperOpenY(float x) { return UPPER_H * lidShape(x) * (1.0 + 0.05 * x); }
float lowerOpenY(float x) { return -LOWER_H * lidShape(x) * (1.0 - 0.06 * x); }
float closedY(float x) { return -0.07 * lidShape(x); }
float upperY(float x) { return mix(closedY(x), upperOpenY(x), u_openU); }
float lowerY(float x) { return mix(closedY(x), lowerOpenY(x), u_openL); }

vec2 toEye(vec2 frag) {
  vec2 p = (frag - u_center) / u_halfW - u_shift;
  float c = cos(u_tilt);
  float s = sin(u_tilt);
  return mat2(c, -s, s, c) * p;
}

// Signed distances (eye units) to the upper and lower lid edges; positive inside.
vec2 lidDist(vec2 p) {
  float e = 0.01;
  float du = (upperY(p.x + e) - upperY(p.x - e)) / (2.0 * e);
  float dl = (lowerY(p.x + e) - lowerY(p.x - e)) / (2.0 * e);
  return vec2((upperY(p.x) - p.y) / sqrt(1.0 + du * du), (p.y - lowerY(p.x)) / sqrt(1.0 + dl * dl));
}

vec2 irisCenter() { return u_gaze * GAZE_RANGE; }

vec2 irisLocal(vec2 p) {
  vec2 q = p - irisCenter();
  q.x /= (1.0 - 0.16 * abs(u_gaze.x));
  return q;
}

// Cheap brightness of the eye, used for the chromatic ghosts.
float eyeLum(vec2 p, float aa) {
  vec2 d = lidDist(p);
  float inside = smoothstep(-aa, aa, min(min(d.x, d.y), (1.0 - abs(p.x)) * 0.5));
  float iris = 1.0 - smoothstep(IRIS_R - aa, IRIS_R + aa, length(irisLocal(p)));
  return inside * (0.85 - 0.7 * iris);
}

// Premultiplied eye layer.
vec4 eyeLayer(vec2 p, float aa) {
  vec2 d = lidDist(p);
  float su = d.x;
  float sl = d.y;
  float ax = abs(p.x);
  float inside = smoothstep(-aa, aa, min(min(su, sl), (1.0 - ax) * 0.5));

  // Sclera: off-white, shaded toward the corners and under the lids.
  vec3 col = SCLERA;
  col = mix(col, SCLERA_SHADE, smoothstep(0.25, 1.0, ax) * 0.55);
  col *= mix(0.55, 1.0, smoothstep(0.0, 0.18, su));
  col *= mix(0.8, 1.0, smoothstep(0.0, 0.07, sl));
  col *= 1.0 - 0.1 * smoothstep(0.0, 1.0, length(p * vec2(0.8, 1.6)));

  // Iris: dark charcoal with fine radial texture and a darker limbal ring.
  vec2 q = irisLocal(p);
  float r = length(q);
  vec2 dir = q / max(r, 1e-4);
  float pr = PUPIL_R * u_pupil;
  float fib = fbm(dir * 5.5 + vec2(r * 2.0, -r * 1.5));
  float fib2 = vnoise(dir * 18.0 + r * 3.0);
  vec3 iris = IRIS * (0.78 + 0.34 * fib + 0.14 * fib2);
  iris = mix(iris * 1.1, iris, smoothstep(pr, pr * 1.9, r));
  iris = mix(iris, IRIS_DARK, smoothstep(IRIS_R * 0.7, IRIS_R, r));
  iris *= mix(0.5, 1.0, smoothstep(0.0, 0.14, su));
  float irisMask = 1.0 - smoothstep(IRIS_R - aa, IRIS_R + aa, r);
  col = mix(col, iris, irisMask);

  // Pupil and its single sharp highlight at the upper right.
  float pupilMask = 1.0 - smoothstep(pr - aa * 1.2, pr + aa * 1.2, r);
  col = mix(col, PUPIL, pupilMask);
  vec2 hp = irisCenter() + vec2(pr * 0.62 + 0.03, pr * 0.62 + 0.035);
  float hl = 1.0 - smoothstep(HIGHLIGHT_R - aa, HIGHLIGHT_R + aa * 0.6, length(p - hp));
  col = mix(col, HIGHLIGHT, hl * 0.95 * smoothstep(0.0, 0.03, su));

  vec4 acc = vec4(col * inside, inside);

  // Thin dark lid outline (heavier upper lash line), fading at the corners.
  float sh = lidShape(p.x);
  float corner = 1.0 - smoothstep(0.985, 1.012, ax);
  float tU = 0.02 * (0.35 + 0.65 * sh) + 0.004;
  float lineU = 1.0 - smoothstep(tU - aa, tU + aa, abs(su + tU * 0.35));
  float tL = 0.009 * (0.4 + 0.6 * sh) + 0.003;
  float lineL = (1.0 - smoothstep(tL - aa, tL + aa, abs(sl + tL * 0.3))) * 0.75;
  float ln = max(lineU, lineL) * corner;
  acc = acc * (1.0 - ln) + vec4(LID_LINE * ln, ln);

  // Faint upper-lid crease.
  float creaseY = upperOpenY(p.x) * mix(1.0, u_openU, 0.35) + 0.11 * pow(sh, 0.6);
  float cr = (1.0 - smoothstep(0.0035, 0.0035 + aa * 1.5, abs(p.y - creaseY)))
    * smoothstep(0.82, 0.25, ax) * 0.2 * (1.0 - inside);
  acc = acc * (1.0 - cr) + vec4(ACCENT * cr, cr);
  return acc;
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  float aa = 1.2 / u_halfW;

  // Tracking streak: a thin horizontal band that jitters the image sideways.
  float band = exp(-pow((frag.y - u_streak.x) / (2.5 * u_dpr), 2.0)) * u_streak.y;
  float wide = exp(-pow((frag.y - u_streak.x) / (14.0 * u_dpr), 2.0)) * u_streak.y;
  vec2 sp = frag + vec2((hash(vec2(floor(frag.y / u_dpr), u_seed)) - 0.5) * 14.0 * u_dpr * band + 3.0 * u_dpr * wide, 0.0);
  vec2 p = toEye(sp);

  vec4 eye = eyeLayer(p, aa);

  // Background: deep navy, slightly lighter in the middle, with blue-violet mottling.
  vec2 uv = (frag - 0.5 * u_res) / u_res.y;
  vec3 bg = mix(BG_CENTER, BG_EDGE, smoothstep(0.0, 0.9, length(uv)));
  bg += (fbm(frag / (u_halfW * 0.35) + vec2(u_time * 0.02, 0.0)) - 0.5) * 0.018 * vec3(0.55, 0.52, 0.9);
  bg *= u_opaque;

  vec3 col = bg * (1.0 - eye.a) + eye.rgb;
  float alpha = u_opaque * (1.0 - eye.a) + eye.a;

  // Faint cool chromatic split at bright edges (blue-violet one side, cold grey-cyan the other).
  float shift = (0.0035 + 0.006 * wide) * u_vhs;
  float base = eyeLum(p, aa);
  float gL = eyeLum(p + vec2(shift, 0.0), aa);
  float gR = eyeLum(p - vec2(shift, 0.0), aa);
  vec3 fringe = max(gL - base, 0.0) * vec3(0.28, 0.33, 0.62) * 0.55
              + max(gR - base, 0.0) * vec3(0.4, 0.5, 0.6) * 0.4;
  col += fringe;
  alpha = max(alpha, max(max(gL - base, gR - base), 0.0) * 0.5);

  // Streak brightening.
  col += band * 0.08 * ACCENT_LIGHT * hash(frag * 0.37 + u_seed) * alpha;

  // Scanlines.
  float scan = 0.5 + 0.5 * cos(frag.y * 3.14159 / (1.5 * u_dpr));
  col *= 1.0 - u_vhs * 0.1 * scan;

  // Film grain with a muted blue-violet tint, stronger in the error state.
  float g = hash(frag + fract(u_seed * 7.13) * vec2(97.0, 13.0)) - 0.5;
  col += g * (0.03 + 0.045 * u_vhs + 0.22 * u_noise) * vec3(0.8, 0.82, 1.0) * alpha;

  // Static lines when offline / in error.
  float lineNoise = step(1.0 - 0.025 * u_noise, hash(vec2(floor(frag.y / (2.0 * u_dpr)), u_seed)));
  col += lineNoise * u_noise * 0.18 * ACCENT_LIGHT * hash(frag + u_seed) * alpha;

  // Light flicker and vignette.
  col *= 1.0 + u_flicker;
  col *= mix(1.0, 0.72, smoothstep(0.45, 1.3, length(uv)) * u_opaque);

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), clamp(alpha, 0.0, 1.0));
}
`;
