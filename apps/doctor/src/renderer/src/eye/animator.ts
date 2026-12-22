import type { AssistantState, Emotion } from '@shared/types';
import {
  POSES,
  clamp,
  faceDilation,
  hasArcs,
  posesFor,
  type EyePose,
  type PoseName,
} from './expression';

export type GazeMode = 'face' | 'mouse' | 'search' | 'center';

export interface EyeOverrides {
  /** Lid openness for the dev menu: 0 shut, 1 normal, 1.3 wide. */
  open?: number;
  pupil?: number;
  gaze?: { x: number; y: number };
  /** Force one of the named poses (wide, narrowed, crescent...). */
  pose?: EyePose;
}

export interface EyeLayout {
  /** Eye center and half width in CSS pixels. */
  cx: number;
  cy: number;
  halfWidth: number;
}

export interface EyeInputs {
  state: AssistantState;
  emotion: Emotion;
  intensity: number;
  /** Where to look, -1..1 on both axes (y down). */
  gaze: { x: number; y: number };
  gazeMode: GazeMode;
  faceSize: number | null;
  reducedMotion: boolean;
  vhs: number;
  /** Increments on each stressed word while speaking. */
  stressToken: number;
  /** Increments on every spoken word: small lid motions follow the rhythm of the text. */
  wordToken: number;
  /** Increments whenever a blink should happen now (e.g. face found again). */
  blinkToken: number;
  /** Increments when the wake word is heard: snap wide open. */
  alertToken: number;
  overrides: EyeOverrides | null;
  layout: EyeLayout;
}

/** Everything the renderer needs for one frame (CSS pixel units for layout). */
export interface EyeFrame {
  cx: number;
  cy: number;
  halfWidth: number;
  gazeX: number;
  gazeY: number;
  /** Height of the upper lid edge and depth of the lower one, in half eye widths. */
  up: number;
  lo: number;
  pupil: number;
  tilt: number;
  shiftX: number;
  shiftY: number;
  vhs: number;
  noise: number;
  flicker: number;
  seed: number;
  /** 1 while the vibration arcs show (wide eye only), else 0. */
  ripple: number;
  /** 1 for the glowing crescents, else 0. */
  crescent: number;
  /** Horizontal glitch slice: center y, half height and sideways shift, all in CSS px. */
  glitchY: number;
  glitchH: number;
  glitchShift: number;
  glitchAmount: number;
  /** Vertical playback jitter in CSS px: the picture hops a pixel or two now and then. */
  jitterY: number;
  time: number;
}

/**
 * What the eye does while idle: mostly the slightly narrowed rest, sometimes
 * another pose, and now and then a short smug crescent.
 */
export const MOODS: ReadonlyArray<{ pose: PoseName; weight: number }> = [
  { pose: 'rest', weight: 4 },
  { pose: 'narrowed', weight: 2 },
  { pose: 'normal', weight: 2 },
  { pose: 'wide', weight: 1.4 },
  { pose: 'half-lidded', weight: 1 },
  { pose: 'crescent', weight: 0.5 },
  { pose: 'thin-crescent', weight: 0.3 },
];

/** The only places the pupil can be: far left, left, center, right, far right / up, middle, down. */
export const GAZE_COLUMNS = [-0.95, -0.5, 0, 0.5, 0.95] as const;
export const GAZE_ROWS = [-0.8, 0, 0.8] as const;

/** Nearest slot, with some stickiness so a target on a border does not flicker. */
export function snapTo(slots: readonly number[], value: number, current: number): number {
  let best = current;
  let bestDistance = Math.abs(value - current) - 0.09;
  for (const s of slots) {
    const d = Math.abs(value - s);
    if (d < bestDistance) {
      best = s;
      bestDistance = d;
    }
  }
  return best;
}

