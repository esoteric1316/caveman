/**
 * Every value that defines how the eye looks lives here; the shader is generated
 * from it. Tuned against the reference frames (doctor_eye_reference.png and
 * doctor_eye_frames.png). Colors are 0..1 RGB.
 */
export const LOOK = {
  /** Deep navy / indigo, #0d0e2a in the middle to #06071a at the edges. */
  background: { center: [0.051, 0.055, 0.165], edge: [0.024, 0.027, 0.102] },
  /** Blue-violet film grain, mottling and specks on the background. */
  grain: [0.46, 0.45, 0.95],
  speck: [0.72, 0.76, 1.0],
  /** Bluish off-white sclera, #d9dcef. */
  sclera: [0.83, 0.865, 0.94],
  scleraShade: [0.42, 0.44, 0.6],
  lidShadow: [0.16, 0.15, 0.3],
  /** Dark indigo / charcoal iris with a faint purple tint. */
  iris: [0.085, 0.086, 0.15],
  irisLight: [0.16, 0.155, 0.28],
  /** Thin violet / magenta rim at the iris edge. */
  irisRim: [0.5, 0.24, 0.58],
  pupil: [0.008, 0.008, 0.016],
  lidLine: [0.03, 0.03, 0.07],
  highlight: [0.97, 0.98, 1.0],
  /** Faint blue-white vibration arcs. */
  ripple: [0.74, 0.79, 0.95],
  /** Chromatic tracking lines. */
  magenta: [0.86, 0.22, 0.5],
  cyan: [0.32, 0.86, 0.92],
  glitchBlock: [0.16, 0.2, 0.62],

  /** Geometry in eye units (half width = 1). */
  upperLidHeight: 0.44,
  lowerLidHeight: 0.3,
  /** Lid curve exponent at the inner (left) and outer (right, wider) corner. */
  innerCornerPow: 1.05,
  outerCornerPow: 0.72,
  irisRadius: 0.37,
  pupilRadius: 0.155,
  highlightRadius: 0.042,
  highlight2Radius: 0.017,
  /** How far the iris may travel (x, y). */
  gazeRange: [0.4, 0.13],
} as const;

const v3 = (c: readonly number[]): string => `vec3(${c.map((n) => n.toFixed(4)).join(', ')})`;
const f = (n: number): string => n.toFixed(4);

export const lookDefines = (): string => `
const vec3 BG_CENTER = ${v3(LOOK.background.center)};
const vec3 BG_EDGE = ${v3(LOOK.background.edge)};
const vec3 GRAIN = ${v3(LOOK.grain)};
const vec3 SPECK = ${v3(LOOK.speck)};
const vec3 SCLERA = ${v3(LOOK.sclera)};
const vec3 SCLERA_SHADE = ${v3(LOOK.scleraShade)};
const vec3 LID_SHADOW = ${v3(LOOK.lidShadow)};
const vec3 IRIS = ${v3(LOOK.iris)};
const vec3 IRIS_LIGHT = ${v3(LOOK.irisLight)};
const vec3 IRIS_RIM = ${v3(LOOK.irisRim)};
const vec3 PUPIL = ${v3(LOOK.pupil)};
const vec3 LID_LINE = ${v3(LOOK.lidLine)};
const vec3 HIGHLIGHT = ${v3(LOOK.highlight)};
const vec3 RIPPLE = ${v3(LOOK.ripple)};
const vec3 MAGENTA = ${v3(LOOK.magenta)};
const vec3 CYAN = ${v3(LOOK.cyan)};
const vec3 GLITCH_BLOCK = ${v3(LOOK.glitchBlock)};
const float UPPER_H = ${f(LOOK.upperLidHeight)};
const float LOWER_H = ${f(LOOK.lowerLidHeight)};
const float INNER_POW = ${f(LOOK.innerCornerPow)};
const float OUTER_POW = ${f(LOOK.outerCornerPow)};
const float IRIS_R = ${f(LOOK.irisRadius)};
const float PUPIL_R = ${f(LOOK.pupilRadius)};
const float HIGHLIGHT_R = ${f(LOOK.highlightRadius)};
const float HIGHLIGHT2_R = ${f(LOOK.highlight2Radius)};
const vec2 GAZE_RANGE = vec2(${f(LOOK.gazeRange[0])}, ${f(LOOK.gazeRange[1])});
`;

/** Lid profile (0 at the corners, 1 in the middle), shared with the Canvas 2D fallback. */
export function lidShape(x: number, roundness: number, flatness = 1): number {
  const base = Math.max(0, 1 - x * x);
  const t = Math.min(1, Math.max(0, x + 0.5));
  const p = LOOK.innerCornerPow + (LOOK.outerCornerPow - LOOK.innerCornerPow) * t * t * (3 - 2 * t);
  return base ** (p * flatness * (1 - 0.3 * roundness));
}

/** Upper-lid flattening as the lid lowers (1 = none), matching the shader's upperShape. */
export function upperFlatness(openU: number): number {
  const t = Math.min(1, Math.max(0, (openU - 0.35) / 0.65));
  return 0.55 + 0.45 * t * t * (3 - 2 * t);
}
