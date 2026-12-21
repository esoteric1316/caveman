import { describe, expect, it } from 'vitest';
import { EyeAnimator, MOODS, approach, blinkCurve, rippleFor, type EyeInputs } from './animator';
import { EMOTION_EXPRESSION, STATE_EXPRESSION, faceDilation, targetExpression } from './expression';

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
    expect(targetExpression('speaking', 'surprised', 0).open).toBe(1);
    expect(targetExpression('speaking', 'surprised', 1).open).toBe(
      EMOTION_EXPRESSION.surprised.open,
    );
    expect(targetExpression('speaking', 'tired', 0.5).open).toBeCloseTo(0.75);
  });

  it('maps emotions to wider, narrower and half-lidded eyes', () => {
    expect(EMOTION_EXPRESSION.curious.open).toBeGreaterThan(1);
    expect(EMOTION_EXPRESSION.surprised.pupil).toBeGreaterThan(1);
    expect(EMOTION_EXPRESSION.suspicious.open).toBeLessThan(0.85);
    expect(EMOTION_EXPRESSION.tired.open).toBeLessThanOrEqual(0.6);
  });

  it('clamps bad intensities', () => {
    expect(targetExpression('speaking', 'surprised', 5).open).toBe(
      EMOTION_EXPRESSION.surprised.open,
    );
    expect(targetExpression('speaking', 'surprised', Number.NaN).open).toBe(1);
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
    expect(a.openU).toBeGreaterThan(0.9);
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
    expect(MOODS.some((m) => rippleFor(m.open) > 0.9)).toBe(true);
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
});
