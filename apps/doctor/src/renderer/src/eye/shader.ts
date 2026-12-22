import { lookDefines } from './look';

export const VERTEX_SHADER = `
attribute vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`;

const NOISE = `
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
`;

/**
 * Pass 1, the scene (WebGL 1 / GLSL ES 1.0), rendered at reduced resolution
 * into a texture so the tape pass can soften, fringe and smear it:
 *  - navy/indigo background, heavily mottled, with faint drifting specks
 *  - almond eye, wider at the outer (right) corner, soft dark lid outline,
 *    upper-lid shadow and crease on a blotchy, grainy bluish sclera
 *  - iris with radial fibers, a lighter collarette, a darker outer ring and a
 *    faint violet-red rim; black pupil; one sharp highlight and a tiny second one
 *  - faint broken vibration arcs that fade in as the eye opens wide
 *  - the crescent: the upper edge curls down toward the lower lid, leaving a
 *    luminous blue-white sliver with the pupil sitting low in it
 * All pixel uniforms are in scene pixels. Output is premultiplied RGBA.
 */
export const SCENE_SHADER = `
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
uniform float u_seed;
uniform float u_ripple;
uniform vec2 u_crescent; // x: amount 0..1, y: cut (upper edge as a fraction of the lower lid depth)
uniform float u_opaque;
${lookDefines()}
${NOISE}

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
  // Heavy blotchy blue-violet mottling, slowly drifting like a worn tape.
  vec2 mp = frag / (u_halfW * 0.16) + vec2(u_time * 0.06, u_time * 0.013);
  float m = 0.55 * vnoise(mp) + 0.3 * vnoise(mp * 2.4 + 7.0) + 0.15 * vnoise(mp * 5.7 - 3.0);
  bg += (m - 0.5) * 0.16 * GRAIN;
  // Faint bright specks drifting slowly sideways, flickering in and out.
  vec2 sp = frag / u_dpr + vec2(u_time * 9.0, 0.0);
  vec2 cell = floor(sp / 3.0);
  float slot = floor(u_time * 6.0);
  float on = step(0.9965, hash(cell + vec2(slot * 0.731, 0.0) * step(0.6, hash(cell))));
  float d = length(fract(sp / 3.0) - 0.5);
  bg += on * (1.0 - smoothstep(0.15, 0.5, d)) * 0.5 * SPECK * hash(cell * 1.7 + slot);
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
    float line = 1.0 - smoothstep(0.003, 0.003 + aa * 1.6, d);
    // Broken, scratchy strokes.
    float dash = smoothstep(0.45, 0.6, vnoise(vec2(ang * 6.0 + fk * 4.3, fk * 2.0 + floor(u_time * 1.5) * 0.17)));
    dash *= 0.6 + 0.4 * vnoise(vec2(ang * 40.0, fk));
    float strength = u_ripple * (0.48 - 0.08 * fk);
    // One faint stroke stays near the corners even when narrowed.
    strength += (fk < 0.5 ? 0.14 : 0.0) * (1.0 - u_ripple) * smoothstep(0.4, 0.85, abs(cos(ang)));
    acc = max(acc, line * dash * strength * mix(1.0, sides, u_ripple));
  }
  return vec4(RIPPLE * acc, acc);
}

// ---- The eye -------------------------------------------------------------------

// Premultiplied eye layer (sclera, iris, pupil, highlights, outline, crease, arcs).
vec4 eyeLayer(vec2 p, vec2 frag, float aa) {
  if (abs(p.x) > 1.6 || p.y > 1.3 || p.y < -1.1) return vec4(0.0);
  vec2 d = lidDist(p);
  float su = d.x;
  float sl = d.y;
  float ax = abs(p.x);
  float inside = smoothstep(-aa, aa, min(min(su, sl), (1.0 - ax) * 0.5));

  // Sclera: bluish off-white, blotchy and grainy, darker at the corners and under the lid.
  vec3 col = SCLERA;
  col = mix(col, SCLERA_SHADE, smoothstep(0.25, 1.0, ax) * 0.7);
  float blotch = fbm(p * vec2(5.0, 7.0) + 1.7);
  col *= 0.7 + 0.45 * blotch;
  col *= 0.88 + 0.2 * vnoise(p * 55.0 + 9.0);
  float grain = hash(floor(frag / max(u_dpr, 0.75)) + fract(u_seed * 13.1) * 31.0);
  col *= 0.86 + 0.24 * grain;
  col = mix(LID_SHADOW, col, smoothstep(0.0, 0.24, su) * 0.72 + 0.28);
  col *= mix(0.68, 1.0, smoothstep(0.0, 0.09, sl));
  // The crescent is luminous: brighter and colder, washed toward blue-white.
  vec3 glowCol = mix(col, vec3(0.86, 0.92, 1.0), 0.55) * vec3(1.18, 1.24, 1.32) + vec3(0.05, 0.07, 0.12);
  col = mix(col, glowCol, u_crescent.x);

  // Iris: dark indigo, radial fibers, lighter collarette, darker outer ring, violet-red rim.
  vec2 ic = irisCenter();
  vec2 q = p - ic;
  q.x /= (1.0 - 0.15 * abs(u_gaze.x));
  float r = length(q);
  vec2 dir = q / max(r, 1e-4);
  float pr = PUPIL_R * u_pupil * (1.0 - 0.72 * u_crescent.x);
  float fib = 0.6 * vnoise(dir * 15.0 + vec2(r * 2.0)) + 0.4 * vnoise(dir * 34.0 + vec2(r * 4.0, 5.0));
  // Fine radial streaks: noise along the angle, stretched along the radius.
  float ang = atan(q.y, q.x);
  float streak = vnoise(vec2(ang * 38.0, r * 6.0)) * 0.65 + vnoise(vec2(ang * 90.0, r * 3.0 + 4.0)) * 0.35;
  float body = smoothstep(pr, IRIS_R * 0.9, r);
  vec3 iris = mix(IRIS, IRIS_LIGHT, body * (0.05 + 0.5 * fib + 1.1 * (streak - 0.4)));
  iris += IRIS_LIGHT * 0.35 * exp(-pow((r - pr * 1.4) / 0.028, 2.0)) * (0.4 + streak);
  iris *= mix(1.0, 0.4, smoothstep(IRIS_R * 0.7, IRIS_R * 0.98, r));
  float rim = smoothstep(IRIS_R - 0.04, IRIS_R - 0.012, r) * (1.0 - smoothstep(IRIS_R - 0.012, IRIS_R + aa, r));
  iris = mix(iris, IRIS_RIM, rim * 0.6);
  iris *= 0.8 + 0.4 * grain;
  iris *= mix(0.42, 1.0, smoothstep(0.0, 0.18, su));
  // The crescent is mostly light: the iris thins to a violet haze around a small pupil.
  float irisMask = (1.0 - smoothstep(IRIS_R - aa, IRIS_R + aa, r)) * (1.0 - 0.86 * u_crescent.x);
  col = mix(col, iris, irisMask);

  float pupilMask = 1.0 - smoothstep(pr - aa, pr + aa, r);
  col = mix(col, PUPIL, pupilMask);

  // One sharp specular dot at the upper right of the pupil, plus a tiny second one.
  vec2 h1 = ic + vec2(pr * 0.5 + 0.04, pr * 0.55 + 0.05);
  vec2 h2 = h1 + vec2(0.06, -0.055);
  float d1 = length(p - h1);
  float d2 = length(p - h2);
  float ha = 0.7 / u_halfW;
  float hl = 1.0 - smoothstep(HIGHLIGHT_R - ha, HIGHLIGHT_R + ha, d1);
  hl = max(hl, 0.9 * (1.0 - smoothstep(HIGHLIGHT2_R - ha, HIGHLIGHT2_R + ha, d2)));
  float lidClear = smoothstep(0.0, 0.03, su) * (1.0 - u_crescent.x);
  col = mix(col, HIGHLIGHT * 1.15, hl * lidClear);

  vec4 acc = vec4(col * inside, inside);

  // Soft, dark lid outline, heavier on the upper lid; faded on the glowing crescent.
  float sh = upperShape(p.x);
  float cornerFade = 1.0 - smoothstep(0.98, 1.03, ax);
  float tU = 0.02 * (0.35 + 0.65 * sh) + 0.006;
  float lineU = 1.0 - smoothstep(tU * 0.3, tU + aa, abs(su + tU * 0.4));
  float tL = 0.01 * (0.4 + 0.6 * sh) + 0.004;
  float lineL = (1.0 - smoothstep(tL * 0.3, tL + aa, abs(sl + tL * 0.3))) * 0.75;
  float ln = max(lineU, lineL) * cornerFade * (1.0 - 0.85 * u_crescent.x) * 0.9;
  acc = acc * (1.0 - ln) + vec4(LID_LINE * ln, ln);

  // Faint upper-lid crease, a little above the open lid.
  float creaseY = upperOpenY(p.x) * (0.55 + 0.45 * u_openU) + 0.075 + 0.04 * sh;
  float crease = (1.0 - smoothstep(0.004, 0.006 + aa * 2.0, abs(p.y - creaseY)))
    * smoothstep(0.85, 0.35, ax) * smoothstep(0.25, 0.7, u_openU) * (1.0 - u_crescent.x)
    * (1.0 - inside) * 0.14 * (0.6 + 0.4 * vnoise(vec2(p.x * 30.0, 2.0)));
  acc = acc * (1.0 - crease) + vec4(RIPPLE * crease, crease);

  // The crescent glows: a cold blue-white halo spills past its edges.
  float outside = max(-min(su, sl), 0.0);
  float halo = exp(-outside / 0.045) * (1.0 - inside) * u_crescent.x * smoothstep(1.05, 0.7, ax) * 0.55;
  acc += vec4(vec3(0.55, 0.66, 1.0) * halo, halo * 0.8);

  // Vibration arcs (outside the eye only).
  vec4 rp = ripples(p, aa) * (1.0 - inside) * (1.0 - ln);
  acc = acc * (1.0 - rp.a) + rp;
  return acc;
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  // Wide anti-aliasing: nothing in the picture has a crisp vector edge.
  float aa = 2.4 / u_halfW;
  vec2 p = toEye(frag);
  vec4 eye = eyeLayer(p, frag, aa);
  vec3 bg = background(frag) * u_opaque;
  vec3 col = bg * (1.0 - eye.a) + eye.rgb;
  float alpha = u_opaque + (1.0 - u_opaque) * eye.a;
  gl_FragColor = vec4(col, alpha);
}
`;