/** A blink is four film frames: half shut, shut, shut, half open. */
const BLINK_STAGES = [0.6, 1, 1, 0.45] as const;
const BLINK_STAGE_S = 0.042;
const ALERT_S = 1.5;

/** The VHS treatment is always on; the setting scales it from this floor up. */
export const vhsStrength = (setting: number): number => 0.35 + 0.65 * clamp(setting, 0, 1);

/**
 * Turns high-level inputs (state, emotion, gaze target) into eye parameters,
 * the way worn tape shows it: the eye HOLDS a pose, then CUTS to another with a
 * tear in the picture. Nothing is ever interpolated. Lids, pupil and gaze change
 * only on an irregular clock of 8-12 steps a second; only grain and tape noise
 * run at the display's frame rate. Pure TypeScript with an injectable random
 * source so it is unit-testable.
 */
export class EyeAnimator {
  private time = 0;
  private initialized = false;
  private readonly frame: EyeFrame;

  private nextStepAt = 0;
  private poseName: PoseName | 'custom' = 'rest';
  private shown = { up: POSES.rest.up, lo: POSES.rest.lo, pupil: 1, crescent: 0 };

  private mood: PoseName = 'rest';
  private nextMoodAt = 2.5;
  private accent = false;
  private nextAccentAt = 0;
  private poseHeldSince = 0;
  private alertUntil = -1;

  private column = 0;
  private row = 0;
  private nextGazeAt = 0;
  private glance: { x: number; y: number } | null = null;
  private nextGlanceAt = 1.5;
  private glanceUntil = 0;
  private thought = { x: 0.5, y: -0.8 };
  private nextThoughtAt = 0;

  private nextBlinkAt: number;
  private blinkStart = -1;
  private pendingDouble = false;

  private last = { state: 'idle' as AssistantState, blink: 0, stress: 0, word: 0, alert: 0 };

  private nextGlitchAt: number;
  private glitchEnd = -1;
  private nextGlitchJumpAt = 0;
  private hopEnd = -1;
  private nextHopAt = 0.8;
  private flashEnd = -1;
  private flash = 0;
  private nextSeedAt = 0;

  constructor(private readonly random: () => number = Math.random) {
    this.nextBlinkAt = this.rand(2, 5);
    this.nextGlitchAt = this.rand(1.5, 4);
    this.frame = {
      cx: 0,
      cy: 0,
      halfWidth: 100,
      gazeX: 0,
      gazeY: 0,
      up: POSES.rest.up,
      lo: POSES.rest.lo,
      pupil: 1,
      tilt: 0,
      shiftX: 0,
      shiftY: 0,
      vhs: 0,
      noise: 0,
      flicker: 0,
      seed: 0,
      ripple: 0,
      crescent: 0,
      glitchY: 0,
      glitchH: 0,
      glitchShift: 0,
      glitchAmount: 0,
      jitterY: 0,
      time: 0,
    };
  }

  get current(): EyeFrame {
    return this.frame;
  }

  /** Triggers a blink right now. */
  blink(): void {
    if (this.blinkStart < 0) this.blinkStart = this.time;
  }

  update(dtRaw: number, input: EyeInputs): EyeFrame {
    // Large gaps (tab hidden, debugger) must not fast-forward everything.
    const dt = clamp(Number.isFinite(dtRaw) ? dtRaw : 0, 0, 0.1);
    this.time += dt;
    const t = this.time;
    const f = this.frame;
    const { last } = this;
    if (!this.initialized) {
      this.initialized = true;
      last.blink = input.blinkToken;
      last.stress = input.stressToken;
      last.word = input.wordToken;
      last.alert = input.alertToken;
    }

    if (input.state !== last.state) {
      last.state = input.state;
      this.mood = 'rest';
      this.nextMoodAt = t + this.rand(1.5, 4);
      this.accent = false;
      this.nextAccentAt = t + this.rand(0.5, 1.2);
      this.nextStepAt = t; // react on this very frame
    }
    if (input.alertToken !== last.alert) {
      last.alert = input.alertToken;
      this.alertUntil = t + ALERT_S;
      this.blinkStart = -1;
      this.nextStepAt = this.nextGazeAt = t;
    }

    if (t >= this.nextStepAt) {
      this.nextStepAt = t + this.rand(1 / 12, 1 / 8);
      this.step(t, input);
    }
    this.applyLids(t, input);
    this.tape(t, input);

    f.cx = input.layout.cx;
    f.cy = input.layout.cy;
    f.halfWidth = input.layout.halfWidth;
    f.time = t;
    return f;
  }

