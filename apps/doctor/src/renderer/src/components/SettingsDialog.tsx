import { useCallback, useEffect, useState } from 'react';
import type { KeyStatus, PermissionKey, ReducedMotionSetting } from '@shared/types';
import { PROVIDERS, findProvider } from '../ai/registry';
import type { Voice } from '../ai/types';
import { bridge, isElectron } from '../lib/bridge';
import { useController } from '../lib/ControllerContext';
import { ProactiveGate, talkativenessLabel } from '../state/proactive';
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
  const talk = settings.autonomy.talkativeness;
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
              ' Chosen automatically: Gemini, then DeepSeek, whichever has a key; without a key, the mock.'}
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

          <h3 className="mono">Computer control</h3>
          <Toggle
            label="Let DOCTOR use this computer"
            hint="Open apps and files, read folders and files, look at the screen, run commands. Anything that changes something asks you first. What it reads is sent to the AI provider. Every use is listed under Activity."
            checked={settings.computerControl}
            onChange={(v) => update({ computerControl: v })}
          />

          <h3 className="mono">Proactive mode</h3>
          <Toggle
            label="Let DOCTOR speak first"
            hint="Watching is free and happens on this computer. When something notable happens, the AI provider gets a short note, and one small picture if it can see, and may answer with a line."
            checked={settings.autonomy.enabled}
            onChange={(v) => update({ autonomy: { ...settings.autonomy, enabled: v } })}
          />
          <label className="setting-row">
            <span>
              <span className="setting-label">Talkativeness</span>
              <span className="setting-hint mono">
                {talk <= 0
                  ? 'Silent: never speaks first.'
                  : `${talkativenessLabel(talk)}: at most ${ProactiveGate.perHour(talk)} questions to the AI an hour, ${Math.round(ProactiveGate.gapMs(talk) / 6000) / 10} min apart.`}
              </span>
            </span>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={Math.round(talk * 100)}
              disabled={!settings.autonomy.enabled}
              onChange={(e) =>
                update({
                  autonomy: { ...settings.autonomy, talkativeness: Number(e.target.value) / 100 },
                })
              }
              aria-valuetext={talkativenessLabel(talk)}
            />
          </label>
          <Toggle
            label="Notice screen changes"
            hint={
              settings.permissions.screen
                ? 'Compares tiny thumbnails in memory.'
                : 'Needs Screen access (Permissions, below).'
            }
            checked={settings.autonomy.watchScreen}
            onChange={(v) => update({ autonomy: { ...settings.autonomy, watchScreen: v } })}
          />
          <Toggle
            label="Notice voices"
            hint="Keeps the microphone open while proactive mode is on. Only loudness is used."
            checked={settings.autonomy.watchSound}
            onChange={(v) => update({ autonomy: { ...settings.autonomy, watchSound: v } })}
          />

          <h3 className="mono">Wake word</h3>
          <Toggle
            label="Listen for “Doctor” or “Harley”"
            hint="Recognized on this computer; keeps the microphone open. What you say after it goes the same way as the mic button."
            checked={settings.wakeWord}
            onChange={(v) => update({ wakeWord: v })}
          />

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
            hint="Runs on this computer with MediaPipe. A single frame goes to the AI provider only in proactive mode."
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
