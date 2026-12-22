import { useEffect, useState } from 'react';
import type { PermissionKey } from '@shared/types';
import { useController } from '../lib/ControllerContext';
import { useApp } from '../state/store';
import {
  AiIcon,
  CameraIcon,
  FolderIcon,
  MicIcon,
  NetworkIcon,
  ScreenIcon,
  SystemIcon,
} from './Icons';

const ITEMS: {
  key: PermissionKey;
  label: string;
  Icon: (p: { size?: number }) => React.JSX.Element;
}[] = [
  { key: 'camera', label: 'Camera', Icon: CameraIcon },
  { key: 'microphone', label: 'Microphone', Icon: MicIcon },
  { key: 'screen', label: 'Screen', Icon: ScreenIcon },
  { key: 'filesystem', label: 'File system', Icon: FolderIcon },
  { key: 'network', label: 'Network', Icon: NetworkIcon },
  { key: 'system', label: 'System', Icon: SystemIcon },
  { key: 'ai', label: 'AI API', Icon: AiIcon },
];

function Clock(): React.JSX.Element {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer = 0;
    const schedule = (): void => {
      // Tick on the minute boundary.
      timer = window.setTimeout(
        () => {
          setNow(new Date());
          schedule();
        },
        60_000 - (Date.now() % 60_000) + 20,
      );
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <time className="clock" dateTime={now.toISOString()}>
      {now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
    </time>
  );
}

export function StatusBar(): React.JSX.Element {
  const controller = useController();
  const devices = useApp((s) => s.devices);
  const status = useApp((s) => s.machine.status);
  const tracking = useApp((s) => s.faceTrackingActive);

  return (
    <header className="status-bar">
      <div className="brand">
        <span className="brand-name">DOCTOR</span>
        <span className="brand-state">{status}</span>
      </div>
      <nav className="status-items" aria-label="Devices and permissions">
        {ITEMS.map(({ key, label, Icon }) => {
          const d = devices[key];
          const isTracking = key === 'camera' && tracking && d.status === 'on';
          const tip = `${label}: ${isTracking ? 'TRACKING' : d.status.toUpperCase()} · ${d.detail}`;
          return (
            <button
              key={key}
              type="button"
              className={`status-item is-${d.status}${isTracking ? ' is-tracking' : ''}`}
              onClick={() => void controller.togglePermission(key)}
              aria-label={`${tip.replace(/\.$/, '')}. Click to ${d.status === 'on' ? 'turn off' : d.status === 'error' ? 'try again' : 'turn on'}.`}
              aria-pressed={d.status === 'on'}
              data-tip={tip}
            >
              <Icon size={15} />
              <span className="dot" />
              {isTracking && <span className="tracking-label">tracking</span>}
            </button>
          );
        })}
      </nav>
      <Clock />
    </header>
  );
}