  /** One tick of the pose clock: decides the pose and the gaze slot. */
  private step(t: number, input: EyeInputs): void {
    const { last, frame: f } = this;
    const reduced = input.reducedMotion;
    const stressed = input.stressToken !== last.stress;
    const spoke = input.wordToken !== last.word;
    last.stress = input.stressToken;
    last.word = input.wordToken;

    // ---- Pose: hold, then cut -------------------------------------------
    const name = this.choosePose(t, input, stressed);
    let next: { up: number; lo: number; pupil: number; crescent: boolean } =
      name === 'custom' ? customPose(input.overrides?.open ?? 1) : POSES[name];
    if (name !== this.poseName) {
      this.poseName = name;
      this.poseHeldSince = t;
      if (!reduced) this.tear(t, input);
    } else if (spoke && input.state === 'speaking' && !reduced && !next.crescent) {
      // The lids flick for one step with the rhythm of the words.
      const flick = (this.random() < 0.6 ? 1 : -1) * (stressed ? 0.07 : 0.04);
      next = { ...next, up: next.up + flick };
    } else if (spoke && next.crescent && !reduced) {
      next = { ...next, up: next.up - (stressed ? 0.07 : 0.035) };
    }
    const dilation = input.gazeMode === 'face' ? faceDilation(input.faceSize) : 0;
    this.shown = {
      up: next.up,
      lo: next.lo,
      pupil: clamp((input.overrides?.pupil ?? next.pupil) * (1 + dilation), 0.5, 1.6),
      crescent: next.crescent ? 1 : 0,
    };

    // ---- Gaze: snap between slots ---------------------------------------
    const target = this.gazeTarget(t, input);
    if (t >= this.nextGazeAt) {
      const column = snapTo(GAZE_COLUMNS, target.x, this.column);
      const row = snapTo(GAZE_ROWS, target.y, this.row);
      if (column !== this.column || row !== this.row) {
        this.column = column;
        this.row = row;
        // Every position is held for a moment before the next snap.
        this.nextGazeAt = t + this.rand(0.16, 0.42);
      }
    }
    // The held picture is never perfectly still: a nudge of a pixel on some steps.
    const nudge = !reduced && this.random() < 0.3 ? 0.02 : 0;
    f.gazeX = this.column + (this.random() - 0.5) * nudge;
    f.gazeY = this.row + (this.random() - 0.5) * nudge;
    f.shiftX = this.column * 0.03;
    f.shiftY = -this.row * 0.02;
    f.tilt = this.column * 0.018 - this.column * this.row * 0.05;
    f.pupil = this.shown.pupil;
    f.noise = input.state === 'error' ? 0.55 : 0;
  }

