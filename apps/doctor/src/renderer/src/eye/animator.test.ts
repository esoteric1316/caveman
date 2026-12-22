import { describe, expect, it } from 'vitest';
import {
  EyeAnimator,
  FILM_FPS,
  MOODS,
  approach,
  blinkCurve,
  rippleFor,
  vhsStrength,
  type EyeInputs,
} from './animator';
import {
  EMOTION_EXPRESSION,
  EYE_POSES,
  STATE_EXPRESSION,
  faceDilation,
  targetExpression,
} from './expression';

const inputs = (over: Partial<EyeInputs> = {}): EyeInputs => ({
  state: 'idle',
  emotion: 'neutral',
  intensity: 0,
  gaze: { x: 0, y: 0 },
  gazeMode: 'mouse',
  faceSize: null,
  reducedMotion: true,
  vhs: 0.5,
  stressToken: 0,
  wordToken: 0,
  blinkToken: 0,
  overrides: null,
  layout: { cx: 400, cy: 300, halfWidth: 200 },
  ...over,
});

/** A deterministic random source. */
function seeded(seed = 1): () => number {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

function run(anim: EyeAnimator, seconds: number, input: EyeInputs, step = 1 / 60) {
  let f = anim.update(0, input);
  for (let t = 0; t < seconds; t += step) f = anim.update(step, input);
  return f;
}

describe('expression', () => {
  it('narrows the lids by 25-30% while thinking', () => {
    const narrow = 1 - STATE_EXPRESSION.thinking.open;
    expect(narrow).toBeGreaterThanOrEqual(0.25);
    expect(narrow).toBeLessThanOrEqual(0.3);
    expect(STATE_EXPRESSION.thinking.blinkRate).toBeGreaterThan(1);
  });

  it('applies emotion only while speaking, scaled by intensity', () => {
    expect(targetExpression('idle', 'surprised', 1)).toEqual(STATE_EXPRESSION.idle);
    const speaking = STATE_EXPRESSION.speaking.open;
    expect(targetExpression('speaking', 'surprised', 0).open).toBe(speaking);
    expect(targetExpression('speaking', 'surprised', 1).open).toBe(
      EMOTION_EXPRESSION.surprised.open,
    );
    expect(targetExpression('speaking', 'tired', 0.5).open).toBeCloseTo(
      (speaking + EMOTION_EXPRESSION.tired.open) / 2,
    );
  });

  it('rests slightly narrowed and defines the reference poses', () => {
    expect(STATE_EXPRESSION.idle.open).toBeLessThan(1);
    expect(STATE_EXPRESSION.idle.open).toBeGreaterThan(0.8);
    expect(1 - EYE_POSES.narrowed.open).toBeCloseTo(0.3, 1);
    expect(1 - EYE_POSES['half-lidded'].open).toBeCloseTo(0.55, 1);
    expect(rippleFor(EYE_POSES.wide.open)).toBe(1);
    expect(rippleFor(EYE_POSES.normal.open)).toBe(0);
    expect(EYE_POSES.crescent.crescent).toBe(1);
    expect(EYE_POSES['thin-crescent'].cut).toBeGreaterThan(EYE_POSES.crescent.cut);
  });

  it('curls into a crescent for smug and amused replies, thinner when faint', () => {
    const strong = targetExpression('speaking', 'smug', 1);
    expect(strong.crescent).toBe(1);
    expect(strong.cut).toBeCloseTo(EMOTION_EXPRESSION.smug.cut);
    const faint = targetExpression('speaking', 'amused', 0.25);
    expect(faint.crescent).toBe(1);
    expect(faint.cut).toBeGreaterThan(strong.cut);
    expect(targetExpression('speaking', 'smug', 0).crescent).toBe(0);
    expect(targetExpression('speaking', 'curious', 1).crescent).toBe(0);
  });

  it('maps emotions to wider, narrower and half-lidded eyes', () => {
    expect(EMOTION_EXPRESSION.curious.open).toBeGreaterThan(1);
    expect(EMOTION_EXPRESSION.surprised.pupil).toBeGreaterThan(1);
    expect(EMOTION_EXPRESSION.suspicious.open).toBeLessThan(0.85);
    expect(EMOTION_EXPRESSION.serious.open).toBeLessThan(0.85);
    expect(EMOTION_EXPRESSION.calm.open).toBe(1);
    expect(EMOTION_EXPRESSION.tired.open).toBeLessThanOrEqual(0.6);
    expect(EMOTION_EXPRESSION.bored.open).toBeLessThanOrEqual(0.6);
  });

  it('clamps bad intensities', () => {
    expect(targetExpression('speaking', 'surprised', 5).open).toBe(
      EMOTION_EXPRESSION.surprised.open,
    );
    expect(targetExpression('speaking', 'surprised', Number.NaN).open).toBe(
      STATE_EXPRESSION.speaking.open,
    );
  });

  it('dilates for a near face and contracts for a far one', () => {
    expect(faceDilation(0.5)).toBeGreaterThan(0);
    expect(faceDilation(0.1)).toBeLessThan(0);
    expect(faceDilation(null)).toBe(0);
  });
});

describe('animator', () => {
  it('eases instead of jumping', () => {
    expect(approach(0, 1, 1 / 60, 0.15)).toBeLessThan(0.2);
    expect(approach(0, 1, 0.6, 0.15)).toBeGreaterThan(0.95);
  });

  it('blink curve closes and reopens', () => {
    expect(blinkCurve(0)).toBe(0);
    expect(blinkCurve(0.085)).toBe(1);
    expect(blinkCurve(1)).toBe(0);
  });

  it('settles at the thinking openness within ~600ms', () => {
    const anim = new EyeAnimator(seeded(3));
    run(anim, 1, inputs());
    // Pin the next blink far away so it does not interfere.
    const f = run(anim, 0.6, inputs({ state: 'thinking' }));
    expect(f.openU).toBeGreaterThan(0.68);
    expect(f.openU).toBeLessThan(0.8);
  });

  it('nearly closes in the error state and adds noise', () => {
    const anim = new EyeAnimator(seeded(5));
    const f = run(anim, 2, inputs({ state: 'error' }));
    expect(f.openU).toBeLessThan(0.15);
    expect(f.noise).toBeGreaterThan(0.4);
  });

  it('blinks when the blink token changes', () => {
    const anim = new EyeAnimator(seeded(7));
    run(anim, 0.2, inputs());
    anim.update(1 / 60, inputs({ blinkToken: 1 }));
    const f = anim.update(0.07, inputs({ blinkToken: 1 }));
    expect(f.openU).toBeLessThan(0.3);
  });

  it('blinks on its own every few seconds', () => {
    const anim = new EyeAnimator(seeded(11));
    let minOpen = 1;
    anim.update(0, inputs());
    for (let i = 0; i < 60 * 8; i++)
      minOpen = Math.min(minOpen, anim.update(1 / 60, inputs()).openU);
    expect(minOpen).toBeLessThan(0.2);
  });

  it('keeps the gaze within natural limits', () => {
    const anim = new EyeAnimator(seeded(2));
    const f = run(anim, 1, inputs({ gaze: { x: 5, y: 5 } }));
    expect(Math.hypot(f.gazeX, f.gazeY)).toBeLessThanOrEqual(1.0001);
  });

  it('follows the gaze target', () => {
    const anim = new EyeAnimator(seeded(2));
    const f = run(anim, 1, inputs({ gaze: { x: -0.6, y: 0.2 } }));
    expect(f.gazeX).toBeCloseTo(-0.6, 1);
    expect(f.gazeY).toBeCloseTo(0.2, 1);
  });

  it('survives huge or invalid frame gaps', () => {
    const anim = new EyeAnimator(seeded(2));
    const f = anim.update(Number.NaN, inputs());
    expect(Number.isFinite(f.openU)).toBe(true);
    const g = anim.update(10, inputs({ state: 'thinking' }));
    expect(g.openU).toBeGreaterThan(0.75); // clamped dt: no instant jump
  });

  it('honors dev overrides', () => {
    const anim = new EyeAnimator(seeded(2));
    const f = run(
      anim,
      1.5,
      inputs({ overrides: { open: 0.4, pupil: 1.4, gaze: { x: 0.5, y: 0 } } }),
    );
    expect(f.pupil).toBeCloseTo(1.4, 1);
    expect(f.gazeX).toBeCloseTo(0.5, 1);
  });

  it('dilates the pupil with a near face only in face mode', () => {
    const a = run(new EyeAnimator(seeded(1)), 2, inputs({ gazeMode: 'face', faceSize: 0.5 }));
    const b = run(new EyeAnimator(seeded(1)), 2, inputs({ gazeMode: 'mouse', faceSize: 0.5 }));
    expect(a.pupil).toBeGreaterThan(b.pupil);
  });

  it('drifts between half-lidded and wide open while idle', () => {
    const anim = new EyeAnimator(seeded(19));
    const input = inputs({ reducedMotion: false });
    anim.update(0, input);
    let min = 2;
    let max = 0;
    for (let i = 0; i < 60 * 60; i++) {
      const f = anim.update(1 / 60, input);
      if (f.openU > 0.3) min = Math.min(min, f.openU); // ignore blinks
      max = Math.max(max, f.openU);
    }
    expect(min).toBeLessThan(0.7);
    expect(max).toBeGreaterThan(1.2);
  });

  it('does not drift in reduced motion or while thinking', () => {
    const a = run(new EyeAnimator(seeded(19)), 30, inputs({ reducedMotion: true }));
    expect(a.openU).toBeCloseTo(STATE_EXPRESSION.idle.open, 1);
    const b = run(
      new EyeAnimator(seeded(19)),
      30,
      inputs({ reducedMotion: false, state: 'thinking' }),
    );
    expect(b.openU).toBeGreaterThan(0.6);
    expect(b.openU).toBeLessThan(0.8);
  });

  it('shows the vibration arcs only when the eye is wide', () => {
    expect(rippleFor(1)).toBe(0);
    expect(rippleFor(0.6)).toBe(0);
    expect(rippleFor(1.3)).toBe(1);
    expect(MOODS.some((m) => m.pose === 'wide')).toBe(true);
    const wide = run(new EyeAnimator(seeded(4)), 1.5, inputs({ overrides: { open: 1.3 } }));
    expect(wide.ripple).toBeGreaterThan(0.8);
    const narrow = run(new EyeAnimator(seeded(4)), 1.5, inputs({ overrides: { open: 0.6 } }));
    expect(narrow.ripple).toBe(0);
  });

  it('produces short glitch slices through the eye, never in reduced motion', () => {
    const anim = new EyeAnimator(seeded(23));
    const input = inputs({ reducedMotion: false, vhs: 1 });
    anim.update(0, input);
    let frames = 0;
    let longest = 0;
    let run = 0;
    for (let i = 0; i < 60 * 30; i++) {
      const f = anim.update(1 / 60, input);
      if (f.glitchAmount > 0) {
        frames++;
        run++;
        longest = Math.max(longest, run);
        expect(Math.abs(f.glitchY - 300)).toBeLessThanOrEqual(0.56 * 200);
      } else run = 0;
    }
    expect(frames).toBeGreaterThan(0);
    expect(longest).toBeLessThanOrEqual(12); // a few frames, not a lasting tear
    const calm = new EyeAnimator(seeded(23));
    for (let i = 0; i < 60 * 30; i++)
      expect(calm.update(1 / 60, inputs({ vhs: 1 })).glitchAmount).toBe(0);
  });

  it('moves the gaze in stepped, jittery tape jumps that still reach the target', () => {
    const anim = new EyeAnimator(seeded(31));
    const input = inputs({ reducedMotion: false, gaze: { x: 0.6, y: -0.3 } });
    anim.update(0, input);
    const xs: number[] = [];
    for (let i = 0; i < 90; i++) xs.push(anim.update(1 / 60, input).gazeX);
    let changes = 0;
    for (let i = 1; i < xs.length; i++) if (xs[i] !== xs[i - 1]) changes++;
    // Held between tape steps: far fewer changes than frames.
    expect(changes).toBeLessThan(30);
    expect(changes).toBeGreaterThan(5);
    const f = run(anim, 1.5, input);
    expect(f.gazeX).toBeCloseTo(0.6, 1);
    expect(f.gazeY).toBeCloseTo(-0.3, 1);
  });

  it('advances the lids at film rate outside reduced motion', () => {
    const anim = new EyeAnimator(seeded(9));
    const narrow = inputs({ reducedMotion: false, overrides: { pose: 'narrowed' } });
    anim.update(0, narrow);
    let changes = 0;
    let prev = anim.current.openU;
    for (let i = 0; i < 60; i++) {
      const f = anim.update(1 / 60, narrow);
      if (f.openU !== prev) changes++;
      prev = f.openU;
    }
    expect(changes).toBeLessThanOrEqual(FILM_FPS + 1);
    expect(changes).toBeGreaterThan(3);
  });

  it('forms the crescent from the dev pose, with no arcs, and blinks it shut', () => {
    const anim = new EyeAnimator(seeded(4));
    const f = run(anim, 1.5, inputs({ overrides: { pose: 'crescent' } }));
    expect(f.crescent).toBeGreaterThan(0.95);
    expect(f.cut).toBeCloseTo(EYE_POSES.crescent.cut, 1);
    expect(f.ripple).toBe(0);
    const fullCut = f.cut;
    anim.blink();
    const closed = anim.update(0.07, inputs({ overrides: { pose: 'crescent' } }));
    expect(closed.cut).toBeGreaterThan(0.9);
    const thin = run(
      new EyeAnimator(seeded(4)),
      1.5,
      inputs({ overrides: { pose: 'thin-crescent' } }),
    );
    expect(thin.cut).toBeGreaterThan(fullCut);
  });

  it('moves the lids with the words while speaking', () => {
    const anim = new EyeAnimator(seeded(12));
    const base = { reducedMotion: false, state: 'speaking' as const, intensity: 1 };
    run(anim, 1, inputs(base));
    const values = new Set<number>();
    for (let w = 1; w <= 12; w++) {
      for (let i = 0; i < 8; i++)
        values.add(Math.round(anim.update(1 / 60, inputs({ ...base, wordToken: w })).openU * 100));
    }
    expect(values.size).toBeGreaterThan(3);
  });

  it('keeps the VHS treatment on even at the lowest setting', () => {
    expect(vhsStrength(0)).toBeGreaterThan(0.3);
    expect(vhsStrength(1)).toBe(1);
  });

  it('hops the picture vertically now and then, never with reduced motion', () => {
    const tape = new EyeAnimator(seeded(23));
    const calm = new EyeAnimator(seeded(23));
    const hops = new Set<number>();
    const seeds = new Set<number>();
    tape.update(0, inputs({ reducedMotion: false }));
    calm.update(0, inputs());
    for (let i = 0; i < 60 * 12; i++) {
      const f = tape.update(1 / 60, inputs({ reducedMotion: false }));
      hops.add(Math.sign(f.jitterY));
      if (i < 10) seeds.add(f.seed);
      expect(Math.abs(f.jitterY)).toBeLessThanOrEqual(2.2);
      expect(calm.update(1 / 60, inputs()).jitterY).toBe(0);
    }
    expect(hops.has(0)).toBe(true);
    expect(hops.size).toBeGreaterThan(1);
    // Grain is regenerated every frame.
    expect(seeds.size).toBe(10);
  });
});
