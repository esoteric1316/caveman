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
 *  - almond eye with a heavy, flat upper lid over a deep round lower one, soft
 *    dark outline, lid shadow and creases, on a blotchy, grainy bluish sclera
 *  - a large dark iris with a mottled, fibrous ring, a darker outer edge and a
 *    faint violet-red rim; black pupil; one sharp highlight and a tiny second one
 *  - long scratchy vibration arcs on the diagonals of the wide eye
 *  - the crescents: an overexposed blue-white sliver under a nearly straight (or
 *    deeply sunken) upper edge, with a violet haze of iris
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
uniform vec2 u_lids;      // x: height of the upper edge, y: depth of the lower edge
uniform float u_pupil;
uniform float u_tilt;
uniform vec2 u_shift;
uniform float u_seed;
uniform float u_ripple;
uniform float u_crescent; // 1 for the glowing crescents
uniform float u_opaque;
${lookDefines()}
${NOISE}

// ---- Geometry --------------------------------------------------------------

// Lid profile: rounder inner (left) corner, pointed outer (right) corner.
float lidShape(float x, float flat_) {
  float base = clamp(1.0 - x * x, 0.0, 1.0);
  return pow(base, mix(INNER_POW, OUTER_POW, smoothstep(-0.5, 0.5, x)) * flat_);
}
// A lowered upper lid lies flat; one that sinks into the crescent follows the lower lid.
float upperFlat() {
  return u_lids.x < 0.0 ? min(1.0, 0.5 - u_lids.x * 2.0) : min(1.0, 0.5 + u_lids.x * 1.2);
}
float lowerY(float x) { return -u_lids.y * lidShape(x, 1.0); }
float upperY(float x) { return u_lids.x * lidShape(x, upperFlat()); }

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

vec2 irisCenter() {
  return vec2(u_gaze.x * GAZE_RANGE.x, IRIS_Y + u_gaze.y * GAZE_RANGE.y * (1.0 - 0.7 * u_crescent));
}

// ---- Background --------------------------------------------------------------

vec3 background(vec2 frag) {
  vec2 uv = (frag - 0.5 * u_res) / u_res.y;
  vec3 bg = mix(BG_CENTER, BG_EDGE, smoothstep(0.0, 0.85, length(uv)));
  // Heavy blotchy blue-violet mottling, slowly drifting like a worn tape.
  vec2 mp = frag / (u_halfW * 0.09) + vec2(u_time * 0.06, u_time * 0.013);
  float m = 0.55 * vnoise(mp) + 0.3 * vnoise(mp * 2.4 + 7.0) + 0.15 * vnoise(mp * 5.7 - 3.0);
  bg += (m - 0.5) * 0.16 * GRAIN;
  // Faint bright specks drifting slowly sideways, flickering in and out.
  vec2 sp = frag / u_dpr + vec2(u_time * 9.0, 0.0);
  vec2 cell = floor(sp / 4.5);
  float slot = floor(u_time * 6.0);
  float on = step(0.991, hash(cell + vec2(slot * 0.731, 0.0) * step(0.6, hash(cell))));
  float d = length(fract(sp / 4.5) - 0.5);
  bg += on * (1.0 - smoothstep(0.15, 0.5, d)) * 0.75 * mix(SPECK, vec3(0.34, 0.36, 1.1), step(0.35, hash(cell * 2.3))) * hash(cell * 1.7 + slot);
  return bg;
}

// ---- Vibration arcs -------------------------------------------------------------

// One long, thin, scratchy stroke: broken along its length, fading at both ends.
float scratch(float dist, float along, float from, float to, float seed, float aa) {
  float len = to - from;
  float ends = smoothstep(from, from + len * 0.25, along) * (1.0 - smoothstep(to - len * 0.3, to, along));
  float line = 1.0 - smoothstep(0.001, 0.003 + aa * 0.9, abs(dist));
  float broken = smoothstep(0.12, 0.34, vnoise(vec2(along * 11.0 + seed * 7.0, seed)))
    * (0.35 + 0.65 * vnoise(vec2(along * 70.0, seed * 3.0)));
  return line * ends * broken;
}

