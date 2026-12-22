import { useCallback, useEffect, useRef, useState } from 'react';
import { useController } from '../lib/ControllerContext';
import { MOD_LABEL } from '../lib/keys';
import { useApp } from '../state/store';
import {
  CameraIcon,
  ChatIcon,
  ClipIcon,
  GearIcon,
  MicIcon,
  ScreenIcon,
  SendIcon,
  SlidersIcon,
  StopIcon,
} from './Icons';

const HOLD_MS = 280;

export function InputBar(): React.JSX.Element {
  const controller = useController();
  const [text, setText] = useState('');
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const status = useApp((s) => s.machine.status);
  const recording = useApp((s) => s.recording);
  const camera = useApp((s) => s.devices.camera.status);
  const tracking = useApp((s) => s.faceTrackingActive);
  const attachments = useApp((s) => s.attachments);
  const chatOpen = useApp((s) => s.chatOpen);
  const holdTimer = useRef<number | null>(null);
  const pttActive = useRef(false);

  const busy = status === 'thinking' || status === 'speaking';

  // Auto-size the textarea (1-5 lines).
  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
    el.style.overflowY = el.scrollHeight > 120 ? 'auto' : 'hidden';
  }, [text]);

  useEffect(
    () => () => {
      if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
    },
    [],
  );

  const submit = useCallback(() => {
    if (!text.trim() && useApp.getState().attachments.length === 0) return;
    const value = text;
    setText('');
    void controller.sendText(value);
  }, [controller, text]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  // Mic: a click toggles listening; holding it is push-to-talk.
  const onMicDown = (e: React.PointerEvent): void => {
    if (e.button !== 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (useApp.getState().recording) return;
    holdTimer.current = window.setTimeout(() => {
      holdTimer.current = null;
      pttActive.current = true;
      void controller.startRecording('ptt');
    }, HOLD_MS);
  };
  const onMicUp = (): void => {
    if (holdTimer.current !== null) {
      window.clearTimeout(holdTimer.current);
      holdTimer.current = null;
      void controller.toggleMic();
      return;
    }
    if (pttActive.current) {
      pttActive.current = false;
      void controller.stopRecording(true);
    } else if (useApp.getState().recording) {
      // Started by an earlier click or by the wake word.
      void controller.stopRecording(true);
    }
  };
  const onMicCancel = (): void => {
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
    holdTimer.current = null;
    if (pttActive.current) {
      pttActive.current = false;
      void controller.stopRecording(true);
    }
  };

  return (
    <footer className="input-bar">
      {attachments.length > 0 && (
        <ul className="attachments">
          {attachments.map((a) => (
            <li key={a.id} className="chip mono">
              <span>{a.name}</span>
              <button
                type="button"
                aria-label={`Remove ${a.name}`}
                onClick={() => controller.removeAttachment(a.id)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="input-row">
        <div className="tool-group">
          <button
            type="button"
            className={`icon-button mic${recording ? ' is-active' : ''}`}
            onPointerDown={onMicDown}
            onPointerUp={onMicUp}
            onPointerCancel={onMicCancel}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                void controller.toggleMic();
              }
            }}
            aria-pressed={recording !== null}
            aria-label={
              recording ? 'Stop listening and send' : 'Microphone: click to toggle, hold to talk'
            }
            data-tip={recording ? 'Stop & send' : 'Click: listen · Hold: push-to-talk · Hold ` key'}
          >
            <MicIcon />
          </button>
          <button
            type="button"
            className={`icon-button${camera === 'on' ? ' is-active' : ''}${camera === 'error' ? ' is-error' : ''}`}
            onClick={() => void controller.togglePermission('camera')}
            aria-pressed={camera === 'on'}
            aria-label={camera === 'on' ? 'Turn camera off' : 'Turn camera on'}
            data-tip={
              camera === 'on' ? (tracking ? 'Camera on · tracking' : 'Camera on') : 'Camera off'
            }
          >
            <CameraIcon />
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={() => void controller.attachFile()}
            aria-label="Attach a file"
            data-tip="Attach file"
          >
            <ClipIcon />
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={() => void controller.captureScreen()}
            aria-label="Share a screenshot"
            data-tip="Share screen (one capture)"
          >
            <ScreenIcon />
          </button>
        </div>
        <textarea
          ref={areaRef}
          className="text-input"
          rows={1}
          value={text}
          placeholder={recording ? 'Listening…' : 'Speak to DOCTOR…'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          aria-label="Message to DOCTOR"
          spellCheck={false}
        />
        {busy && !text.trim() ? (
          <button
            type="button"
            className="icon-button send"
            onClick={() => controller.cancel()}
            aria-label="Stop"
            data-tip="Stop (Esc)"
          >
            <StopIcon />
          </button>
        ) : (
          <button
            type="button"
            className="icon-button send"
            onClick={submit}
            disabled={!text.trim() && attachments.length === 0}
            aria-label="Send"
            data-tip="Send (Enter)"
          >
            <SendIcon />
          </button>
        )}
        <div className="tool-group">
          <button
            type="button"
            className={`icon-button${chatOpen ? ' is-active' : ''}`}
            onClick={() => useApp.setState((s) => ({ chatOpen: !s.chatOpen }))}
            aria-label={`Toggle conversation panel (${MOD_LABEL}+J)`}
            data-tip={`Conversation (${MOD_LABEL}+J)`}
          >
            <ChatIcon />
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={() => useApp.setState({ settingsOpen: true })}
            aria-label={`Settings (${MOD_LABEL}+,)`}
            data-tip={`Settings (${MOD_LABEL}+,)`}
          >
            <GearIcon />
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={() => useApp.setState((s) => ({ devOpen: !s.devOpen }))}
            aria-label={`Developer menu (${MOD_LABEL}+Shift+D)`}
            data-tip={`Dev menu (${MOD_LABEL}+Shift+D)`}
          >
            <SlidersIcon />
          </button>
        </div>
      </div>
    </footer>
  );
}
