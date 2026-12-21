import type { EyeLayout } from './animator';

export const STATUS_BAR_H = 34;
export const INPUT_BAR_H = 76;
export const CHAT_W = 320;
export const CHAT_GAP = 16;
export const DEV_W = 282 + 24;

/** Eye placement in the main window: centered in the free area, never under a panel. */
export function stageLayout(
  width: number,
  height: number,
  chatOpen: boolean,
  devOpen = false,
): EyeLayout {
  const right = chatOpen ? CHAT_W + CHAT_GAP : 0;
  const left = devOpen ? DEV_W : 0;
  const availW = Math.max(1, width - right - left);
  const availH = Math.max(1, height - STATUS_BAR_H - INPUT_BAR_H);
  const halfWidth = Math.max(48, Math.min(availW * 0.27, availH * 0.6, 340));
  return { cx: left + availW / 2, cy: STATUS_BAR_H + availH * 0.47, halfWidth };
}

/** Eye placement in the small widget window. */
export function widgetLayout(width: number, height: number): EyeLayout {
  return { cx: width / 2, cy: height / 2 + 2, halfWidth: Math.min(width * 0.44, height * 0.8) };
}

const clamp1 = (v: number): number => Math.max(-1, Math.min(1, v));

/** Pointer position (CSS px) to a -1..1 gaze target relative to the eye. */
export function pointerToGaze(px: number, py: number, layout: EyeLayout): { x: number; y: number } {
  return {
    x: clamp1((px - layout.cx) / (layout.halfWidth * 2.4)),
    y: clamp1((py - layout.cy) / (layout.halfWidth * 1.6)),
  };
}
