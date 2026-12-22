import type { AssistantState, Emotion } from '@shared/types';
import { EYE_POSES, clamp, faceDilation, targetExpression, type EyePose } from './expression';

export type GazeMode = 'face' | 'mouse' | 'search' | 'center';

export interface EyeOverrides {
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
  /** 0..1 how far the eye has curled into the glowing crescent. */
  crescent: number;
  /** Crescent thickness: upper edge as a fraction of the lower lid depth (1 = closed). */
  cut: number;
  /** Horizontal glitch slice: center y, half height and sideways shift, all in CSS px. */
  glitchY: number;
  glitchH: number;
  glitchShift: number;
  glitchAmount: number;
  /** Vertical playback jitter in CSS px: the picture hops a pixel or two now and then. */
  jitterY: number;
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
 * Poses the eye drifts between while idle: mostly the slightly narrowed rest,
 * sometimes narrowed, normal, wide (with the vibration arcs), half-lidded, and
 * now and then a short smug crescent.
 */
export const MOODS: ReadonlyArray<{ pose: EyePose | 'rest'; weight: number }> = [
  { pose: 'rest', weight: 4 },
  { pose: 'narrowed', weight: 2 },
  { pose: 'normal', weight: 2 },
  { pose: 'wide', weight: 2 },
  { pose: 'half-lidded', weight: 1 },
  { pose: 'crescent', weight: 0.6 },
];

/** Arc strength for a given lid openness: none below ~1.06, full at ~1.24. */
export const rippleFor = (open: number): number => smoothstep(1.06, 1.24, open);

/** Lids, blinks and arcs update at film rate: transitions read as frames, not tweens. */
export const FILM_FPS = 24;

const BLINK_CLOSE = 0.06;
const BLINK_HOLD = 0.03;
const BLINK_OPEN = 0.11;
const BLINK_TOTAL = BLINK_CLOSE + BLINK_HOLD + BLINK_OPEN;

/** Blink curve: 0 = open, 1 = closed. */
export function blinkCurve(t: number): number {
  if (t < 0 || t >= BLINK_TOTAL) return 0;
  if (t < BLINK_CLOSE) return smoothstep(0, BLINK_CLOSE, t);
  if (t < BLINK_CLOSE + BLINK_HOLD) return 1;
  return 1 - smoothstep(0, BLINK_OPEN, t - BLINK_CLOSE - BLINK_HOLD);
}

/** The VHS treatment is always on; the setting scales it from this floor up. */
export const vhsStrength = (setting: number): number => 0.35 + 0.65 * clamp(setting, 0, 1);

/**
 * Turns high-level inputs (state, emotion, gaze target) into per-frame eye
 * parameters. Motion is deliberately worn-tape, not camera-gimbal: the gaze
 * moves in small discrete jumps on a jittery tape clock with occasional
 * hold-then-snap, and the lids advance at film rate. Pure TypeScript with an
 * injectable random source so it is unit-testable.
 */
export class EyeAnimator {
  private time = 0;
  private initialized = false;
  private frame: EyeFrame;

  private open = 1;
  private crescent = 0;
  private cut = 0.42;
  private pupil = 1;
  private gazeX = 0;
  private gazeY = 0;
  private tilt = 0;
  private shiftX = 0;
  private shiftY = 0;
  private noise = 0;

  // Tape-stepped gaze.
  private nextTapeAt = 0;
  private holdUntil = 0;
  private snapNext = false;
  private jitterX = 0;
  private jitterY = 0;
  private wobbleX = 0;

  private nextBlinkAt: number;
  private blinkStart = -1;
  private pendingDouble = false;
  private lastBlinkToken = 0;
  private lastStressToken = 0;
  private lastWordToken = 0;
  private stressKick = 0;
  private wordKick = 0;
  private wordSign = 1;

  private glanceX = 0;
  private glanceY = 0;
  private nextGlanceAt = 1.5;
  private glanceUntil = 0;

  private thinkingSide = 1;
  private lastState: AssistantState = 'idle';

  private mood: EyePose | 'rest' = 'rest';
  private nextMoodAt = 2.5;

  private filmFrame = -1;

  private nextGlitchAt: number;
  private glitchEnd = -1;
  private nextGlitchJumpAt = 0;
  private glitchY = 0;
  private glitchH = 0;
  private glitchShift = 0;
  private seed = 0;
  private tapeJitter = 0;
  private tapeJitterEnd = -1;
  private nextTapeJitterAt = 0.8;
  private nextSeedAt = 0;

  constructor(private readonly random: () => number = Math.random) {
    this.nextBlinkAt = this.rand(2, 5);
    this.nextGlitchAt = this.rand(1.5, 4);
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
      this.lastWordToken = input.wordToken;
      this.frame.cx = input.layout.cx;
      this.frame.cy = input.layout.cy;
      this.frame.halfWidth = input.layout.halfWidth;
    }

    const expr = targetExpression(input.state, input.emotion, input.intensity);

