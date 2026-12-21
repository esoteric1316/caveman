import { nativeImage, type NativeImage } from 'electron';

/**
 * Draws the tray icon procedurally (a small almond eye) so the app ships no
 * binary assets. Pixels are BGRA as nativeImage.createFromBitmap expects.
 */
export function createEyeIcon(size = 32): NativeImage {
  const buf = Buffer.alloc(size * size * 4);
  const s = size / 2;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const x = (px + 0.5 - s) / (s * 0.92);
      const y = -(py + 0.5 - s) / (s * 0.92);
      const shape = Math.max(0, 1 - x * x) ** 0.85;
      const top = 0.5 * shape;
      const bottom = -0.38 * shape;
      const edge = 0.09;
      let a = 0;
      let c = 0;
      const inside = y < top && y > bottom && Math.abs(x) < 1;
      const nearEdge =
        Math.abs(y - top) < edge * shape + 0.04 || Math.abs(y - bottom) < edge * shape * 0.6 + 0.03;
      if (inside) {
        const r = Math.hypot(x, y + 0.04);
        c = r < 0.16 ? 20 : r < 0.36 ? 70 : 215;
        a = 255;
      }
      if (nearEdge && Math.abs(x) < 1) {
        c = inside ? Math.min(c, 150) : 200;
        a = 255;
      }
      const i = (py * size + px) * 4;
      buf[i] = Math.min(255, c + 12); // B (slightly cool)
      buf[i + 1] = c; // G
      buf[i + 2] = Math.max(0, c - 6); // R
      buf[i + 3] = a;
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}
