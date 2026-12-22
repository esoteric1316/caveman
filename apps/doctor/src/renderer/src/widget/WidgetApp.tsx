import { useCallback, useEffect, useRef } from 'react';
import type { SharedEyeState } from '@shared/types';
import type { EyeInputs } from '../eye/animator';
import { EyeView } from '../eye/EyeView';
import { widgetLayout } from '../eye/layout';
import { bridge } from '../lib/bridge';
import { GazeController } from '../tracking/gaze';

const FACE_FRESH_MS = 800;
const DRAG_THRESHOLD = 3;

/**
 * The desktop widget: only the eye. Face samples and eye state come from the
 * main window over IPC (one camera stream for both); without a face the eye
 * follows the global cursor that the main process polls.
 */
export function WidgetApp(): React.JSX.Element {
  const shared = useRef<SharedEyeState>({
    state: 'idle',
    emotion: 'neutral',
    intensity: 0,
    stressToken: 0,
    wordToken: 0,
    blinkToken: 0,
    alertToken: 0,
    attending: false,
    vhsIntensity: 0.6,
    reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    faceTracking: false,
  });
  const face = useRef<{ x: number; y: number; size: number; at: number } | null>(null);
  const cursor = useRef<{ x: number; y: number } | null>(null);
  const gaze = useRef(new GazeController());
  const localBlinks = useRef(0);

  useEffect(() => {
    const offs = [
      bridge.on('eye:state', (s) => {
        shared.current = s;
      }),
      bridge.on('face:sample', (f) => {
        face.current = f.present ? { x: f.x, y: f.y, size: f.size, at: performance.now() } : null;
      }),
      bridge.on('cursor:sample', (c) => {
        // Screen pixels from the widget center to a gaze target.
        cursor.current = {
          x: Math.max(-1, Math.min(1, c.dx / 520)),
          y: Math.max(-1, Math.min(1, c.dy / 360)),
        };
      }),
    ];
    return () => offs.forEach((off) => off());
  }, []);

  // Drag to move, click to open the main window, right click for the menu.
  useEffect(() => {
    let start: { x: number; y: number; id: number } | null = null;
    let last = { x: 0, y: 0 };
    let dragging = false;
    const onDown = (e: PointerEvent): void => {
      if (e.button !== 0) return;
      start = { x: e.screenX, y: e.screenY, id: e.pointerId };
      last = { x: e.screenX, y: e.screenY };
      dragging = false;
      document.body.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent): void => {
      if (!start || e.pointerId !== start.id) return;
      if (!dragging && Math.hypot(e.screenX - start.x, e.screenY - start.y) > DRAG_THRESHOLD)
        dragging = true;
      if (dragging) {
        bridge.send('widget:dragBy', { dx: e.screenX - last.x, dy: e.screenY - last.y });
        last = { x: e.screenX, y: e.screenY };
      }
    };
    const onUp = (e: PointerEvent): void => {
      if (!start || e.pointerId !== start.id) return;
      start = null;
      if (dragging) bridge.send('widget:dragEnd', null);
      else bridge.send('widget:click', null);
      dragging = false;
    };
    const onContext = (e: MouseEvent): void => {
      e.preventDefault();
      bridge.send('widget:contextMenu', null);
    };
    document.body.addEventListener('pointerdown', onDown);
    document.body.addEventListener('pointermove', onMove);
    document.body.addEventListener('pointerup', onUp);
    document.body.addEventListener('pointercancel', onUp);
    window.addEventListener('contextmenu', onContext);
    return () => {
      document.body.removeEventListener('pointerdown', onDown);
      document.body.removeEventListener('pointermove', onMove);
      document.body.removeEventListener('pointerup', onUp);
      document.body.removeEventListener('pointercancel', onUp);
      window.removeEventListener('contextmenu', onContext);
    };
  }, []);

  const getInputs = useCallback((size: { width: number; height: number }): EyeInputs => {
    const s = shared.current;
    const now = performance.now();
    const f = face.current && now - face.current.at < FACE_FRESH_MS ? face.current : null;
    const out = gaze.current.update(now, {
      trackingActive: s.faceTracking,
      face: f,
      pointer: cursor.current,
    });
    if (out.blink) localBlinks.current++;
    return {
      state: s.state,
      emotion: s.emotion,
      intensity: s.intensity,
      gaze: s.attending && out.mode !== 'face' ? { x: 0, y: 0 } : { x: out.x, y: out.y },
      gazeMode: out.mode,
      faceSize: out.faceSize,
      reducedMotion: s.reducedMotion,
      vhs: s.vhsIntensity,
      stressToken: s.stressToken,
      wordToken: s.wordToken,
      blinkToken: s.blinkToken + localBlinks.current,
      alertToken: s.alertToken,
      overrides: null,
      layout: widgetLayout(size.width, size.height),
    };
  }, []);

  return (
    <EyeView getInputs={getInputs} transparent maxFps={30} maxDpr={2} className="widget-eye" />
  );
}
