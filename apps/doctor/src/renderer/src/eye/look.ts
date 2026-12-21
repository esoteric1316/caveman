/**
 * Every value that defines how the eye looks lives here, so matching it to the
 * reference GIF is a matter of tuning numbers, not code. Colors are linear 0..1 RGB.
 */
export const LOOK = {
  background: { center: [0.043, 0.047, 0.11], edge: [0.02, 0.024, 0.059] }, // #0b0c1c -> #05060f
  sclera: [0.86, 0.865, 0.9],
  scleraShade: [0.5, 0.52, 0.6],
  iris: [0.17, 0.175, 0.2],
  irisDark: [0.075, 0.078, 0.092],
  pupil: [0.018, 0.018, 0.026],
  lidLine: [0.055, 0.058, 0.075],
  highlight: [0.97, 0.975, 0.99],
  accent: [0.541, 0.576, 0.722], // #8a93b8
  accentLight: [0.788, 0.804, 0.878], // #c9cde0
  /** Eye geometry in eye units (half width = 1). */
  upperLidHeight: 0.46,
  lowerLidHeight: 0.3,
  irisRadius: 0.33,
  pupilRadius: 0.115,
  highlightRadius: 0.026,
  /** How far the iris may travel (x, y) in eye units. */
  gazeRange: [0.4, 0.14],
} as const;

const v3 = (c: readonly number[]): string => `vec3(${c.map((n) => n.toFixed(4)).join(', ')})`;
const f = (n: number): string => n.toFixed(4);

export const lookDefines = (): string => `
const vec3 BG_CENTER = ${v3(LOOK.background.center)};
const vec3 BG_EDGE = ${v3(LOOK.background.edge)};
const vec3 SCLERA = ${v3(LOOK.sclera)};
const vec3 SCLERA_SHADE = ${v3(LOOK.scleraShade)};
const vec3 IRIS = ${v3(LOOK.iris)};
const vec3 IRIS_DARK = ${v3(LOOK.irisDark)};
const vec3 PUPIL = ${v3(LOOK.pupil)};
const vec3 LID_LINE = ${v3(LOOK.lidLine)};
const vec3 HIGHLIGHT = ${v3(LOOK.highlight)};
const vec3 ACCENT = ${v3(LOOK.accent)};
const vec3 ACCENT_LIGHT = ${v3(LOOK.accentLight)};
const float UPPER_H = ${f(LOOK.upperLidHeight)};
const float LOWER_H = ${f(LOOK.lowerLidHeight)};
const float IRIS_R = ${f(LOOK.irisRadius)};
const float PUPIL_R = ${f(LOOK.pupilRadius)};
const float HIGHLIGHT_R = ${f(LOOK.highlightRadius)};
const vec2 GAZE_RANGE = vec2(${f(LOOK.gazeRange[0])}, ${f(LOOK.gazeRange[1])});
`;
