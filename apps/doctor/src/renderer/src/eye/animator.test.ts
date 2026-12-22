import { describe, expect, it } from 'vitest';
import {
  EyeAnimator,
  GAZE_COLUMNS,
  GAZE_ROWS,
  snapTo,
  vhsStrength,
  type EyeFrame,
  type EyeInputs,
} from './animator';
import { EYE_POSES, POSES, faceDilation, hasArcs, posesFor } from './expression';

const inputs = (over: Partial<EyeInputs> = {}): EyeInputs => ({
  state: 'idle',
  emotion: 'neutral',
  intensity: 0,
  gaze: { x: 0, y: 0 },
  gazeMode: 'mouse',
  faceSize: null,
  reducedMotion: false,
  vhs: 0.5,
  stressToken: 0,
  wordToken: 0,
  blinkToken: 0,
  alertToken: 0,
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

/** Runs at 60 fps and returns a copy of every frame. */
function film(anim: EyeAnimator, seconds: number, at: (t: number) => EyeInputs): EyeFrame[] {
  const out: EyeFrame[] = [];
  for (let i = 0; i < seconds * 60; i++) out.push({ ...anim.update(1 / 60, at(i / 60)) });
  return out;
}
const hold = (seconds: number, over: Partial<EyeInputs>, seed = 1): EyeFrame[] =>
  film(new EyeAnimator(seeded(seed)), seconds, () => inputs(over));
const lidKey = (f: EyeFrame): string => `${f.up.toFixed(3)}/${f.lo.toFixed(3)}`;

describe('poses', () => {
  const height = (p: { up: number; lo: number }): number => p.up + p.lo;

  it('matches the reference proportions', () => {
    const normal = height(EYE_POSES.normal);
    expect(1 - height(EYE_POSES.narrowed) / normal).toBeCloseTo(0.31, 1);
    expect(1 - height(EYE_POSES['half-lidded']) / normal).toBeCloseTo(0.55, 1);
    expect(height(EYE_POSES.wide)).toBeGreaterThan(normal * 1.3);
    expect(height(POSES.rest)).toBeLessThan(normal);
    expect(height(EYE_POSES['thin-crescent'])).toBeLessThan(0.15);
    expect(EYE_POSES.crescent.crescent && EYE_POSES['thin-crescent'].crescent).toBe(true);
  });

  it('draws vibration arcs for the wide eye only', () => {
    for (const [name, p] of Object.entries(POSES))
      expect(hasArcs(p.up), name).toBe(name === 'wide');
  });

  it('maps speech emotions to the requested poses', () => {
    const say = (e: EyeInputs['emotion'], t = 0.8): string => posesFor('speaking', e, t).hold;
    expect(say('curious')).toBe('wide');
    expect(say('surprised')).toBe('wide');
    expect(say('serious')).toBe('narrowed');
    expect(say('suspicious')).toBe('narrowed');
    expect(say('smug')).toBe('crescent');
    expect(say('amused')).toBe('crescent');
    expect(say('amused', 0.2)).toBe('thin-crescent');
    expect(say('calm')).toBe('normal');
    expect(say('bored')).toBe('half-lidded');
    expect(say('curious', Number.NaN)).toBe('normal');
    expect(posesFor('thinking', 'surprised', 1).hold).toBe('narrowed');
  });

  it('dilates for a near face in steps', () => {
    expect(faceDilation(0.5)).toBeGreaterThan(0);
    expect(faceDilation(0.1)).toBeLessThan(0);
    expect(faceDilation(0.25)).toBe(0);
    expect(faceDilation(null)).toBe(0);
  });
});

describe('pose-to-pose motion', () => {
  it('cuts to a new pose with no in-between frames, and tears the picture', () => {
    const anim = new EyeAnimator(seeded(3));
    const frames = film(anim, 1, (t) =>
      inputs({ overrides: { pose: t < 0.5 ? 'narrowed' : 'crescent' } }),
    );
    const { narrowed, crescent } = EYE_POSES;
    const known = [narrowed, crescent].map((p) => lidKey({ ...frames[0]!, ...p, crescent: 0 }));
    expect(new Set(frames.map(lidKey)).size).toBe(2);
    for (const f of frames) expect(known).toContain(lidKey(f));
    const cut = frames.findIndex((f) => f.crescent === 1);
    expect(cut / 60).toBeLessThan(0.65);
    expect(frames[cut]!.glitchAmount).toBe(1);
    expect(frames[cut]!.jitterY).not.toBe(0);
  });

  it('snaps the pupil between the fixed positions only', () => {
    const anim = new EyeAnimator(seeded(5));
    const frames = film(anim, 12, (t) =>
      inputs({ gaze: { x: Math.sin(t * 1.3), y: Math.cos(t * 0.9) } }),
    );
    const near = (slots: readonly number[], v: number): boolean =>
      slots.some((s) => Math.abs(s - v) <= 0.0101);
    for (const f of frames) {
      expect(near(GAZE_COLUMNS, f.gazeX)).toBe(true);
      expect(near(GAZE_ROWS, f.gazeY)).toBe(true);
    }
    const columns = new Set(frames.map((f) => snapTo(GAZE_COLUMNS, f.gazeX, 9)));
    expect(columns.size).toBe(5);
  });

  it('changes pose data at most about 12 times a second', () => {
    const frames = film(new EyeAnimator(seeded(8)), 20, (t) =>
      inputs({
        state: 'speaking',
        emotion: 'curious',
        intensity: 0.8,
        wordToken: Math.floor(t * 4),
        stressToken: Math.floor(t),
        gaze: { x: Math.sin(t * 5), y: 0 },
      }),
    );
    let changes = 0;
    for (let i = 1; i < frames.length; i++)
      if (frames[i]!.gazeX !== frames[i - 1]!.gazeX) changes++;
    expect(changes / 20).toBeLessThanOrEqual(12.5);
  });

  it('holds a slot when the target sits on a border', () => {
    expect(snapTo(GAZE_COLUMNS, 0.26, 0)).toBe(0);
    expect(snapTo(GAZE_COLUMNS, 0.4, 0)).toBe(0.5);
    expect(snapTo(GAZE_COLUMNS, 0.24, 0.5)).toBe(0.5);
  });

  it('looks far to every side', () => {
    const at = (x: number, y: number): EyeFrame => hold(0.5, { gaze: { x, y } }).at(-1)!;
    expect(at(-1, 0).gazeX).toBeCloseTo(-0.95, 1);
    expect(at(1, 0).gazeX).toBeCloseTo(0.95, 1);
    expect(at(0, -1).gazeY).toBeCloseTo(-0.8, 1);
    expect(at(5, 5).gazeY).toBeCloseTo(0.8, 1);
  });

  it('is never frozen while speaking', () => {
    for (const emotion of ['curious', 'serious', 'smug', 'calm', 'bored', 'amused'] as const) {
      const frames = film(new EyeAnimator(seeded(12)), 8, () =>
        inputs({ state: 'speaking', emotion, intensity: 0.8 }),
      );
      let longest = 0;
      let run = 0;
      for (let i = 1; i < frames.length; i++) {
        run = lidKey(frames[i]!) === lidKey(frames[i - 1]!) ? run + 1 : 0;
        longest = Math.max(longest, run);
      }
      expect(longest / 60, emotion).toBeLessThan(2.1);
    }
  });

  it('flicks the lids with the words', () => {
    const frames = film(new EyeAnimator(seeded(2)), 0.7, (t) =>
      inputs({ state: 'speaking', emotion: 'neutral', wordToken: Math.floor(t * 4) }),
    );
    expect(new Set(frames.map(lidKey)).size).toBeGreaterThan(1);
  });

  it('visits many poses while idle but rests most of the time', () => {
    const seen = new Set(hold(240, {}, 19).map((f) => (f.crescent ? 'c' : '') + f.up.toFixed(2)));
    for (const p of [POSES.rest, EYE_POSES.wide, EYE_POSES.narrowed, EYE_POSES['half-lidded']])
      expect(seen).toContain(p.up.toFixed(2));
    expect(seen).toContain(`c${EYE_POSES.crescent.up.toFixed(2)}`);
  });

  it('snaps wide open and straight ahead on the wake word', () => {
    const anim = new EyeAnimator(seeded(4));
    film(anim, 1, () => inputs({ gaze: { x: 1, y: 0 } }));
    const f = anim.update(
      1 / 60,
      inputs({ gaze: { x: 1, y: 0 }, state: 'listening', alertToken: 1 }),
    );
    expect(f.up).toBe(EYE_POSES.wide.up);
    expect(f.ripple).toBe(1);
    expect(f.gazeX).toBeCloseTo(0, 1);
  });

  it('blinks in a few hard frames every 3-7 seconds', () => {
    const frames = hold(60, { overrides: { pose: 'normal' } }, 11);
    const shut = frames.map((f) => f.up < -0.2);
    let blinks = 0;
    let longest = 0;
    let run = 0;
    shut.forEach((s, i) => {
      if (s && !shut[i - 1]) blinks++;
      run = s ? run + 1 : 0;
      longest = Math.max(longest, run);
    });
    expect(blinks).toBeGreaterThanOrEqual(8);
    expect(blinks).toBeLessThanOrEqual(28); // some are double
    expect(longest / 60).toBeLessThan(0.15);
    expect(new Set(frames.map(lidKey)).size).toBeLessThanOrEqual(4);
  });

  it('blinks on request, also in a crescent', () => {
    const anim = new EyeAnimator(seeded(7));
    const over = { overrides: { pose: 'crescent' as const } };
    film(anim, 0.3, () => inputs(over));
    const frames = film(anim, 0.2, () => inputs({ ...over, blinkToken: 1 }));
    expect(Math.min(...frames.map((f) => f.up + f.lo))).toBeLessThan(0.02);
  });

  it('nearly shuts and gets noisy in the error state', () => {
    const f = hold(1, { state: 'error' }).at(-1)!;
    expect(f.up + f.lo).toBeLessThan(0.15);
    expect(f.noise).toBeGreaterThan(0.4);
  });

  it('honors dev overrides', () => {
    const f = hold(0.5, { overrides: { open: 0.4, pupil: 1.4, gaze: { x: 0.5, y: 0 } } }).at(-1)!;
    expect(f.pupil).toBeCloseTo(1.4, 1);
    expect(f.gazeX).toBeCloseTo(0.5, 1);
    expect(f.up).toBeLessThan(EYE_POSES.normal.up);
  });

  it('survives huge or invalid frame gaps', () => {
    const anim = new EyeAnimator(seeded(2));
    expect(Number.isFinite(anim.update(Number.NaN, inputs()).up)).toBe(true);
    expect(Number.isFinite(anim.update(1e9, inputs()).up)).toBe(true);
  });
});

describe('tape', () => {
  it('regenerates grain every frame and tears only for a few frames', () => {
    const frames = hold(30, { vhs: 1 }, 23);
    expect(new Set(frames.slice(0, 10).map((f) => f.seed)).size).toBe(10);
    let longest = 0;
    let run = 0;
    for (const f of frames) {
      run = f.glitchAmount > 0 ? run + 1 : 0;
      longest = Math.max(longest, run);
    }
    expect(longest).toBeGreaterThan(0);
    expect(longest).toBeLessThanOrEqual(20);
  });

  it('is calm with reduced motion: no tears, hops, flicker or mood changes', () => {
    const frames = hold(40, { reducedMotion: true, vhs: 1 }, 23);
    for (const f of frames) {
      expect(f.glitchAmount).toBe(0);
      expect(f.jitterY).toBe(0);
      expect(f.flicker).toBe(0);
    }
    expect(new Set(frames.map(lidKey)).size).toBeLessThanOrEqual(4); // rest and its blink
  });

  it('keeps the VHS treatment on even at the lowest setting', () => {
    expect(vhsStrength(0)).toBeGreaterThan(0.3);
    expect(vhsStrength(1)).toBe(1);
  });
});
