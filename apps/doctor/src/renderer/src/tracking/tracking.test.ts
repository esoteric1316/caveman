import { describe, expect, it } from 'vitest';
import { faceToGaze, pickLargest } from './faceMath';
import { GazeController, IDLE_SCAN_MS, SEARCH_DELAY_MS } from './gaze';
import { OneEuroFilter } from './oneEuro';

describe('face mapping', () => {
  it('mirrors: a user moving to their left makes the eye look to screen-left', () => {
    // Moving to their left, the user appears on the RIGHT of the raw camera frame.
    const g = faceToGaze({ x: 0.7, y: 0.3, w: 0.2, h: 0.3 });
    expect(g.x).toBeLessThan(0);
  });

  it('looks up when the face is high in the frame', () => {
    expect(faceToGaze({ x: 0.4, y: 0.0, w: 0.2, h: 0.2 }).y).toBeLessThan(0);
  });

  it('is centered for a centered face and stays within limits', () => {
    const c = faceToGaze({ x: 0.4, y: 0.4, w: 0.2, h: 0.25 });
    expect(c.x).toBeCloseTo(0);
    expect(c.y).toBeCloseTo(0);
    const edge = faceToGaze({ x: -0.5, y: 1.5, w: 0.1, h: 0.1 });
    expect(Math.abs(edge.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(edge.y)).toBeLessThanOrEqual(1);
  });

  it('follows the largest face', () => {
    const big = { x: 0.1, y: 0.1, w: 0.4, h: 0.4 };
    expect(pickLargest([{ x: 0.6, y: 0.6, w: 0.1, h: 0.1 }, big])).toBe(big);
    expect(pickLargest([])).toBeNull();
  });
});

describe('GazeController', () => {
  const face = { x: 0.3, y: -0.2, size: 0.3 };

  it('follows the mouse when tracking is off', () => {
    const g = new GazeController(() => 0.5);
    expect(
      g.update(0, { trackingActive: false, face: null, pointer: { x: 0.4, y: 0.1 } }),
    ).toMatchObject({ mode: 'mouse', x: 0.4 });
    expect(g.update(0, { trackingActive: false, face: null, pointer: null }).mode).toBe('center');
  });

  it('holds, then searches after ~2s without a face, then blinks when it returns', () => {
    const g = new GazeController(() => 0.9);
    expect(g.update(0, { trackingActive: true, face, pointer: null })).toMatchObject({
      mode: 'face',
      blink: false,
    });
    expect(g.update(500, { trackingActive: true, face: null, pointer: null })).toMatchObject({
      mode: 'face',
      x: 0.3,
    });
    expect(
      g.update(500 + SEARCH_DELAY_MS + 10, { trackingActive: true, face: null, pointer: null })
        .mode,
    ).toBe('search');
    const back = g.update(4000, { trackingActive: true, face, pointer: null });
    expect(back).toMatchObject({ mode: 'face', blink: true, faceSize: 0.3 });
    expect(g.update(4050, { trackingActive: true, face, pointer: null }).blink).toBe(false);
  });

  it('scans the room when the pointer stays still, and snaps back when it moves', () => {
    const g = new GazeController(() => 0.9);
    const still = { trackingActive: false, face: null, pointer: { x: 0.2, y: 0 } };
    expect(g.update(0, still).mode).toBe('mouse');
    expect(g.update(IDLE_SCAN_MS - 100, still).mode).toBe('mouse');
    expect(g.update(IDLE_SCAN_MS + 100, still).mode).toBe('search');
    const moved = { ...still, pointer: { x: -0.5, y: 0.1 } };
    expect(g.update(IDLE_SCAN_MS + 200, moved)).toMatchObject({ mode: 'mouse', x: -0.5 });
  });

  it('does not blink for a single dropped frame', () => {
    const g = new GazeController();
    g.update(0, { trackingActive: true, face, pointer: null });
    g.update(60, { trackingActive: true, face: null, pointer: null });
    expect(g.update(120, { trackingActive: true, face, pointer: null }).blink).toBe(false);
  });
});

describe('OneEuroFilter', () => {
  it('smooths jitter but converges on a held value', () => {
    const f = new OneEuroFilter(1, 0.01);
    let out = 0;
    for (let i = 0; i < 200; i++) out = f.filter(i % 2 === 0 ? 0.52 : 0.48, i * 55);
    expect(Math.abs(out - 0.5)).toBeLessThan(0.02);
    f.reset();
    expect(f.filter(3, 0)).toBe(3);
  });
});
