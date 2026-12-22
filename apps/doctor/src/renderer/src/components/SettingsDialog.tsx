import { useCallback, useEffect, useState } from 'react';
import type { KeyStatus, PermissionKey, ReducedMotionSetting } from '@shared/types';
import { PROVIDERS, findProvider } from '../ai/registry';
import type { Voice } from '../ai/types';
import { bridge, isElectron } from '../lib/bridge';
import { useController } from '../lib/ControllerContext';
import { useApp } from '../state/store';
import { PERMISSION_LABEL } from '../tools/ToolRunner';
import { CloseIcon } from './Icons';

function Toggle(props: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}): React.JSX.Element {
  return (
    <label className="setting-row toggle">
      <span>
        <span className="setting-label">{props.label}</span>
        {props.hint && <span className="setting-hint mono">{props.hint}</span>}
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={props.checked}
        onChange={(e) => props.onChange(e.target.checked)}
      />
    </label>
  );
}

function ApiKeySection(props: {
  providerId: string;
  providerName: string;
  onChanged: () => void;
}): React.JSX.Element {
  const { providerId, providerName, onChanged } = props;
  const [status, setStatus] = useState<KeyStatus | null>(null);
  const [key, setKey] = useState('');
  const [message, setMessage] = useState('');

  const refresh = useCallback((): void => {
    bridge.invoke('secrets:status', providerId).then(setStatus, () => setStatus(null));
  }, [providerId]);
  useEffect(() => {
    setMessage('');
    refresh();
  }, [refresh]);

  const save = async (): Promise<void> => {
    const r = await bridge.invoke('secrets:setKey', providerId, key);
    setKey('');
    setMessage(r.ok ? 'Key saved, encrypted with the system keychain.' : r.error);
    refresh();
    onChanged();
  };
  const clear = async (): Promise<void> => {
    const r = await bridge.invoke('secrets:clearKey', providerId);
    setMessage(r.ok ? 'Stored key removed.' : r.error);
    refresh();
    onChanged();
  };

  return (
    <div className="setting-block">
      <span className="setting-label">{providerName} API key</span>
      <span className="setting-hint mono">
        {!isElectron
          ? 'Available in the desktop app.'
          : !status
            ? '…'
            : status.hasKey
              ? status.fromEnv
                ? `Using ${status.envVar} from the environment (.env).`
                : 'A key is stored (encrypted).'
              : `No key. Put ${status.envVar} in .env, or paste it here.`}
        {status &&
          !status.encryptionAvailable &&
          ' Secure storage is unavailable; keys cannot be saved.'}
      </span>
      <div className="setting-inline">
        <input
          type="password"
          className="field"
          value={key}
          autoComplete="off"
          placeholder="Paste a key"
          onChange={(e) => setKey(e.target.value)}
          disabled={!isElectron || status?.encryptionAvailable === false}
          aria-label="API key"
        />
        <button
          type="button"
          className="text-button"
          onClick={() => void save()}
          disabled={!key.trim()}
        >
          Save
        </button>
        <button
          type="button"
          className="text-button"
          onClick={() => void clear()}
          disabled={!status?.hasKey || status.fromEnv}
        >
          Clear
        </button>
      </div>
      {message && <span className="setting-hint mono">{message}</span>}
    </div>
  );
}