    // State entry effects.
    if (input.state !== this.lastState) {
      if (input.state === 'thinking') this.thinkingSide = this.random() < 0.5 ? -1 : 1;
      if (input.state !== 'idle') this.mood = 'rest';
      this.lastState = input.state;
    }

    // ---- Blinking: quick, every 3-7 s, sometimes a glitchy double ---------
    if (input.blinkToken !== this.lastBlinkToken) {
      this.lastBlinkToken = input.blinkToken;
      this.blink();
    }
    if (input.state !== 'error' && t >= this.nextBlinkAt && this.blinkStart < 0) {
      this.blinkStart = t;
      this.pendingDouble = !reduced && this.random() < 0.18;
      this.nextBlinkAt = t + this.rand(3, 7) * expr.blinkRate;
    }
    let blink = 0;
    if (this.blinkStart >= 0) {
      const bt = t - this.blinkStart;
      blink = blinkCurve(bt);
      if (bt >= BLINK_TOTAL) {
        if (this.pendingDouble) {
          this.pendingDouble = false;
          this.blinkStart = t + this.rand(0.03, 0.09);
        } else {
          this.blinkStart = -1;
        }
      }
    }
    if (input.state === 'error') this.nextBlinkAt = Math.max(this.nextBlinkAt, t + 2);

    // ---- Lids -----------------------------------------------------------
    if (input.stressToken !== this.lastStressToken) {
      this.lastStressToken = input.stressToken;
      if (input.state === 'speaking') this.stressKick = 1;
    }
    if (input.wordToken !== this.lastWordToken) {
      this.lastWordToken = input.wordToken;
      if (input.state === 'speaking') {
        this.wordKick = this.rand(0.55, 1);
        this.wordSign = this.random() < 0.75 ? 1 : -1;
      }
    }
    this.stressKick = approach(this.stressKick, 0, dt, 0.12);
    this.wordKick = approach(this.wordKick, 0, dt, 0.07);

    // Idle drifts between poses; the rest of the time the state and emotion decide.
    if (!reduced && input.state === 'idle' && t >= this.nextMoodAt) {
      this.mood = this.pickMood();
      const short = this.mood === 'crescent' || this.mood === 'wide';
      this.nextMoodAt = t + (short ? this.rand(1.6, 3.2) : this.rand(2.8, 6.5));
    }
    const pose =
      input.overrides?.pose !== undefined
        ? EYE_POSES[input.overrides.pose]
        : input.state === 'idle' && this.mood !== 'rest'
          ? EYE_POSES[this.mood]
          : expr;
    let openTarget = input.overrides?.open ?? pose.open;
    let cutTarget = pose.cut;
    if (input.state === 'speaking' && !reduced) {
      // The lids answer the rhythm of the text: a flick per word, more on stressed
      // words, stronger with the reply's intensity.
      const amp = 0.025 + 0.05 * clamp(input.intensity, 0, 1);
      openTarget += amp * this.wordKick * this.wordSign + 0.07 * this.stressKick;
      openTarget += 0.02 * Math.sin(t * 5.3) * Math.sin(t * 2.1);
      cutTarget -= 0.06 * this.wordKick;
    } else if (input.state === 'speaking') {
      openTarget += 0.05 * this.stressKick;
    }
    this.open = approach(this.open, clamp(openTarget, 0, 1.4), dt, 0.12);
    this.crescent = approach(this.crescent, pose.crescent, dt, 0.13);
    this.cut = approach(this.cut, clamp(cutTarget, 0.3, 0.95), dt, 0.12);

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
    if (reduced) {
      const gazeTau = input.gazeMode === 'search' ? 0.35 : 0.1;
      this.gazeX = approach(this.gazeX, gx, dt, gazeTau);
      this.gazeY = approach(this.gazeY, gy, dt, gazeTau);
      this.jitterX = this.jitterY = this.wobbleX = 0;
    } else {
      this.tapeStep(t, gx, gy, input.gazeMode === 'search');
    }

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
    let pupilTarget = (input.overrides?.pupil ?? pose.pupil) * (1 + dil);
    if (!reduced) pupilTarget += 0.012 * Math.sin(t * 0.9);
    this.pupil = approach(this.pupil, clamp(pupilTarget, 0.5, 1.6), dt, 0.3);

