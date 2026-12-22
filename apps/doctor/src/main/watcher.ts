import { desktopCapturer, powerMonitor } from 'electron';
import type { Result, Settings, WatchSample } from '@shared/types';

const WIDTH = 64;
const HEIGHT = 36;
/** Brightness steps (0-255) a cell must move to count as changed. */
const CELL_DELTA = 18;

/** Share of cells that differ between two BGRA thumbnails. */
export function changedShare(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length || a.length === 0) return 1;
  let changed = 0;
  for (let i = 0; i + 3 < a.length; i += 4) {
    const la = a[i]! * 0.11 + a[i + 1]! * 0.59 + a[i + 2]! * 0.3;
    const lb = b[i]! * 0.11 + b[i + 1]! * 0.59 + b[i + 2]! * 0.3;
    if (Math.abs(la - lb) > CELL_DELTA) changed++;
  }
  return changed / (a.length / 4);
}

/**
 * The eyes of proactive mode: compares postage-stamp screenshots in memory and
 * reads the system idle time. Free, local, and nothing is stored or sent.
 */
export class Watcher {
  private last: Uint8Array | null = null;

  constructor(private readonly settings: () => Settings) {}

  async sample(): Promise<Result<WatchSample>> {
    const { autonomy, permissions } = this.settings();
    if (!autonomy.enabled) {
      this.last = null;
      return { ok: false, error: 'Proactive mode is off.' };
    }
    const idleSec = powerMonitor.getSystemIdleTime();
    let screenChange: number | null = null;
    if (autonomy.watchScreen && permissions.screen) {
      try {
        const [source] = await desktopCapturer.getSources({
          types: ['screen'],
          thumbnailSize: { width: WIDTH, height: HEIGHT },
        });
        if (source && !source.thumbnail.isEmpty()) {
          const now = new Uint8Array(source.thumbnail.toBitmap());
          screenChange = this.last ? changedShare(this.last, now) : 0;
          this.last = now;
        }
      } catch {
        /* no screen access: the other senses still work */
      }
    } else this.last = null;
    return { ok: true, value: { screenChange, idleSec } };
  }
}
