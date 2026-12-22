import { useEffect, useRef } from 'react';
import { ASSISTANT_STATES, EMOTIONS } from '@shared/types';
import { EYE_POSE_NAMES } from '../eye/expression';
import { useController } from '../lib/ControllerContext';
import { useApp, type DevOverrides } from '../state/store';
import { CloseIcon } from './Icons';

const setDev = (patch: Partial<DevOverrides>): void =>
  useApp.setState((s) => ({ dev: { ...s.dev, ...patch } }));

function Slider(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
}): React.JSX.Element {
  return (
    <label className="dev-slider">
      <span className="mono">
        {props.label} <b>{props.value.toFixed(2)}</b>
      </span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step ?? 0.01}
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
    </label>
  );
}

/** Live camera view with the detected face box and the gaze target point. */
function FaceDebug(): React.JSX.Element {
  const stream = useApp((s) => s.cameraStream);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    if (stream) {
      video.srcObject = stream;
      void video.play().catch(() => undefined);
    }
    let raf = 0;
    const draw = (): void => {
      raf = requestAnimationFrame(draw);
      const { width: W, height: H } = canvas;
      ctx.fillStyle = '#05060f';
      ctx.fillRect(0, 0, W, H);
      // Mirrored, like the preview: what you see matches how you move.
      ctx.save();
      ctx.translate(W, 0);
      ctx.scale(-1, 1);
      if (stream && video.readyState >= 2) ctx.drawImage(video, 0, 0, W, H);
      const face = useApp.getState().face;
      if (face?.present && face.box) {
        ctx.strokeStyle = '#c9cde0';
        ctx.lineWidth = 1;
        ctx.strokeRect(face.box.x * W, face.box.y * H, face.box.w * W, face.box.h * H);
      }
      ctx.restore();
      if (face?.present) {
        // Gaze target in screen space (already mirrored).
        const tx = ((face.x + 1) / 2) * W;
        const ty = ((face.y + 1) / 2) * H;
        ctx.strokeStyle = '#8a93b8';
        ctx.beginPath();
        ctx.arc(tx, ty, 4, 0, Math.PI * 2);
        ctx.moveTo(tx - 8, ty);
        ctx.lineTo(tx + 8, ty);
        ctx.moveTo(tx, ty - 8);
        ctx.lineTo(tx, ty + 8);
        ctx.stroke();
      }
      ctx.fillStyle = '#8a93b8';
      ctx.font = '10px "JetBrains Mono", monospace';
      const s = useApp.getState();
      const label = !stream
        ? 'camera off'
        : !s.faceTrackingActive
          ? 'detection off'
          : face?.present
            ? `faces ${face.count} · x ${face.x.toFixed(2)} y ${face.y.toFixed(2)} size ${face.size.toFixed(2)}`
            : 'no face';
      ctx.fillText(label, 6, H - 6);
    };
    draw();
    return () => {
      cancelAnimationFrame(raf);
      video.pause();
      video.srcObject = null;
    };
  }, [stream]);

  return <canvas ref={canvasRef} width={256} height={192} className="face-debug" />;
}

