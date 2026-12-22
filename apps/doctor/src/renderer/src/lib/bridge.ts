import { DEFAULT_SETTINGS, mergeSettings, sanitizeSettings } from '@shared/defaults';
import type {
  DoctorBridge,
  EventChannel,
  EventChannels,
  InvokeChannel,
  InvokeChannels,
} from '@shared/ipc';
import { apiKeyEnvVar } from '@shared/providers';
import type { Settings } from '@shared/types';

/**
 * Browser fallback so the renderer also runs in a plain browser (vite dev
 * server, screenshots, component work). Native features report themselves as
 * unavailable instead of throwing.
 */
function createBrowserBridge(): DoctorBridge {
  const KEY = 'doctor.settings';
  const listeners = new Map<string, Set<(p: unknown) => void>>();
  const load = (): Settings => {
    try {
      return sanitizeSettings(JSON.parse(localStorage.getItem(KEY) ?? 'null') ?? undefined);
    } catch {
      return DEFAULT_SETTINGS;
    }
  };
  const emit = <C extends EventChannel>(channel: C, payload: EventChannels[C]): void => {
    listeners.get(channel)?.forEach((l) => l(payload));
  };
  const unavailable = { ok: false as const, error: 'Not available in the browser preview.' };

  const handlers: {
    [C in InvokeChannel]: (...a: InvokeChannels[C]['args']) => InvokeChannels[C]['result'];
  } = {
    'settings:get': () => load(),
    'settings:update': (patch) => {
      const next = mergeSettings(load(), patch);
      localStorage.setItem(KEY, JSON.stringify(next));
      queueMicrotask(() => emit('settings:changed', next));
      return next;
    },
    'secrets:status': (providerId) => ({
      encryptionAvailable: false,
      hasKey: false,
      fromEnv: false,
      envVar: apiKeyEnvVar(providerId),
    }),
    'secrets:setKey': () => unavailable,
    'secrets:clearKey': () => unavailable,
    'fs:pickFile': () => unavailable,
    'screen:capture': () => unavailable,
    'system:info': () => ({
      ok: true,
      value: {
        platform: 'browser',
        arch: '',
        versions: {
          electron: '',
          chrome: navigator.userAgent.match(/Chrome\/([\d.]+)/)?.[1] ?? '',
          node: '',
        },
        appVersion: '0.0.0',
        cpus: navigator.hardwareConcurrency ?? 0,
        memoryGb: 0,
        uptimeMin: 0,
      },
    }),
    'tools:prepare': () => unavailable,
    'tools:execute': () => unavailable,
    'watch:sample': () => unavailable,
    'speech:start': () => unavailable,
    'speech:stop': () => undefined,
    'speech:transcribe': () => unavailable,
    'window:showMain': () => undefined,
    'widget:setVisible': () => undefined,
  };

  return {
    invoke: (async (channel: InvokeChannel, ...args: unknown[]) =>
      (handlers[channel] as (...a: unknown[]) => unknown)(...args)) as DoctorBridge['invoke'],
    send: () => undefined,
    on: ((channel: EventChannel, listener: (p: unknown) => void) => {
      const set = listeners.get(channel) ?? new Set();
      set.add(listener);
      listeners.set(channel, set);
      return () => set.delete(listener);
    }) as DoctorBridge['on'],
    platform: 'browser',
  };
}

export const isElectron = typeof window !== 'undefined' && Boolean(window.doctor);
export const bridge: DoctorBridge =
  (typeof window !== 'undefined' && window.doctor) || createBrowserBridge();
