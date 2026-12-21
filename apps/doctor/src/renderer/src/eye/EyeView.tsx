import { useEffect, useRef } from 'react';
import { EyeAnimator, type EyeInputs } from './animator';
import { createEyeSurface, type EyeSurface } from './renderers';

export interface EyeViewProps {
  /** Called once per frame; must be cheap and must not trigger React renders. */
  getInputs: (size: { width: number; height: number }) => EyeInputs;
  transparent?: boolean;
  /** Frame cap, e.g. 30 for the widget. Defaults to the display refresh rate. */
  maxFps?: number;
  maxDpr?: number;
  className?: string;
}

/**
 * Hosts the eye canvas and its animation loop. The canvas is created
 * imperatively so a WebGL failure can fall back to a fresh 2D canvas.
 * The loop stops while the document is hidden, and everything (rAF, observers,
 * listeners, GL context) is released on unmount.
 */
export function EyeView({
  getInputs,
  transparent = false,
  maxFps,
  maxDpr = 1.5,
  className,
}: EyeViewProps): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null);
  const inputsRef = useRef(getInputs);

  useEffect(() => {
    inputsRef.current = getInputs;
  }, [getInputs]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let surface: EyeSurface;
    let canvas: HTMLCanvasElement;
    try {
      ({ surface, canvas } = createEyeSurface(host, transparent));
    } catch (error) {
      console.error('[doctor] no eye renderer available', error);
      return undefined;
    }

    const animator = new EyeAnimator();
    let size = { width: host.clientWidth, height: host.clientHeight };
    const dpr = (): number => Math.min(window.devicePixelRatio || 1, maxDpr);
    surface.resize(size.width, size.height, dpr());

    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      size = { width: rect.width, height: rect.height };
      surface.resize(size.width, size.height, dpr());
    });
    observer.observe(host);

    let raf = 0;
    let last = performance.now();
    let lastDraw = 0;
    const minInterval = maxFps ? 1000 / maxFps : 0;

    const tick = (now: number): void => {
      raf = requestAnimationFrame(tick);
      if (minInterval && now - lastDraw < minInterval - 1) return;
      lastDraw = now;
      const dt = (now - last) / 1000;
      last = now;
      try {
        const frame = animator.update(dt, inputsRef.current(size));
        surface.draw(frame);
      } catch (error) {
        console.error('[doctor] eye frame failed', error);
      }
    };

    const start = (): void => {
      if (raf) return;
      last = performance.now();
      raf = requestAnimationFrame(tick);
    };
    const stop = (): void => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };
    const onVisibility = (): void => (document.hidden ? stop() : start());

    document.addEventListener('visibilitychange', onVisibility);
    if (!document.hidden) start();

    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
      observer.disconnect();
      surface.dispose();
      canvas.remove();
    };
  }, [transparent, maxFps, maxDpr]);

  return <div ref={hostRef} className={className ?? 'eye-host'} aria-hidden="true" />;
}
