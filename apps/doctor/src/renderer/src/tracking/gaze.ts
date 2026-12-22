import type { GazeMode } from '../eye/animator';

export interface GazeFace {
  x: number;
  y: number;
  size: number;
}

export interface GazeInput {
  /** True while the camera is on and face detection is running. */
  trackingActive: boolean;
  /** The latest fresh face, or null when no face is visible. */
  face: GazeFace | null;
  /** Pointer position relative to the eye, -1..1, or null if unknown. */
  pointer: { x: number; y: number } | null;
}

export interface GazeOutput {
  x: number;
  y: number;
  mode: GazeMode;
  faceSize: number | null;
  /** True once when a face returns after being lost: blink and lock back on. */
  blink: boolean;
}

export const SEARCH_DELAY_MS = 2000;
/** With a still pointer for this long, the eye stops staring at it and scans the room. */
export const IDLE_SCAN_MS = 4500;
const RETURN_BLINK_AFTER_MS = 600;

/**
 * Decides where the eye looks: at the face, at the pointer when the camera is
 * off, or slowly around the room when the face has been gone for ~2 s or the
 * pointer has not moved for a while (it keeps watching, never freezes).
 */
export class GazeController {
  private lastFace: GazeFace | null = null;
  private lostSince: number | null = null;
  private searchTarget = { x: 0, y: 0 };
  private nextSearchAt = 0;
  private lastPointer: { x: number; y: number } | null = null;
  private pointerMovedAt = 0;

  constructor(private readonly random: () => number = Math.random) {}

  update(nowMs: number, input: GazeInput): GazeOutput {
    if (!input.trackingActive) {
      this.lostSince = null;
      this.lastFace = null;
      if (input.pointer) {
        const p = input.pointer;
        const moved =
          !this.lastPointer ||
          Math.abs(p.x - this.lastPointer.x) > 0.004 ||
          Math.abs(p.y - this.lastPointer.y) > 0.004;
        if (moved) {
          this.lastPointer = { x: p.x, y: p.y };
          this.pointerMovedAt = nowMs;
        } else if (nowMs - this.pointerMovedAt > IDLE_SCAN_MS) {
          return { ...this.scan(nowMs, p), mode: 'search', faceSize: null, blink: false };
        }
        return {
          x: input.pointer.x,
          y: input.pointer.y,
          mode: 'mouse',
          faceSize: null,
          blink: false,
        };
      }
      return { x: 0, y: 0, mode: 'center', faceSize: null, blink: false };
    }

    if (input.face) {
      const returning = this.lostSince !== null && nowMs - this.lostSince >= RETURN_BLINK_AFTER_MS;
      this.lostSince = null;
      this.lastFace = input.face;
      return {
        x: input.face.x,
        y: input.face.y,
        mode: 'face',
        faceSize: input.face.size,
        blink: returning,
      };
    }

    if (this.lostSince === null) this.lostSince = nowMs;
    const lostFor = nowMs - this.lostSince;
    if (lostFor < SEARCH_DELAY_MS) {
      const hold = this.lastFace ?? { x: 0, y: 0, size: 0 };
      return { x: hold.x, y: hold.y, mode: 'face', faceSize: null, blink: false };
    }

    return { ...this.scan(nowMs), mode: 'search', faceSize: null, blink: false };
  }

  /** Slow look-around; with an anchor (the idle pointer) it keeps returning near it. */
  private scan(nowMs: number, anchor?: { x: number; y: number }): { x: number; y: number } {
    if (nowMs >= this.nextSearchAt) {
      const rx = (this.random() * 2 - 1) * 0.75;
      const ry = (this.random() * 2 - 1) * 0.4;
      this.searchTarget = anchor
        ? { x: anchor.x * 0.4 + rx * 0.7, y: anchor.y * 0.4 + ry * 0.7 }
        : { x: rx, y: ry };
      this.nextSearchAt = nowMs + 1400 + this.random() * 1200;
    }
    return this.searchTarget;
  }
}
