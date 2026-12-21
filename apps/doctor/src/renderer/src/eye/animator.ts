import type { AssistantState, Emotion } from '@shared/types';
import { clamp, faceDilation, targetExpression } from './expression';

export type GazeMode = 'face' | 'mouse' | 'search' | 'center';

export interface EyeOverrides {
  open?: number;
  pupil?: number;
  gaze?: { x: number; y: number };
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
  /** Increments whenever a blink should happen now (e.g. face found again). */
  blinkToken: number;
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
  openU: number;
  openL: number;
  pupil: number;
  tilt: number;
  shiftX: number;
  shiftY: number;
  vhs: number;
  noise: number;
  flicker: number;
  seed: number;
  /** 0..1 strength of the vibration arcs; follows how wide the eye is open. */
  ripple: number;
  /** Horizontal glitch slice: center y, half height and sideways shift, all in CSS px. */
  glitchY: number;
  glitchH: number;
  glitchShift: number;
  glitchAmount: number;
  time: number;
}

/** Frame-rate independent exponential smoothing toward a target. */
export const approach = (current: number, target: number, dt: number, tau: number): number =>
  current + (target - current) * (1 - Math.exp(-dt / Math.max(tau, 1e-4)));

const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * Lid "moods" the eye drifts between while idle, matching the reference frames:
 * half-lidded, relaxed and wide open (wide brings out the vibration arcs).
 */
export const MOODS = [
  { open: 0.6, weight: 3 },
  { open: 0.85, weight: 3 },
  { open: 1.0, weight: 2 },
  { open: 1.3, weight: 3 },
] as const;

/** Arc strength for a given lid openness: none below ~1.06, full at ~1.24. */
export const rippleFor = (open: number): number => smoothstep(1.06, 1.24, open);

const BLINK_CLOSE = 0.075;
const BLINK_HOLD = 0.02;
const BLINK_OPEN = 0.14;
const BLINK_TOTAL = BLINK_CLOSE + BLINK_HOLD + BLINK_OPEN;

/** Blink curve: 0 = open, 1 = closed. */
export function blinkCurve(t: number): number {
  if (t < 0 || t >= BLINK_TOTAL) return 0;
  if (t < BLINK_CLOSE) return smoothstep(0, BLINK_CLOSE, t);
  if (t < BLINK_CLOSE + BLINK_HOLD) return 1;
  return 1 - smoothstep(0, BLINK_OPEN, t - BLINK_CLOSE - BLINK_HOLD);
}

/**
 * Turns high-level inputs (state, emotion, gaze target) into smooth per-frame
 * eye parameters: blinking, glances, easing between expressions, VHS events.
 * Pure TypeScript with an injectable random source so it is unit-testable.
 */
export class EyeAnimator {
  private time = 0;
  private initialized = false;
  private frame: EyeFrame;

  private open = 1;
  private pupil = 1;
  private gazeX = 0;
  private gazeY = 0;
  private tilt = 0;
  private shiftX = 0;
  private shiftY = 0;
  private noise = 0;

  private nextBlinkAt: number;
  private blinkStart = -1;
  private pendingDouble = false;
  private lastBlinkToken = 0;
  private lastStressToken = 0;
  private stressKick = 0;

  private glanceX = 0;
  private glanceY = 0;
  private nextGlanceAt = 1.5;
  private glanceUntil = 0;

  private thinkingSide = 1;
  private lastState: AssistantState = 'idle';

  private mood = 1;
  private moodTarget = 1;
  private nextMoodAt = 2.5;

  private nextGlitchAt: number;
  private glitchEnd = -1;
  private nextGlitchJumpAt = 0;
  private glitchY = 0;
  private glitchH = 0;
  private glitchShift = 0;
  private seed = 0;
  private nextSeedAt = 0;

  constructor(private readonly random: () => number = Math.random) {
    this.nextBlinkAt = this.rand(2, 5);
    this.nextGlitchAt = this.rand(2, 6);
    this.frame = this.emptyFrame();
  }

  get current(): EyeFrame {
    return this.frame;
  }

  /** Triggers a blink right now. */
  blink(): void {
    if (this.blinkStart < 0 || this.time - this.blinkStart > BLINK_TOTAL * 0.8) {
      this.blinkStart = this.time;
    }
  }