/**
 * Pass 2, the tape. Reads the scene texture and plays it back like worn VHS:
 *  - per-line horizontal wobble, occasional vertical jitter and glitch slices
 *  - horizontal smear and channel offsets (red/magenta one side, cyan the
 *    other) that fringe edges and highlights by 1-3 px
 *  - bloom on bright areas, strongest on the glowing crescent
 *  - dense animated grain, strongest on the bright sclera, plus blotchy clumps,
 *    chroma noise and tape dropouts, regenerated every frame
 *  - thin, soft, broken tracking lines now and then; scanlines; vignette
 * All pixel uniforms are in canvas pixels.
 */
export const POST_SHADER = `
precision highp float;
uniform sampler2D u_scene;
uniform vec2 u_res;
uniform vec2 u_center;
uniform float u_halfW;
uniform float u_dpr;
uniform float u_time;
uniform float u_vhs;
uniform float u_noise;
uniform float u_flicker;
uniform float u_seed;
uniform float u_crescent;
uniform float u_jitterY;
uniform vec4 u_glitch;   // x: band center y (px), y: half height (px), z: shift (px), w: amount 0..1
uniform float u_opaque;
${lookDefines()}
${NOISE}

vec4 tap(vec2 px) { return texture2D(u_scene, clamp(px / u_res, 0.0, 1.0)); }

// Horizontal smear: tape heads blur along the scan line, not across it.
vec4 smear(vec2 px) {
  float s = 1.3 * u_dpr;
  return tap(px) * 0.36 + (tap(px + vec2(s, 0.0)) + tap(px - vec2(s, 0.0))) * 0.24
    + (tap(px + vec2(2.6 * s, 0.0)) + tap(px - vec2(2.6 * s, 0.0))) * 0.08;
}

vec3 brightPart(vec4 c) { return max(c.rgb - 0.42, 0.0); }

// Thin, soft, broken magenta / cyan tracking lines that come and go.
vec3 trackingLines(vec2 frag) {
  vec2 p = (frag - u_center) / u_halfW;
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    float slot = floor(u_time * (0.4 + 0.17 * fi) + fi * 7.3);
    float h1 = hash(vec2(slot, fi * 3.1 + 1.0));
    float h2 = hash(vec2(fi + 4.0, slot * 1.7));
    float h3 = hash(vec2(slot * 0.37, fi + 9.0));
    float on = step(0.55, h3);
    float y = mix(-0.5, 0.55, h1);
    float x0 = mix(-1.9, -0.2, h2);
    float len = mix(0.7, 2.2, h3);
    float thick = 0.6 * u_dpr / u_halfW;
    float soft = 1.6 * u_dpr / u_halfW;
    float line = 1.0 - smoothstep(thick, thick + soft, abs(p.y - y));
    line *= smoothstep(x0, x0 + 0.3, p.x) * (1.0 - smoothstep(x0 + len - 0.6, x0 + len, p.x));
    // Broken, organic: the line frays along its length and flickers.
    line *= smoothstep(0.3, 0.7, vnoise(vec2(p.x * 9.0 + slot, fi * 5.0)));
    float flick = 0.55 + 0.45 * hash(vec2(floor(u_time * 20.0), fi));
    vec3 c = mod(fi, 3.0) < 1.5 ? MAGENTA : CYAN;
    acc += c * line * on * flick * 0.32;
  }
  return acc * u_vhs;
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  float t = u_time;

  // Playback instability: per-line wobble, frame jitter and glitch slices.
  float band = (1.0 - smoothstep(u_glitch.y - u_dpr, u_glitch.y, abs(frag.y - u_glitch.x))) * u_glitch.w;
  float wob = (vnoise(vec2(frag.y / (4.0 * u_dpr), floor(t * 30.0) * 0.37)) - 0.5) * 1.4 * u_dpr * u_vhs;
  vec2 src = frag + vec2(wob - u_glitch.z * band, u_jitterY);

  // Channel offsets fringe every edge: red/magenta on one side, cyan on the other.
  float ca = (0.9 + 1.6 * u_vhs + 4.0 * band) * u_dpr;
  vec4 c0 = smear(src);
  vec4 cr = smear(src + vec2(ca, 0.0));
  vec4 cc = smear(src - vec2(ca * 0.8, 0.0));
  vec3 col = vec3(cr.r, mix(c0.g, cc.g, 0.6), mix(c0.b, cc.b, 0.45) + 0.25 * max(cr.r - c0.r, 0.0));
  float alpha = max(c0.a, max(cr.a, cc.a) * 0.85);

  // Bloom: a ring of taps around the pixel gathers light from bright neighbours.
  vec3 bloom = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    float a = float(i) * 0.785398 + 0.39;
    vec2 o = vec2(cos(a), sin(a));
    bloom += brightPart(tap(src + o * 5.0 * u_dpr)) + brightPart(tap(src + o * 12.0 * u_dpr)) * 0.7;
  }
  bloom /= 13.6;
  bloom *= (0.7 + 1.4 * u_crescent) * vec3(0.82, 0.92, 1.12);
  col += bloom;
  alpha = max(alpha, min(1.0, dot(bloom, vec3(0.6))));

  // Tracking lines (kept near the eye when the window is transparent).
  vec3 lines = trackingLines(frag);
  lines *= mix(1.0, smoothstep(1.6, 1.1, abs((frag.x - u_center.x) / u_halfW)), 1.0 - u_opaque);
  col += lines;
  alpha = max(alpha, max(max(lines.r, lines.g), lines.b));

  // Glitch slice: a few smeared blue blocks inside the shifted band.
  float block = step(0.8, hash(vec2(floor(frag.x / (22.0 * u_dpr)), floor(u_glitch.x))));
  col += GLITCH_BLOCK * band * block * 0.45;
  alpha = max(alpha, band * block * 0.45);

  // Grain, regenerated every frame: fine and clumped, strongest on bright areas.
  float luma = dot(col, vec3(0.3, 0.5, 0.2));
  vec2 gp = floor(frag / max(u_dpr, 1.0));
  float s = fract(u_seed * 7.13) * 97.0;
  float n1 = hash(gp + s) - 0.5;
  float n2 = hash(floor(frag / (2.2 * u_dpr)) + s * 1.31) - 0.5;
  float n3 = vnoise(frag / (5.0 * u_dpr) + s * 3.7) - 0.5;
  float g = n1 * 0.6 + n2 * 0.5 + n3 * 0.45;
  float amount = (0.07 + 0.3 * luma + 0.3 * u_noise) * (0.75 + 0.45 * u_vhs);
  col *= 1.0 + g * amount * 1.6;
  col += g * (0.045 + 0.03 * u_vhs) * GRAIN * alpha;
  // Chroma noise.
  col.r += (hash(gp + s + 17.0) - 0.5) * 0.035 * alpha;
  col.b += (hash(gp + s + 41.0) - 0.5) * 0.05 * alpha;

  // Tape dropouts: rare short white dashes.
  float row = floor(frag.y / (1.5 * u_dpr));
  float dropRow = step(0.9985, hash(vec2(row, floor(t * 24.0) + s)));
  float dropX = hash(vec2(row * 1.7, floor(t * 24.0)));
  float dash = dropRow * (1.0 - smoothstep(0.0, 18.0 * u_dpr, abs(frag.x - dropX * u_res.x)));
  col += dash * 0.35 * SPECK * u_vhs;
  alpha = max(alpha, dash * 0.35 * u_vhs * (1.0 - u_opaque) * step(0.01, c0.a));

  // Static lines when offline / in error.
  float lineNoise = step(1.0 - 0.03 * u_noise, hash(vec2(floor(frag.y / (2.0 * u_dpr)), u_seed)));
  col += lineNoise * u_noise * 0.22 * SPECK * hash(frag + u_seed) * alpha;

  // Faint scanlines, a darker, flatter tape curve, flicker and a soft vignette.
  float scan = 0.5 + 0.5 * cos(frag.y * 3.14159 / (1.5 * u_dpr));
  col *= 1.0 - (0.05 + 0.08 * u_vhs) * scan;
  col = pow(max(col, 0.0), vec3(1.1)) * 0.95;
  col *= 1.0 + u_flicker;
  vec2 uv = (frag - 0.5 * u_res) / u_res.y;
  col *= mix(1.0, 0.55, smoothstep(0.35, 1.15, length(uv)) * u_opaque);

  alpha = clamp(alpha, 0.0, 1.0);
  // Premultiplied output: in a transparent window colour may not exceed alpha.
  col = mix(min(col, vec3(alpha)), col, u_opaque);
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), alpha);
}
`;
