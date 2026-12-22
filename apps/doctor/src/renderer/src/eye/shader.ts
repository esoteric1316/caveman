import { lookDefines } from './look';

export const VERTEX_SHADER = `
attribute vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`;

/**
 * The whole eye in one fragment shader (WebGL 1 / GLSL ES 1.0), matched to the
 * reference frames:
 *  - navy/indigo background with heavy blue-violet grain, bright specks, scanlines
 *  - almond eye, wider at the outer (right) corner, thin dark lid outline,
 *    soft upper-lid shadow on a grainy bluish sclera with slight bloom
 *  - dark indigo iris with a thin violet rim, black pupil, two highlights
 *  - faint concentric vibration arcs that fade in as the eye opens wide
 *  - the crescent: the upper edge curls down toward the lower lid, leaving a
 *    glowing blue-white sliver with the pupil sitting low in it
 *  - VHS: cyan/magenta chromatic aberration, thin magenta/cyan tracking lines,
 *    horizontal glitch slices, flicker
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
uniform float u_ripple;
uniform vec2 u_crescent; // x: amount 0..1, y: cut (upper edge as a fraction of the lower lid depth)
uniform vec4 u_glitch;   // x: band center y (GL px), y: half height (px), z: shift (px), w: amount 0..1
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

// ---- Geometry --------------------------------------------------------------

// Lid profile: pointier inner (left) corner, wider outer (right) corner, rounder when wide.
float lidShape(float x) {
  float base = clamp(1.0 - x * x, 0.0, 1.0);
  float p = mix(INNER_POW, OUTER_POW, smoothstep(-0.5, 0.5, x));
  return pow(base, p * (1.0 - 0.3 * u_ripple));
}
// A lowered upper lid lies flatter (half-lidded look); a wide one is rounder.
float upperShape(float x) {
  float base = clamp(1.0 - x * x, 0.0, 1.0);
  float p = mix(INNER_POW, OUTER_POW, smoothstep(-0.5, 0.5, x));
  float flatten = mix(0.55, 1.0, smoothstep(0.35, 1.0, u_openU));
  return pow(base, p * flatten * (1.0 - 0.3 * u_ripple));
}
float upperOpenY(float x) { return UPPER_H * (1.0 + 0.15 * u_ripple) * upperShape(x); }
float lowerOpenY(float x) { return -LOWER_H * lidShape(x); }
float closedY(float x) { return -0.07 * lidShape(x); }
float lowerY(float x) { return mix(closedY(x), lowerOpenY(x), u_openL); }
float upperY(float x) {
  float u = mix(closedY(x), upperOpenY(x), u_openU);
  // Crescent: the upper edge sinks below the middle and follows the lower lid's arc.
  return mix(u, lowerY(x) * u_crescent.y, u_crescent.x);
}

// Signed distances to the upper and lower lid edges; positive inside the eye.
vec2 lidDist(vec2 p) {
  float e = 0.01;
  float du = (upperY(p.x + e) - upperY(p.x - e)) / (2.0 * e);
  float dl = (lowerY(p.x + e) - lowerY(p.x - e)) / (2.0 * e);
  return vec2((upperY(p.x) - p.y) / sqrt(1.0 + du * du), (p.y - lowerY(p.x)) / sqrt(1.0 + dl * dl));
}

vec2 toEye(vec2 frag) {
  vec2 p = (frag - u_center) / u_halfW - u_shift;
  float c = cos(u_tilt);
  float s = sin(u_tilt);
  return mat2(c, -s, s, c) * p;
}

// In the crescent the pupil sits low, inside the glowing sliver.
vec2 irisCenter() {
  float low = mix(lowerY(0.0), lowerY(0.0) * u_crescent.y, 0.5);
  return vec2(u_gaze.x * GAZE_RANGE.x, mix(u_gaze.y * GAZE_RANGE.y, low + 0.02, u_crescent.x));
}

// ---- Background --------------------------------------------------------------

vec3 background(vec2 frag) {
  vec2 uv = (frag - 0.5 * u_res) / u_res.y;
  vec3 bg = mix(BG_CENTER, BG_EDGE, smoothstep(0.0, 0.85, length(uv)));
  // Blotchy blue-violet mottling, slowly drifting.
  vec2 mp = frag / (u_halfW * 0.22) + vec2(u_time * 0.05, 0.0);
  float m = 0.65 * vnoise(mp) + 0.35 * vnoise(mp * 2.3 + 7.0);
  bg += (m - 0.5) * 0.1 * GRAIN;
  // Tiny bright specks that flicker.
  vec2 cell = floor(frag / (2.0 * u_dpr));
  float slot = floor(u_time * 10.0);
  float sp = hash(cell + vec2(slot * 0.731, slot * 1.37));
  bg += step(0.9975, sp) * 0.45 * SPECK * hash(cell * 1.7 + slot);
  return bg;
}

// ---- Vibration arcs -------------------------------------------------------------

// Faint broken concentric arcs above and below the eye; strength fades in with u_ripple.
vec4 ripples(vec2 p, float aa) {
  float ryUp = 0.16 + max(upperY(0.0), 0.05);
  float ryLo = 0.14 + max(-lowerY(0.0), 0.05);
  float ry = p.y > 0.0 ? ryUp : ryLo;
  float e = length(vec2(p.x * 0.93, p.y / ry));
  float ang = atan(p.y / ry, p.x);
  // Mostly on the diagonals around the eye, as in the reference.
  float sa = abs(sin(ang));
  float sides = smoothstep(0.15, 0.4, sa) * (1.0 - 0.7 * smoothstep(0.8, 1.0, sa));
  float acc = 0.0;
  for (int k = 0; k < 4; k++) {
    float fk = float(k);
    float wobble = 0.01 * sin(u_time * 7.0 + fk * 1.9) * u_ripple;
    float ek = 1.1 + 0.085 * fk + wobble;
    float d = abs(e - ek) * min(ry, 0.6);
    float line = 1.0 - smoothstep(0.0025, 0.0025 + aa * 1.3, d);
    // Broken, hand-drawn strokes.
    float dash = smoothstep(0.5, 0.6, vnoise(vec2(ang * 6.0 + fk * 4.3, fk * 2.0 + floor(u_time * 1.5) * 0.17)));
    float strength = u_ripple * (0.5 - 0.09 * fk);
    // One faint stroke stays near the corners even when narrowed.
    strength += (fk < 0.5 ? 0.12 : 0.0) * (1.0 - u_ripple) * smoothstep(0.4, 0.85, abs(cos(ang)));
    acc = max(acc, line * dash * strength * mix(1.0, sides, u_ripple));
  }
  return vec4(RIPPLE * acc, acc);
}

// ---- The eye -------------------------------------------------------------------

// Premultiplied eye layer (sclera, iris, pupil, highlights, outline, arcs, bloom).
vec4 eyeLayer(vec2 p, vec2 frag, float aa) {
  if (abs(p.x) > 1.6 || p.y > 1.3 || p.y < -1.1) return vec4(0.0);
  vec2 d = lidDist(p);
  float su = d.x;
  float sl = d.y;
  float ax = abs(p.x);
  float inside = smoothstep(-aa, aa, min(min(su, sl), (1.0 - ax) * 0.5));

  // Sclera: bluish off-white, grainy, darker toward the corners and under the upper lid.
  vec3 col = SCLERA;
  float corner = smoothstep(0.3, 1.0, ax);
  col = mix(col, SCLERA_SHADE, corner * 0.6);
  float grain = hash(floor(frag / (1.5 * u_dpr)) + fract(u_seed * 13.1) * 31.0);
  col *= 0.83 + 0.22 * grain;
  col *= 0.94 + 0.1 * fbm(p * vec2(4.0, 22.0) + 3.1);
  col = mix(LID_SHADOW, col, smoothstep(0.0, 0.2, su) * 0.75 + 0.25);
  col *= mix(0.72, 1.0, smoothstep(0.0, 0.07, sl));
  col *= 1.06; // slight overexposure, read as bloom
  // The crescent is luminous: brighter and colder, washed toward blue-white.
  col = mix(col, col * vec3(1.12, 1.2, 1.34) + vec3(0.04, 0.06, 0.1), u_crescent.x);

  // Iris: dark indigo with a faint purple tint, radial texture, thin violet rim.
  vec2 ic = irisCenter();
  vec2 q = p - ic;
  q.x /= (1.0 - 0.15 * abs(u_gaze.x));
  float r = length(q);
  vec2 dir = q / max(r, 1e-4);
  float pr = PUPIL_R * u_pupil * (1.0 - 0.72 * u_crescent.x);
  float fib = fbm(dir * 5.0 + vec2(r * 3.0, -r * 2.0));
  vec3 iris = mix(IRIS, IRIS_LIGHT, smoothstep(pr, IRIS_R * 0.95, r) * (0.15 + 0.4 * fib));
  iris *= 0.85 + 0.3 * grain;
  float rim = smoothstep(IRIS_R - 0.035, IRIS_R - 0.01, r) * (1.0 - smoothstep(IRIS_R - 0.01, IRIS_R + aa, r));
  iris = mix(iris, IRIS_RIM, rim * 0.55);
  iris *= mix(0.45, 1.0, smoothstep(0.0, 0.16, su));
  // The crescent is mostly light: the iris thins to a violet haze around a small pupil.
  float irisMask = (1.0 - smoothstep(IRIS_R - aa, IRIS_R + aa, r)) * (1.0 - 0.86 * u_crescent.x);
  col = mix(col, iris, irisMask);

  // Black pupil.
  float pupilMask = 1.0 - smoothstep(pr - aa * 1.5, pr + aa * 1.5, r);
  col = mix(col, PUPIL, pupilMask);

  // One bright specular dot at the upper right of the pupil, plus a tiny second one.
  vec2 h1 = ic + vec2(pr * 0.5 + 0.04, pr * 0.55 + 0.05);
  vec2 h2 = h1 + vec2(0.06, -0.055);
  float d1 = length(p - h1);
  float d2 = length(p - h2);
  float hl = 1.0 - smoothstep(HIGHLIGHT_R - aa, HIGHLIGHT_R + aa, d1);
  hl = max(hl, 0.9 * (1.0 - smoothstep(HIGHLIGHT2_R - aa, HIGHLIGHT2_R + aa, d2)));
  float halo = exp(-d1 * d1 / (HIGHLIGHT_R * HIGHLIGHT_R * 3.0)) * 0.25;
  float lidClear = smoothstep(0.0, 0.03, su) * (1.0 - u_crescent.x);
  col = mix(col, HIGHLIGHT, clamp(hl + halo, 0.0, 1.0) * lidClear);

  vec4 acc = vec4(col * inside, inside);

  // Soft bloom spilling just outside the sclera.
  float outside = max(-min(su, sl), 0.0);
  float glow = 0.16 + 0.5 * u_crescent.x;
  float bloom = exp(-outside * mix(22.0, 13.0, u_crescent.x)) * (1.0 - inside) * glow
    * step(ax, 1.05) * smoothstep(1.05, 0.7, ax);
  acc.rgb += SCLERA * vec3(0.9, 0.97, 1.12) * bloom;
  acc.a = max(acc.a, bloom);

  // Thin dark lid outline, heavier on the upper lid.
  float sh = upperShape(p.x);
  float cornerFade = 1.0 - smoothstep(0.985, 1.015, ax);
  float tU = 0.016 * (0.35 + 0.65 * sh) + 0.004;
  float lineU = 1.0 - smoothstep(tU - aa, tU + aa, abs(su + tU * 0.5));
  float tL = 0.008 * (0.4 + 0.6 * sh) + 0.003;
  float lineL = (1.0 - smoothstep(tL - aa, tL + aa, abs(sl + tL * 0.4))) * 0.8;
  float ln = max(lineU, lineL) * cornerFade * (1.0 - 0.85 * u_crescent.x);
  acc = acc * (1.0 - ln) + vec4(LID_LINE * ln, ln);

  // Faint upper-lid crease, a little above the open lid.
  float creaseY = upperOpenY(p.x) * (0.55 + 0.45 * u_openU) + 0.075 + 0.04 * sh;
  float crease = (1.0 - smoothstep(0.004, 0.004 + aa * 1.5, abs(p.y - creaseY)))
    * smoothstep(0.85, 0.35, ax) * smoothstep(0.25, 0.7, u_openU) * (1.0 - u_crescent.x)
    * (1.0 - inside) * 0.16;
  acc = acc * (1.0 - crease) + vec4(RIPPLE * crease, crease);

  // Vibration arcs (outside the eye only).
  vec4 rp = ripples(p, aa) * (1.0 - inside) * (1.0 - ln);
  acc = acc * (1.0 - rp.a) + rp;
  return acc;
}

// Cheap brightness of the eye (sclera, iris, main highlight; no textures) for the fringes.
float eyeLum(vec2 p, float aa) {
  if (abs(p.x) > 1.1 || p.y > 0.95 || p.y < -0.75) return 0.0;
  vec2 d = lidDist(p);
  float inside = smoothstep(-aa, aa, min(min(d.x, d.y), (1.0 - abs(p.x)) * 0.5));
  vec2 ic = irisCenter();
  vec2 q = p - ic;
  q.x /= (1.0 - 0.15 * abs(u_gaze.x));
  float iris = (1.0 - smoothstep(IRIS_R - aa, IRIS_R + aa, length(q))) * (1.0 - 0.86 * u_crescent.x);
  float pr = PUPIL_R * u_pupil;
  vec2 h1 = ic + vec2(pr * 0.5 + 0.04, pr * 0.55 + 0.05);
  float hl = (1.0 - smoothstep(HIGHLIGHT_R - aa, HIGHLIGHT_R + aa, length(p - h1))) * (1.0 - u_crescent.x);
  return inside * max(0.85 - 0.78 * iris, hl) * (1.0 + 0.25 * u_crescent.x);
}

// ---- VHS -------------------------------------------------------------------------

// Thin horizontal magenta / cyan tracking lines crossing through the eye.
vec3 trackingLines(vec2 frag, float aa) {
  vec2 p = (frag - u_center) / u_halfW;
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    float slot = floor(u_time * (0.55 + 0.25 * fi) + fi * 7.3);
    float h1 = hash(vec2(slot, fi * 3.1 + 1.0));
    float h2 = hash(vec2(fi + 4.0, slot * 1.7));
    float h3 = hash(vec2(slot * 0.37, fi + 9.0));
    float on = step(0.3, h3);
    float y = mix(-0.55, 0.6, h1);
    float x0 = mix(-2.2, 0.2, h2);
    float len = mix(0.6, 2.4, h3);
    float thick = (0.7 + 0.8 * h2) * u_dpr / u_halfW;
    float line = 1.0 - smoothstep(thick, thick + aa, abs(p.y - y));
    line *= smoothstep(x0, x0 + 0.15, p.x) * (1.0 - smoothstep(x0 + len - 0.4, x0 + len, p.x));
    float flick = 0.65 + 0.35 * hash(vec2(floor(u_time * 24.0), fi));
    vec3 c = mod(fi, 2.0) < 0.5 ? MAGENTA : CYAN;
    acc += c * line * on * flick * 0.5;
  }
  return acc * u_vhs;
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  float aa = 1.3 / u_halfW;

  // Horizontal glitch slice: a band of the picture shifted sideways for a few frames.
  float band = (1.0 - smoothstep(u_glitch.y - u_dpr, u_glitch.y, abs(frag.y - u_glitch.x))) * u_glitch.w;
  vec2 sf = frag - vec2(u_glitch.z * band, 0.0);

  vec2 p = toEye(sf);
  vec4 eye = eyeLayer(p, sf, aa);
  vec3 bg = background(sf) * u_opaque;
  vec3 col = bg * (1.0 - eye.a) + eye.rgb;
  float alpha = u_opaque + (1.0 - u_opaque) * eye.a;

  // Chromatic aberration as a channel split: red behaves as if sampled to the right,
  // green to the left, so bright edges fringe magenta on the left and cyan on the
  // right. Uses a cheap brightness mask so the full eye is evaluated only once.
  float ca = (0.5 + 1.3 * u_vhs + 3.0 * band) * u_dpr / u_halfW;
  float L0 = eyeLum(p, aa);
  float m = eyeLum(p + vec2(ca, 0.0), aa) - L0;
  float c = eyeLum(p - vec2(ca, 0.0), aa) - L0;
  col.r += 0.5 * m;
  col.g += 0.5 * c;
  col.b += 0.4 * max(max(m, c), 0.0);
  alpha = max(alpha, max(max(m, c), 0.0) * 0.6);

  // Tracking lines (kept near the eye when the window is transparent).
  vec3 lines = trackingLines(frag, aa);
  float nearEye = mix(1.0, smoothstep(1.6, 1.1, abs((frag.x - u_center.x) / u_halfW)), 1.0 - u_opaque);
  lines *= nearEye;
  col += lines;
  alpha = max(alpha, max(max(lines.r, lines.g), lines.b));

  // Glitch slice: a few blue blocks inside the shifted band.
  float block = step(0.82, hash(vec2(floor(frag.x / (24.0 * u_dpr)), floor(u_glitch.x))));
  col += GLITCH_BLOCK * band * block * 0.5;
  alpha = max(alpha, band * block * 0.5);

  // Faint scanlines.
  float scan = 0.5 + 0.5 * cos(frag.y * 3.14159 / (1.5 * u_dpr));
  col *= 1.0 - (0.05 + 0.1 * u_vhs) * scan;

  // Heavy blue-violet grain, stronger in the error state.
  float g = hash(floor(frag / u_dpr) + fract(u_seed * 7.13) * vec2(97.0, 13.0)) - 0.5;
  col += g * (0.05 + 0.06 * u_vhs + 0.25 * u_noise) * GRAIN * alpha;

  // Static lines when offline / in error.
  float lineNoise = step(1.0 - 0.03 * u_noise, hash(vec2(floor(frag.y / (2.0 * u_dpr)), u_seed)));
  col += lineNoise * u_noise * 0.22 * SPECK * hash(frag + u_seed) * alpha;

  // Flicker and vignette.
  col *= 1.0 + u_flicker;
  vec2 uv = (frag - 0.5 * u_res) / u_res.y;
  col *= mix(1.0, 0.7, smoothstep(0.45, 1.3, length(uv)) * u_opaque);

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), clamp(alpha, 0.0, 1.0));
}
`;