// Concentric vibration arcs on the four diagonals. They tremble in steps, like the tape.
float vibration(vec2 p, float aa) {
  vec2 c = p + vec2(0.0, 0.08);
  float e = length(vec2(c.x * 0.9, c.y * 1.02));
  float quadrant = (c.x > 0.0 ? 1.0 : 0.0) + (c.y > 0.0 ? 2.0 : 0.0);
  float a = atan(abs(c.y), abs(c.x)); // 0 at the corners, pi/2 above and below
  float slot = floor(u_time * 11.0);
  float acc = 0.0;
  for (int k = 0; k < 5; k++) {
    float fk = float(k);
    float s = fk * 4.7 + quadrant * 2.3 + 1.0;
    float radius = 0.93 + 0.115 * fk + (hash(vec2(s, 3.0)) - 0.5) * 0.05
      + (hash(vec2(slot, s)) - 0.5) * 0.02;
    float mid = mix(0.6, 0.9, hash(vec2(s, 5.0)));
    float half_ = mix(0.28, 0.5, hash(vec2(s, 8.0)));
    acc = max(acc, scratch(e - radius, a, mid - half_, mid + half_, s, aa) * (1.25 - 0.12 * fk));
  }
  return min(acc, 1.0) * u_ripple;
}

// Thin creases hugging the lids near the corners, a part of every other pose.
float creases(vec2 p, float aa) {
  float ax = abs(p.x);
  float side = p.x > 0.0 ? 1.0 : 0.0;
  float acc = 0.0;
  float drop = mix(0.06, 0.075, u_crescent);
  for (int k = 1; k < 4; k++) {
    float fk = float(k);
    float y = -u_lids.y * lidShape(p.x / (1.0 + 0.05 * fk), 1.0) - drop * fk;
    float s = fk * 3.1 + side * 5.0;
    acc = max(acc, scratch((p.y - y) * 0.75, ax, 0.34 + 0.12 * fk, 1.02, s, aa) * (0.62 - 0.14 * fk));
  }
  float yu = max(upperY(p.x), 0.0) + 0.09 + 0.05 * (1.0 - p.x * p.x);
  acc = max(acc, scratch(p.y - yu, ax, 0.3, 0.98, 9.0 + side, aa) * 0.5 * (1.0 - u_crescent));
  return acc * (1.0 - u_ripple);
}

// ---- The eye -------------------------------------------------------------------