export function DevMenu(): React.JSX.Element | null {
  const controller = useController();
  const open = useApp((s) => s.devOpen);
  const dev = useApp((s) => s.dev);
  const status = useApp((s) => s.machine.status);
  if (!open) return null;

  return (
    <section className="dev-menu" aria-label="Developer menu">
      <header className="dev-head">
        <span className="mono">dev · machine: {status}</span>
        <button
          type="button"
          className="icon-button"
          onClick={() => useApp.setState({ devOpen: false })}
          aria-label="Close developer menu"
        >
          <CloseIcon size={13} />
        </button>
      </header>
      <label className="dev-check mono">
        <input
          type="checkbox"
          checked={dev.enabled}
          onChange={(e) => setDev({ enabled: e.target.checked })}
        />
        override the eye
      </label>
      <fieldset disabled={!dev.enabled} className="dev-fields">
        <div className="dev-chips">
          <button
            type="button"
            className={`chip mono${dev.state === null ? ' is-active' : ''}`}
            onClick={() => setDev({ state: null })}
          >
            live
          </button>
          {ASSISTANT_STATES.map((st) => (
            <button
              key={st}
              type="button"
              className={`chip mono${dev.state === st ? ' is-active' : ''}`}
              onClick={() => setDev({ state: st })}
            >
              {st}
            </button>
          ))}
        </div>
        <div className="mono dev-sub">eye pose</div>
        <div className="dev-chips">
          <button
            type="button"
            className={`chip mono${dev.pose === null ? ' is-active' : ''}`}
            onClick={() => setDev({ pose: null })}
          >
            auto
          </button>
          {EYE_POSE_NAMES.map((pose) => (
            <button
              key={pose}
              type="button"
              className={`chip mono${dev.pose === pose ? ' is-active' : ''}`}
              onClick={() => setDev({ pose, open: null })}
            >
              {pose}
            </button>
          ))}
        </div>
        <div className="mono dev-sub">emotion (shown while speaking)</div>
        <div className="dev-chips">
          {EMOTIONS.map((em) => (
            <button
              key={em}
              type="button"
              className={`chip mono${dev.emotion === em ? ' is-active' : ''}`}
              onClick={() =>
                // An emotion only shows while speaking, so picking one makes the eye speak.
                setDev({
                  emotion: em,
                  pose: null,
                  state: dev.state === null || dev.state === 'idle' ? 'speaking' : dev.state,
                })
              }
            >
              {em}
            </button>
          ))}
        </div>
        <Slider
          label="intensity"
          value={dev.intensity}
          min={0}
          max={1}
          onChange={(v) => setDev({ intensity: v })}
        />
        <Slider
          label="lid openness"
          value={dev.open ?? 1}
          min={0}
          max={1.3}
          onChange={(v) => setDev({ open: v })}
        />
        <Slider
          label="pupil"
          value={dev.pupil ?? 1}
          min={0.5}
          max={1.6}
          onChange={(v) => setDev({ pupil: v })}
        />
        <Slider
          label="gaze x"
          value={dev.gaze?.x ?? 0}
          min={-1}
          max={1}
          onChange={(v) => setDev({ gaze: { x: v, y: dev.gaze?.y ?? 0 } })}
        />
        <Slider
          label="gaze y"
          value={dev.gaze?.y ?? 0}
          min={-1}
          max={1}
          onChange={(v) => setDev({ gaze: { x: dev.gaze?.x ?? 0, y: v } })}
        />
        <button
          type="button"
          className="text-button"
          onClick={() => setDev({ open: null, pupil: null, gaze: null, pose: null })}
        >
          reset pose, lids, pupil, gaze
        </button>
      </fieldset>
      <div className="dev-actions">
        <button
          type="button"
          className="text-button"
          onClick={() => useApp.setState((s) => ({ blinkToken: s.blinkToken + 1 }))}
        >
          blink
        </button>
        <button
          type="button"
          className="text-button"
          onClick={() =>
            useApp.setState((s) => ({ wordToken: s.wordToken + 1, stressToken: s.stressToken + 1 }))
          }
        >
          word twitch
        </button>
        <button
          type="button"
          className="text-button"
          onClick={() => useApp.setState((s) => ({ alertToken: s.alertToken + 1 }))}
        >
          wake word alert
        </button>
        <button type="button" className="text-button" onClick={() => controller.simulatePush()}>
          incoming message
        </button>
        <button
          type="button"
          className="text-button"
          onClick={() => controller.fail('error', 'Simulated error from the dev menu.', 'ai')}
        >
          error
        </button>
        <button
          type="button"
          className="text-button"
          onClick={() => controller.fail('offline', 'Simulated offline state.', 'network')}
        >
          offline
        </button>
        <button type="button" className="text-button" onClick={() => controller.recover()}>
          recover
        </button>
        <button
          type="button"
          className="text-button"
          onClick={() => void controller.analyzeCameraFrame()}
        >
          analyze frame
        </button>
      </div>
      <div className="mono dev-sub">face tracking debug</div>
      <FaceDebug />
    </section>
  );
}