  update(dtRaw: number, input: EyeInputs): EyeFrame {
    // Large gaps (tab hidden, debugger) must not cause jumps.
    const dt = clamp(Number.isFinite(dtRaw) ? dtRaw : 0, 0, 0.1);
    this.time += dt;
    const t = this.time;
    const reduced = input.reducedMotion;

    if (!this.initialized) {
      this.initialized = true;
      this.lastBlinkToken = input.blinkToken;
      this.lastStressToken = input.stressToken;
      this.frame.cx = input.layout.cx;
      this.frame.cy = input.layout.cy;
      this.frame.halfWidth = input.layout.halfWidth;
    }

    const expr = targetExpression(input.state, input.emotion, input.intensity);

    // State entry effects.
    if (input.state !== this.lastState) {
      if (input.state === 'thinking') this.thinkingSide = this.random() < 0.5 ? -1 : 1;
      this.lastState = input.state;
    }

    // ---- Blinking -------------------------------------------------------
    if (input.blinkToken !== this.lastBlinkToken) {
      this.lastBlinkToken = input.blinkToken;
      this.blink();
    }
    if (input.state !== 'error' && t >= this.nextBlinkAt && this.blinkStart < 0) {
      this.blinkStart = t;
      this.pendingDouble = !reduced && this.random() < 0.12;
      this.nextBlinkAt = t + this.rand(3, 7) * expr.blinkRate;
    }
    let blink = 0;
    if (this.blinkStart >= 0) {
      const bt = t - this.blinkStart;
      blink = blinkCurve(bt);
      if (bt >= BLINK_TOTAL) {
        if (this.pendingDouble) {
          this.pendingDouble = false;
          this.blinkStart = t + 0.06;
        } else {
          this.blinkStart = -1;
        }
      }
    }
    if (input.state === 'error') this.nextBlinkAt = Math.max(this.nextBlinkAt, t + 2);

    // ---- Openness -------------------------------------------------------
    if (input.stressToken !== this.lastStressToken) {
      this.lastStressToken = input.stressToken;
      if (input.state === 'speaking') this.stressKick = 1;
    }
    this.stressKick = approach(this.stressKick, 0, dt, 0.12);
    // Idle and listening drift between half-lidded and wide open.
    const moody = !reduced && (input.state === 'idle' || input.state === 'listening');
    if (moody && t >= this.nextMoodAt) {
      this.moodTarget = this.pickMood(input.state === 'listening');
      this.nextMoodAt = t + this.rand(2.8, 6.5);
    }
    if (!moody) this.moodTarget = 1;
    this.mood = approach(this.mood, this.moodTarget, dt, 0.32);
    let openTarget = input.overrides?.open ?? expr.open * this.mood;
    if (input.state === 'speaking') {
      openTarget += 0.06 * this.stressKick;
      if (!reduced) openTarget += 0.02 * Math.sin(t * 5.3) * Math.sin(t * 2.1);
    }
    this.open = approach(this.open, clamp(openTarget, 0, 1.4), dt, 0.15);

    // ---- Gaze -----------------------------------------------------------
    let gx = input.gaze.x;
    let gy = input.gaze.y;
    const tracking = input.gazeMode === 'face' || input.gazeMode === 'mouse';

    if (
      !reduced &&
      (input.state === 'idle' || input.state === 'listening' || input.state === 'speaking')
    ) {
      if (t >= this.nextGlanceAt) {
        const wide = input.gazeMode === 'center' ? 2.2 : 1;
        const amp = input.state === 'listening' ? 0.5 : 1;
        this.glanceX = (this.random() * 2 - 1) * 0.12 * wide * amp;
        this.glanceY = (this.random() * 2 - 1) * 0.07 * wide * amp;
        this.glanceUntil = t + this.rand(0.35, 0.9);
        this.nextGlanceAt = t + this.rand(1.8, 4.5);
      }
      if (t > this.glanceUntil) {
        this.glanceX = 0;
        this.glanceY = 0;
      }
    } else {
      this.glanceX = 0;
      this.glanceY = 0;
    }
    gx += this.glanceX;
    gy += this.glanceY;

    if (input.state === 'thinking') {
      // Drift a little to the side and up, slowly wandering.
      const wander = reduced ? 0 : Math.sin(t * 0.7) * 0.06;
      gx = gx * 0.35 + this.thinkingSide * 0.42 + wander;
      gy = gy * 0.35 - 0.28 + (reduced ? 0 : Math.sin(t * 0.43) * 0.04);
    } else if (input.state === 'error') {
      gx *= 0.3;
      gy = gy * 0.3 + 0.2;
    }

    if (input.overrides?.gaze) {
      gx = input.overrides.gaze.x;
      gy = input.overrides.gaze.y;
    }

    // Keep the iris within natural limits (unit ellipse).
    const len = Math.hypot(gx, gy);
    if (len > 1) {
      gx /= len;
      gy /= len;
    }
    const gazeTau = input.gazeMode === 'search' ? 0.35 : 0.08;
    this.gazeX = approach(this.gazeX, gx, dt, gazeTau);
    this.gazeY = approach(this.gazeY, gy, dt, gazeTau);

    // Whole-eye shift and tilt toward the face/cursor.
    const shiftTarget = tracking ? 1 : 0.4;
    this.shiftX = approach(this.shiftX, this.gazeX * 0.035 * shiftTarget, dt, 0.25);
    this.shiftY = approach(this.shiftY, -this.gazeY * 0.025 * shiftTarget, dt, 0.25);
    this.tilt = approach(
      this.tilt,
      tracking ? this.gazeX * 0.02 - this.gazeX * this.gazeY * 0.06 : 0,
      dt,
      0.3,
    );

    // ---- Pupil ----------------------------------------------------------
    const dil = input.gazeMode === 'face' ? faceDilation(input.faceSize) : 0;
    let pupilTarget = (input.overrides?.pupil ?? expr.pupil) * (1 + dil);
    if (!reduced) pupilTarget += 0.012 * Math.sin(t * 0.9);
    this.pupil = approach(this.pupil, clamp(pupilTarget, 0.5, 1.6), dt, 0.35);

    // ---- VHS ------------------------------------------------------------
    const vhs = clamp(input.vhs, 0, 1);
    this.noise = approach(this.noise, input.state === 'error' ? 0.55 : 0, dt, 0.4);
    // Glitch slices: short bursts (a few frames) where a band of the picture shifts sideways.
    let glitchAmount = 0;
    if (!reduced && vhs > 0) {
      if (this.glitchEnd < 0 && t >= this.nextGlitchAt) {
        this.glitchEnd = t + this.rand(0.06, 0.18);
        this.nextGlitchJumpAt = t;
      }
      if (this.glitchEnd >= 0) {
        if (t >= this.glitchEnd) {
          this.glitchEnd = -1;
          // More frequent when the VHS look is stronger or the eye is in error.
          const rate = 0.6 + vhs + this.noise * 2;
          this.nextGlitchAt = t + this.rand(2.5, 8) / rate;
        } else {
          if (t >= this.nextGlitchJumpAt) {
            const { cy, halfWidth } = input.layout;
            // Slices cut through the eye, like the reference frames.
            this.glitchY = cy + this.rand(-0.55, 0.45) * halfWidth;
            this.glitchH = this.rand(0.012, 0.07) * halfWidth;
            this.glitchShift = (this.random() < 0.5 ? -1 : 1) * this.rand(6, 26) * vhs;
            this.nextGlitchJumpAt = t + 0.045;
          }
          glitchAmount = 1;
        }
      }
    }
    if (t >= this.nextSeedAt) {
      this.seed = this.random();
      this.nextSeedAt = t + (reduced ? 0.5 : 1 / 24);
    }
    const flicker = reduced ? 0 : (this.random() - 0.5) * 0.03 * (vhs + this.noise);

    // ---- Layout ---------------------------------------------------------
    const f = this.frame;
    f.cx = approach(f.cx, input.layout.cx, dt, 0.18);
    f.cy = approach(f.cy, input.layout.cy, dt, 0.18);
    f.halfWidth = approach(f.halfWidth, input.layout.halfWidth, dt, 0.18);

    f.gazeX = this.gazeX;
    f.gazeY = this.gazeY;
    f.openU = Math.max(0, this.open * (1 - blink));
    // The lower lid follows a little: up when narrowed, down when wide (rounder eye).
    const lower = 0.55 + 0.45 * Math.min(this.open, 1.1) + Math.max(0, this.open - 1.1) * 1.6;
    f.openL = Math.max(0, lower * (1 - 0.8 * blink));
    f.pupil = this.pupil;
    f.tilt = this.tilt;
    f.shiftX = this.shiftX;
    f.shiftY = this.shiftY;
    f.vhs = vhs;
    f.noise = this.noise;
    f.flicker = flicker;
    f.seed = this.seed;
    f.ripple = rippleFor(this.open) * (1 - blink);
    f.glitchY = this.glitchY;
    f.glitchH = this.glitchH;
    f.glitchShift = this.glitchShift;
    f.glitchAmount = glitchAmount;
    f.time = t;
    return f;
  }

  private pickMood(listening: boolean): number {
    const weights = MOODS.map((m) => (listening && m.open < 0.9 ? m.weight * 0.3 : m.weight));
    const total = weights.reduce((a, b) => a + b, 0);
    let r = this.random() * total;
    for (let i = 0; i < MOODS.length; i++) {
      r -= weights[i]!;
      if (r <= 0) return MOODS[i]!.open;
    }
    return 1;
  }

  private rand(lo: number, hi: number): number {
    return lo + (hi - lo) * this.random();
  }

  private emptyFrame(): EyeFrame {
    return {
      cx: 0,
      cy: 0,
      halfWidth: 100,
      gazeX: 0,
      gazeY: 0,
      openU: 1,
      openL: 1,
      pupil: 1,
      tilt: 0,
      shiftX: 0,
      shiftY: 0,
      vhs: 0,
      noise: 0,
      flicker: 0,
      seed: 0,
      ripple: 0,
      glitchY: 0,
      glitchH: 0,
      glitchShift: 0,
      glitchAmount: 0,
      time: 0,
    };
  }
}