// Premultiplied eye layer (sclera, iris, pupil, highlights, outline, crease, arcs).
vec4 eyeLayer(vec2 p, vec2 frag, float aa) {
  if (abs(p.x) > 1.8 || p.y > 1.6 || p.y < -1.6) return vec4(0.0);
  vec2 d = lidDist(p);
  float su = d.x;
  float sl = d.y;
  float ax = abs(p.x);
  float inside = smoothstep(-aa, aa, min(min(su, sl), (1.0 - ax) * 0.5));

  // Sclera: bluish off-white, blotchy and grainy, darker at the corners and under the lid.
  vec3 col = SCLERA;
  col = mix(col, SCLERA_SHADE, smoothstep(0.45, 1.05, ax) * 0.5);
  float blotch = fbm(p * vec2(5.0, 7.0) + 1.7);
  col *= 0.7 + 0.45 * blotch;
  col *= 0.88 + 0.2 * vnoise(p * 55.0 + 9.0);
  float grain = hash(floor(frag / max(u_dpr, 0.75)) + fract(u_seed * 13.1) * 31.0);
  col *= 0.86 + 0.24 * grain;
  col = mix(LID_SHADOW, col, smoothstep(0.0, 0.13, su) * 0.72 + 0.28);
  col *= mix(0.68, 1.0, smoothstep(0.0, 0.09, sl));
  // The crescent is overexposed: nearly white, cold at the edges.
  col = mix(col, mix(vec3(0.62, 0.78, 1.2), vec3(1.25, 1.28, 1.32), smoothstep(0.0, 0.1, min(su, sl))) * (0.92 + 0.08 * grain), u_crescent);

  // Iris: a dark, mottled disc. A blotchy fibrous ring around the pupil, a darker
  // outer edge and a thin violet-red rim.
  vec2 ic = irisCenter();
  vec2 q = p - ic;
  q.x /= (1.0 - 0.15 * abs(u_gaze.x));
  float r = length(q);
  float pr = PUPIL_R * u_pupil;
  float ang = atan(q.y, q.x);
  float streak = vnoise(vec2(ang * 24.0, r * 7.0)) * 0.6 + vnoise(vec2(ang * 60.0, r * 5.0 + 4.0)) * 0.4;
  float mottle = 0.55 * fbm(q * 17.0 + 3.0) + 0.45 * vnoise(q * 46.0);
  float ring = smoothstep(pr * 0.92, pr + 0.05, r) * (1.0 - smoothstep(IRIS_R * 0.86, IRIS_R * 0.99, r));
  float fleck = smoothstep(0.4, 0.78, mottle * 0.7 + streak * 0.45);
  vec3 iris = mix(IRIS, IRIS_LIGHT, ring * (0.2 + 0.3 * streak));
  iris += vec3(0.4, 0.37, 0.47) * ring * fleck * 0.8;
  float rim = smoothstep(IRIS_R - 0.05, IRIS_R - 0.014, r) * (1.0 - smoothstep(IRIS_R - 0.014, IRIS_R + aa, r));
  iris = mix(iris, IRIS_RIM, rim * 0.6);
  iris *= 0.8 + 0.4 * grain;
  iris *= mix(0.42, 1.0, smoothstep(0.0, 0.16, su));
  // In the crescent only a violet haze of the iris is left, under the upper edge.
  iris = mix(iris, vec3(0.17, 0.16, 0.5) * (0.3 + 1.3 * mottle) + vec3(0.25, 0.05, 0.2) * rim, u_crescent);
  float edge = mix(aa, 0.12, u_crescent);
  float irisMask = 1.0 - smoothstep(IRIS_R - edge, IRIS_R + aa, r / mix(1.0, 0.86, u_crescent));
  col = mix(col, iris, irisMask * (1.0 - 0.12 * u_crescent));

  // The pupil bleeds into the iris: a dark centre with a few stray flecks. It sits low
  // and small in the crescent.
  float rp_ = mix(r, length(p - ic - vec2(0.0, -0.1)), u_crescent);
  float prr = pr * mix(1.0, 0.5, u_crescent);
  float pupilMask = 1.0 - smoothstep(prr - 0.02 - aa, prr + 0.02 + aa, rp_ + (mottle - 0.45) * 0.05);
  col = mix(col, PUPIL + vec3(0.12, 0.11, 0.2) * smoothstep(0.72, 0.85, vnoise(q * 60.0)), pupilMask);

  // One sharp specular dot at the upper right of the pupil, plus a tiny second one.
  vec2 h1 = ic + mix(vec2(0.085, 0.09), vec2(0.1, 0.0), u_crescent);
  vec2 h2 = h1 + vec2(0.085, -0.07);
  float d1 = length(p - h1);
  float d2 = length(p - h2);
  float ha = 0.7 / u_halfW;
  float hr = HIGHLIGHT_R * mix(1.0, 0.45, u_crescent);
  float hl = 1.0 - smoothstep(hr - ha, hr + ha, d1);
  hl = max(hl, 0.9 * (1.0 - u_crescent) * (1.0 - smoothstep(HIGHLIGHT2_R - ha, HIGHLIGHT2_R + ha, d2)));
  float lidClear = smoothstep(0.0, 0.03, su);
  col = mix(col, HIGHLIGHT * 1.15, hl * lidClear);

  vec4 acc = vec4(col * inside, inside);

  // Soft, dark lid outline, heavier on the upper lid; faded on the glowing crescent.
  float sh = lidShape(p.x, upperFlat());
  float cornerFade = 1.0 - smoothstep(0.98, 1.03, ax);
  float tU = 0.02 * (0.35 + 0.65 * sh) + 0.006;
  float lineU = 1.0 - smoothstep(tU * 0.3, tU + aa, abs(su + tU * 0.4));
  float tL = 0.01 * (0.4 + 0.6 * sh) + 0.004;
  float lineL = (1.0 - smoothstep(tL * 0.3, tL + aa, abs(sl + tL * 0.3))) * 0.75;
  float ln = max(lineU, lineL) * cornerFade * (1.0 - 0.85 * u_crescent) * 0.9;
  acc = acc * (1.0 - ln) + vec4(LID_LINE * ln, ln);

  // The crescent glows: a cold blue-white halo spills past its edges.
  float outside = max(-min(su, sl), 0.0);
  float halo = exp(-outside / 0.045) * (1.0 - inside) * u_crescent * smoothstep(1.05, 0.7, ax) * 0.5;
  acc += vec4(vec3(0.55, 0.66, 1.0) * halo, halo * 0.8);

  // Vibration arcs and creases (outside the eye only); cold blue around a crescent.
  float st = max(vibration(p, aa), creases(p, aa)) * (1.0 - inside) * (1.0 - ln) * step(0.02, max(-min(su, sl), ax - 1.0));
  acc = acc * (1.0 - st) + vec4(mix(RIPPLE, vec3(0.36, 0.4, 1.25), u_crescent * 0.75) * st, st);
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
