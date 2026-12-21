import { describe, expect, it } from 'vitest';
import { RenderQuality } from './EyeView';

const feed = (q: RenderQuality, ms: number, n: number) => {
  let changed = 0;
  for (let i = 0; i < n; i++) if (q.sample(ms)) changed++;
  return changed;
};

describe('RenderQuality', () => {
  it('keeps full resolution at 60 fps', () => {
    const q = new RenderQuality(1000 / 60);
    feed(q, 16.7, 600);
    expect(q.scale).toBe(1);
  });

  it('lowers the scale when frames are slow, never below 0.5', () => {
    const q = new RenderQuality(1000 / 60);
    feed(q, 40, 2000);
    expect(q.scale).toBe(0.5);
  });

  it('recovers when frames are fast again', () => {
    const q = new RenderQuality(1000 / 60);
    feed(q, 40, 200);
    const low = q.scale;
    feed(q, 16, 2000);
    expect(low).toBeLessThan(1);
    expect(q.scale).toBe(1);
  });

  it('judges a capped widget against its own frame budget', () => {
    const q = new RenderQuality(1000 / 30);
    feed(q, 33.4, 600);
    expect(q.scale).toBe(1);
  });
});