export function SettingsDialog(): React.JSX.Element | null {
  const controller = useController();
  const open = useApp((s) => s.settingsOpen);
  const settings = useApp((s) => s.settings);
  const devices = useApp((s) => s.devices);
  const [voices, setVoices] = useState<Voice[]>([]);
  const [baseUrl, setBaseUrl] = useState(settings.provider.baseUrl);
  const [model, setModel] = useState(settings.provider.model);
  const descriptor = findProvider(settings.provider.id);

  useEffect(() => {
    setBaseUrl(settings.provider.baseUrl);
    setModel(settings.provider.model);
  }, [settings.provider.baseUrl, settings.provider.model]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    const p = controller.providerInstance;
    (p.listVoices?.() ?? Promise.resolve([]))
      .then((v) => alive && setVoices(v))
      .catch(() => alive && setVoices([]));
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && useApp.getState().confirms.length === 0)
        useApp.setState({ settingsOpen: false });
    };
    window.addEventListener('keydown', onKey);
    return () => {
      alive = false;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, controller, settings.provider.id]);

  if (!open) return null;
  const update = (patch: Parameters<typeof controller.updateSettings>[0]): void =>
    void controller.updateSettings(patch);
  const close = (): void => useApp.setState({ settingsOpen: false });

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <section
        className="modal settings"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
      >
        <header className="modal-head">
          <h2 id="settings-title">Settings</h2>
          <button type="button" className="icon-button" onClick={close} aria-label="Close settings">
            <CloseIcon size={14} />
          </button>
        </header>
        <div className="modal-scroll">
          <h3 className="mono">AI provider</h3>
          <label className="setting-row">
            <span className="setting-label">Provider</span>
            <select
              className="field"
              value={descriptor.id}
              onChange={(e) => {
                const next = findProvider(e.target.value);
                update({
                  providerChosen: true,
                  provider: {
                    id: next.id,
                    baseUrl: next.defaultBaseUrl ?? settings.provider.baseUrl,
                    model: next.defaultModel ?? settings.provider.model,
                  },
                });
              }}
            >
              {PROVIDERS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <p className="setting-hint mono">
            {descriptor.description}
            {!settings.providerChosen &&
              ' Chosen automatically: DeepSeek when its key is available, otherwise the mock.'}
          </p>
          {descriptor.needsBaseUrl && (
            <>
              <label className="setting-row">
                <span className="setting-label">Base URL</span>
                <input
                  className="field"
                  value={baseUrl}
                  placeholder="https://api.example.com"
                  onChange={(e) => setBaseUrl(e.target.value)}
                  onBlur={() =>
                    baseUrl !== settings.provider.baseUrl &&
                    update({
                      providerChosen: true,
                      provider: { ...settings.provider, baseUrl: baseUrl.trim() },
                    })
                  }
                />
              </label>
              <label className="setting-row">
                <span className="setting-label">Model</span>
                <input
                  className="field"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  onBlur={() =>
                    model !== settings.provider.model &&
                    update({
                      providerChosen: true,
                      provider: { ...settings.provider, model: model.trim() },
                    })
                  }
                />
              </label>
            </>
          )}
          {descriptor.needsApiKey ? (
            <ApiKeySection
              providerId={descriptor.id}
              providerName={descriptor.name}
              onChanged={() => void controller.checkApiKey(descriptor.id, descriptor.name)}
            />
          ) : (
            <p className="setting-hint mono">This provider needs no API key.</p>
          )}

          <h3 className="mono">Voice</h3>
          <label className="setting-row">
            <span className="setting-label">Voice</span>
            <select
              className="field"
              value={settings.voice}
              onChange={(e) => update({ voice: e.target.value })}
            >
              {!voices.some((v) => v.id === settings.voice) && (
                <option value={settings.voice}>{settings.voice}</option>
              )}
              {voices.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </label>

          <h3 className="mono">Look &amp; motion</h3>
          <label className="setting-row">
            <span className="setting-label">VHS intensity</span>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(settings.vhsIntensity * 100)}
              onChange={(e) => update({ vhsIntensity: Number(e.target.value) / 100 })}
              aria-valuetext={`${Math.round(settings.vhsIntensity * 100)}%`}
            />
          </label>
          <label className="setting-row">
            <span className="setting-label">Reduced motion</span>
            <select
              className="field"
              value={settings.reducedMotion}
              onChange={(e) => update({ reducedMotion: e.target.value as ReducedMotionSetting })}
            >
              <option value="system">Follow system</option>
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
          </label>

          <h3 className="mono">Camera</h3>
          <Toggle
            label="Face tracking"
            hint="Runs locally with MediaPipe. No frames leave this computer."
            checked={settings.faceTracking}
            onChange={(v) => update({ faceTracking: v })}
          />
          <Toggle
            label="Webcam preview"
            checked={settings.showWebcamPreview}
            onChange={(v) => update({ showWebcamPreview: v })}
          />

          <h3 className="mono">Desktop widget</h3>
          <Toggle
            label="Watch from the corner"
            hint="The widget eye appears whenever this window is minimized or closed."
            checked={settings.widgetEnabled}
            onChange={(v) => update({ widgetEnabled: v })}
          />
          <Toggle
            label="Launch on startup"
            hint={isElectron ? 'Applies to the installed app.' : 'Desktop app only.'}
            checked={settings.launchOnStartup}
            onChange={(v) => update({ launchOnStartup: v })}
          />

          <h3 className="mono">Permissions</h3>
          {(
            [
              'camera',
              'microphone',
              'screen',
              'filesystem',
              'network',
              'system',
              'ai',
            ] as PermissionKey[]
          ).map((key) => (
            <Toggle
              key={key}
              label={PERMISSION_LABEL[key].replace(/^./, (c) => c.toUpperCase())}
              hint={devices[key].detail}
              checked={devices[key].status === 'on'}
              onChange={(v) => void controller.setPermission(key, v)}
            />
          ))}
        </div>
      </section>
    </div>
  );
}
