import { describe, expect, it } from 'vitest';
import { CHAT_W, pointerToGaze, stageLayout } from './layout';

describe('stage layout', () => {
  it('keeps the eye out from under the chat panel', () => {
    const open = stageLayout(1200, 800, true);
    expect(open.cx + open.halfWidth).toBeLessThan(1200 - CHAT_W);
    expect(stageLayout(1200, 800, false).cx).toBe(600);
  });

  it('shifts right when the dev menu is open', () => {
    expect(stageLayout(1200, 800, true, true).cx).toBeGreaterThan(stageLayout(1200, 800, true).cx);
  });

  it('maps the pointer to a clamped gaze', () => {
    const l = stageLayout(1000, 800, false);
    expect(pointerToGaze(l.cx, l.cy, l)).toEqual({ x: 0, y: 0 });
    expect(pointerToGaze(-5000, 99999, l)).toEqual({ x: -1, y: 1 });
  });
});