    // ---- VHS ------------------------------------------------------------
    const vhs = vhsStrength(input.vhs);
    this.noise = approach(this.noise, input.state === 'error' ? 0.55 : 0, dt, 0.4);
    // Glitch slices: short bursts (a few frames) where a band of the picture shifts sideways.
    let glitchAmount = 0;
    if (!reduced) {
      if (this.glitchEnd < 0 && t >= this.nextGlitchAt) {
        this.glitchEnd = t + this.rand(0.06, 0.18);
        this.nextGlitchJumpAt = t;
      }
      if (this.glitchEnd >= 0) {
        if (t >= this.glitchEnd) {
          this.glitchEnd = -1;
          // More frequent when the VHS look is stronger or the eye is in error.
          const rate = 0.6 + vhs + this.noise * 2;
          this.nextGlitchAt = t + this.rand(2.2, 7) / rate;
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
    // Vertical jitter: the frame hops 1-2 px for a few frames, then settles.
    if (reduced) {
      this.tapeJitter = 0;
    } else if (this.tapeJitterEnd >= 0 && t >= this.tapeJitterEnd) {
      this.tapeJitterEnd = -1;
      this.tapeJitter = 0;
      this.nextTapeJitterAt = t + this.rand(0.6, 3.2) / (0.5 + vhs);
    } else if (this.tapeJitterEnd < 0 && t >= this.nextTapeJitterAt) {
      this.tapeJitterEnd = t + this.rand(0.04, 0.16);
      this.tapeJitter = (this.random() < 0.5 ? -1 : 1) * this.rand(0.8, 2.2) * vhs;
    }
    // Grain is regenerated every frame (twice a second with reduced motion).
    if (!reduced || t >= this.nextSeedAt) {
      this.seed = this.random();
      this.nextSeedAt = t + 0.5;
    }
    const flicker = reduced ? 0 : (this.random() - 0.5) * 0.045 * (vhs + this.noise);

    // ---- Output -----------------------------------------------------------
    const f = this.frame;
    f.cx = approach(f.cx, input.layout.cx, dt, 0.18);
    f.cy = approach(f.cy, input.layout.cy, dt, 0.18);
    f.halfWidth = approach(f.halfWidth, input.layout.halfWidth, dt, 0.18);

    f.gazeX = this.gazeX + this.jitterX;
    f.gazeY = this.gazeY + this.jitterY;
    f.pupil = this.pupil;
    f.tilt = this.tilt;
    f.shiftX = this.shiftX + this.wobbleX;
    f.shiftY = this.shiftY;

    // Lids advance on film frames (every frame in reduced motion).
    const film = Math.floor(t * FILM_FPS);
    if (reduced || film !== this.filmFrame) {
      this.filmFrame = film;
      f.openU = Math.max(0, this.open * (1 - blink));
      // The lower lid follows a little: up when narrowed, down when wide (rounder eye),
      // and it deepens into the crescent's arc.
      const lower = 0.55 + 0.45 * Math.min(this.open, 1.1) + Math.max(0, this.open - 1.1) * 1.6;
      const lowerTarget = lower + (1.15 - lower) * this.crescent;
      f.openL = Math.max(0, lowerTarget * (1 - 0.8 * blink * (1 - this.crescent)));
      f.crescent = this.crescent;
      // Blinking closes a crescent by pulling its upper edge down onto the lower lid.
      f.cut = this.cut + (1 - this.cut) * blink;
      f.ripple = rippleFor(this.open) * (1 - blink) * (1 - this.crescent);
    }
    f.vhs = vhs;
    f.noise = this.noise;
    f.flicker = flicker;
    f.seed = this.seed;
    f.glitchY = this.glitchY;
    f.glitchH = this.glitchH;
    f.glitchShift = this.glitchShift;
    f.glitchAmount = glitchAmount;
    f.jitterY = this.tapeJitter;
    f.time = t;
    return f;
  }

  /**
   * Worn-tape gaze: the displayed gaze only changes on an irregular ~8-14 Hz
   * clock, by a fraction of the way to the target, quantized and jittered. Now
   * and then it holds, then snaps the rest of the way.
   */
  private tapeStep(t: number, gx: number, gy: number, searching: boolean): void {
    if (t < this.nextTapeAt) return;
    this.nextTapeAt = t + this.rand(0.07, 0.125);
    const dx = gx - this.gazeX;
    const dy = gy - this.gazeY;
    const dist = Math.hypot(dx, dy);
    if (t < this.holdUntil) {
      // Holding: the picture sticks, only the tape jitters.
    } else if (!searching && dist > 0.12 && this.random() < 0.1) {
      this.holdUntil = t + this.rand(0.12, 0.35);
      this.snapNext = true;
    } else {
      const k = this.snapNext ? 1 : searching ? this.rand(0.12, 0.3) : this.rand(0.35, 0.75);
      this.snapNext = false;
      const q = 0.015;
      this.gazeX = Math.round((this.gazeX + dx * k) / q) * q;
      this.gazeY = Math.round((this.gazeY + dy * k) / q) * q;
      if (Math.abs(gx - this.gazeX) < q) this.gazeX = gx;
      if (Math.abs(gy - this.gazeY) < q) this.gazeY = gy;
    }
    this.jitterX = (this.random() - 0.5) * 0.024;
    this.jitterY = (this.random() - 0.5) * 0.016;
    this.wobbleX = this.random() < 0.25 ? (this.random() - 0.5) * 0.012 : 0;
  }

  private pickMood(): EyePose | 'rest' {
    const total = MOODS.reduce((a, m) => a + m.weight, 0);
    let r = this.random() * total;
    for (const m of MOODS) {
      r -= m.weight;
      if (r <= 0) return m.pose;
    }
    return 'rest';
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
      crescent: 0,
      cut: 0.42,
      glitchY: 0,
      glitchH: 0,
      glitchShift: 0,
      glitchAmount: 0,
      jitterY: 0,
      time: 0,
    };
  }
}