  private choosePose(t: number, input: EyeInputs, stressed: boolean): PoseName | 'custom' {
    if (input.overrides?.pose !== undefined) return input.overrides.pose;
    if (input.overrides?.open !== undefined) return 'custom';
    if (t < this.alertUntil && input.state !== 'error') return 'wide';
    const { hold, accent } = posesFor(input.state, input.emotion, input.intensity);

    if (input.state === 'speaking') {
      if (input.reducedMotion) return hold;
      const held = t - this.poseHeldSince;
      if (t >= this.nextAccentAt || (stressed && held > 0.35)) {
        this.accent = !this.accent && accent !== hold;
        // Long on the emotion's own pose, short on the accent.
        this.nextAccentAt = t + (this.accent ? this.rand(0.25, 0.6) : this.rand(0.8, 1.9));
      }
      return this.accent ? accent : hold;
    }

    if (input.state !== 'idle' || input.reducedMotion) return hold;
    if (t >= this.nextMoodAt) {
      this.mood = this.pickMood();
      const short = this.mood !== 'rest' && this.mood !== 'narrowed' && this.mood !== 'normal';
      this.nextMoodAt = t + (short ? this.rand(1.2, 2.8) : this.rand(2.4, 6));
    }
    return this.mood;
  }

  private gazeTarget(t: number, input: EyeInputs): { x: number; y: number } {
    if (input.overrides?.gaze) return input.overrides.gaze;
    if (input.state === 'error') return { x: 0, y: 0.8 };
    if (t < this.alertUntil) return { x: 0, y: 0 };
    if (input.state === 'thinking') {
      // Looks up and to one side, hopping between spots.
      if (t >= this.nextThoughtAt) {
        this.thought = {
          x: this.thought.x < 0 || this.random() < 0.4 ? 0.5 : -0.5,
          y: this.random() < 0.75 ? -0.8 : 0,
        };
        this.nextThoughtAt = t + (input.reducedMotion ? 4 : this.rand(0.8, 2));
      }
      return this.thought;
    }
    if (!input.reducedMotion && input.gazeMode !== 'search') {
      if (this.glance && t >= this.glanceUntil) {
        this.glance = null;
        this.nextGlanceAt = t + this.rand(2, 5);
      } else if (!this.glance && t >= this.nextGlanceAt) {
        // A quick look one slot aside, then straight back.
        this.glance = {
          x: input.gaze.x + (this.random() < 0.5 ? -0.5 : 0.5),
          y: input.gaze.y + (this.random() < 0.25 ? -0.8 : 0),
        };
        this.glanceUntil = t + this.rand(0.25, 0.6);
      }
      if (this.glance) return clampGaze(this.glance);
    }
    return clampGaze(input.gaze);
  }

  /** Blinks run on their own film frames on top of the held pose. */
  private applyLids(t: number, input: EyeInputs): void {
    const f = this.frame;
    if (input.blinkToken !== this.last.blink) {
      this.last.blink = input.blinkToken;
      this.blink();
    }
    if (input.state === 'error') this.nextBlinkAt = Math.max(this.nextBlinkAt, t + 2);
    if (t >= this.nextBlinkAt && this.blinkStart < 0) {
      this.blinkStart = t;
      this.pendingDouble = !input.reducedMotion && this.random() < 0.18;
      const { blinkRate } = posesFor(input.state, input.emotion, input.intensity);
      this.nextBlinkAt = t + this.rand(3, 7) * blinkRate;
    }
    let shut = 0;
    if (this.blinkStart >= 0 && t >= this.blinkStart) {
      const stage = Math.floor((t - this.blinkStart) / BLINK_STAGE_S);
      shut = BLINK_STAGES[stage] ?? 0;
      if (stage >= BLINK_STAGES.length) {
        this.blinkStart = this.pendingDouble ? t + this.rand(0.04, 0.09) : -1;
        this.pendingDouble = false;
      } else if (stage === 1 && !input.reducedMotion && this.glitchEnd < 0 && this.random() < 0.1)
        this.tear(t, input);
    }
    const { up, lo, crescent } = this.shown;
    // Shut: the upper lid lies on the lower one, which rises a little (not in a crescent).
    f.lo = lo * (crescent ? 1 : 1 - 0.35 * shut);
    f.up = up + (-f.lo * 0.985 - up) * shut;
    f.crescent = crescent;
    f.ripple = shut === 0 && !crescent && hasArcs(up) ? 1 : 0;
  }

