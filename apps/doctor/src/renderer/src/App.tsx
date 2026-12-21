import { useCallback, useEffect, useRef } from 'react';
import { ChatPanel } from './components/ChatPanel';
import { ConfirmDialog } from './components/ConfirmDialog';
import { DevMenu } from './components/DevMenu';
import { ErrorBoundary } from './components/ErrorBoundary';
import { InputBar } from './components/InputBar';
import { SettingsDialog } from './components/SettingsDialog';
import { StatusBar } from './components/StatusBar';
import { Subtitles } from './components/Subtitles';
import { WebcamPreview } from './components/WebcamPreview';
import type { EyeInputs } from './eye/animator';
import { EyeView } from './eye/EyeView';
import { pointerToGaze, stageLayout } from './eye/layout';
import { useController } from './lib/ControllerContext';
import { hasMod, isTypingTarget } from './lib/keys';
import { eyeExpression, reducedMotion, useApp } from './state/store';
import { GazeController } from './tracking/gaze';

const FACE_FRESH_MS = 600;

export function App(): React.JSX.Element {
  const controller = useController();
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const gaze = useRef(new GazeController());
  const localBlinks = useRef(0);
  const reduced = useApp(reducedMotion);

  useEffect(() => {
    const onMove = (e: PointerEvent): void => {
      pointer.current = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, []);

  // Global shortcuts.
  useEffect(() => {
    let pttDown = false;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (hasMod(e) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        useApp.setState((s) => ({ chatOpen: !s.chatOpen }));
      } else if (hasMod(e) && e.key === ',') {
        e.preventDefault();
        useApp.setState({ settingsOpen: true });
      } else if (hasMod(e) && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        useApp.setState((s) => ({ devOpen: !s.devOpen }));
      } else if (e.key === 'Escape') {
        const s = useApp.getState();
        if (s.confirms.length || s.settingsOpen) return;
        if (s.devOpen) useApp.setState({ devOpen: false });
        else if (s.machine.status === 'thinking' || s.machine.status === 'speaking' || s.recording)
          controller.cancel();
      } else if (e.key === '`' && !e.repeat && !isTypingTarget(e.target) && !pttDown) {
        e.preventDefault();
        pttDown = true;
        void controller.startRecording('ptt');
      }
    };
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.key === '`' && pttDown) {
        pttDown = false;
        void controller.stopRecording(true);
      }
    };
    const onBlur = (): void => {
      if (pttDown) {
        pttDown = false;
        void controller.stopRecording(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [controller]);

  const getInputs = useCallback((size: { width: number; height: number }): EyeInputs => {
    const s = useApp.getState();
    const layout = stageLayout(size.width, size.height, s.chatOpen, s.devOpen);
    const now = performance.now();
    const face = s.face && s.face.present && now - s.face.t < FACE_FRESH_MS ? s.face : null;
    const out = gaze.current.update(now, {
      trackingActive: s.faceTrackingActive && s.settings.faceTracking,
      face,
      pointer: pointer.current ? pointerToGaze(pointer.current.x, pointer.current.y, layout) : null,
    });
    if (out.blink) localBlinks.current++;
    const lookAtUser = s.attending && out.mode !== 'face';
    const e = eyeExpression(s);
    return {
      state: e.state,
      emotion: e.emotion,
      intensity: e.intensity,
      gaze: lookAtUser ? { x: 0, y: 0 } : { x: out.x, y: out.y },
      gazeMode: out.mode,
      faceSize: out.faceSize,
      reducedMotion: reducedMotion(s),
      vhs: s.settings.vhsIntensity,
      stressToken: s.stressToken,
      blinkToken: s.blinkToken + localBlinks.current,
      overrides: s.dev.enabled
        ? {
            open: s.dev.open ?? undefined,
            pupil: s.dev.pupil ?? undefined,
            gaze: s.dev.gaze ?? undefined,
          }
        : null,
      layout,
    };
  }, []);

  return (
    <div className={`app${reduced ? ' reduced-motion' : ''}`}>
      <ErrorBoundary name="The eye" fallback={<div className="eye-host" />}>
        <EyeView getInputs={getInputs} className="eye-host" />
      </ErrorBoundary>
      <ErrorBoundary name="Status bar">
        <StatusBar />
      </ErrorBoundary>
      <ErrorBoundary name="Subtitles" fallback={null}>
        <Subtitles />
      </ErrorBoundary>
      <ErrorBoundary name="Webcam preview" fallback={null}>
        <WebcamPreview />
      </ErrorBoundary>
      <ErrorBoundary name="Conversation">
        <ChatPanel />
      </ErrorBoundary>
      <ErrorBoundary name="Input">
        <InputBar />
      </ErrorBoundary>
      <ErrorBoundary name="Developer menu">
        <DevMenu />
      </ErrorBoundary>
      <ErrorBoundary name="Settings">
        <SettingsDialog />
      </ErrorBoundary>
      <ConfirmDialog />
    </div>
  );
}