  /** A cut: a band of the picture tears sideways, the frame hops and flashes. */
  private tear(t: number, input: EyeInputs): void {
    this.glitchEnd = t + this.rand(0.06, 0.13);
    this.nextGlitchJumpAt = t;
    this.hopEnd = t + this.rand(0.05, 0.1);
    this.frame.jitterY =
      (this.random() < 0.5 ? -1 : 1) * this.rand(1.5, 3) * vhsStrength(input.vhs);
    this.flashEnd = t + 0.05;
    this.flash = this.random() < 0.5 ? 0.16 : -0.22;
  }

  /** Grain, tracking glitches and picture hops; these run at full frame rate. */
  private tape(t: number, input: EyeInputs): void {
    const f = this.frame;
    const vhs = vhsStrength(input.vhs);
    f.vhs = vhs;
    if (input.reducedMotion) {
      f.glitchAmount = f.jitterY = f.flicker = 0;
      this.glitchEnd = this.hopEnd = this.flashEnd = -1;
      if (t >= this.nextSeedAt) {
        f.seed = this.random();
        this.nextSeedAt = t + 0.5;
      }
      return;
    }
    f.seed = this.random();

    if (this.glitchEnd < 0 && t >= this.nextGlitchAt) {
      this.glitchEnd = t + this.rand(0.06, 0.18);
      this.nextGlitchJumpAt = t;
    }
    f.glitchAmount = 0;
    if (this.glitchEnd >= 0) {
      if (t >= this.glitchEnd) {
        this.glitchEnd = -1;
        // More frequent when the VHS look is stronger or the eye is in error.
        this.nextGlitchAt = t + this.rand(2.2, 7) / (0.6 + vhs + f.noise * 2);
      } else {
        if (t >= this.nextGlitchJumpAt) {
          const { cy, halfWidth } = input.layout;
          f.glitchY = cy + this.rand(-0.5, 0.5) * halfWidth;
          f.glitchH = this.rand(0.015, 0.09) * halfWidth;
          f.glitchShift = (this.random() < 0.5 ? -1 : 1) * this.rand(6, 28) * vhs;
          this.nextGlitchJumpAt = t + 0.045;
        }
        f.glitchAmount = 1;
      }
    }

    if (this.hopEnd >= 0) {
      if (t >= this.hopEnd) {
        this.hopEnd = -1;
        f.jitterY = 0;
        this.nextHopAt = t + this.rand(0.6, 3.2) / (0.5 + vhs);
      }
    } else if (t >= this.nextHopAt) {
      this.hopEnd = t + this.rand(0.04, 0.16);
      f.jitterY = (this.random() < 0.5 ? -1 : 1) * this.rand(0.8, 2.2) * vhs;
    }

    f.flicker = (this.random() - 0.5) * 0.06 * (vhs + f.noise);
    if (t < this.flashEnd) f.flicker += this.flash * vhs;
  }

  private pickMood(): PoseName {
    // Never the same pose twice in a row, so something always happens.
    const options = MOODS.filter((m) => m.pose !== this.mood);
    let r = this.random() * options.reduce((a, m) => a + m.weight, 0);
    for (const m of options) {
      r -= m.weight;
      if (r <= 0) return m.pose;
    }
    return 'rest';
  }

  private rand(lo: number, hi: number): number {
    return lo + (hi - lo) * this.random();
  }
}

const clampGaze = (g: { x: number; y: number }): { x: number; y: number } => ({
  x: clamp(g.x, -1, 1),
  y: clamp(g.y, -1, 1),
});

/** The dev menu's lid slider. */
function customPose(open: number): (typeof POSES)[PoseName] {
  const o = clamp(open, 0, 1.4);
  return {
    up: -0.3 + 0.67 * o,
    lo: 0.32 + 0.25 * o + Math.max(0, o - 1) * 0.35,
    pupil: 1,
    crescent: false,
  };
}
