import type { Settings } from './types';

export const DEFAULT_SETTINGS: Settings = {
  provider: { id: 'mock', baseUrl: '', model: '' },
  providerChosen: false,
  voice: 'default',
  vhsIntensity: 0.75,
  faceTracking: true,
  reducedMotion: 'system',
  showWebcamPreview: true,
  widgetEnabled: true,
  launchOnStartup: false,
  autonomy: { enabled: false, talkativeness: 0.4, watchScreen: true, watchSound: true },
  computerControl: false,
  wakeWord: false,
  permissions: { screen: false, filesystem: false, network: true, system: true, ai: true },
};

const clamp01 = (n: unknown, fallback: number): number =>
  typeof n === 'number' && Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;

const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);
const str = (v: unknown, fallback: string, max = 512): string =>
  typeof v === 'string' ? v.slice(0, max) : fallback;

/** Validates untrusted (file or IPC) input into a complete Settings object. */
export function sanitizeSettings(input: unknown, base: Settings = DEFAULT_SETTINGS): Settings {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const provider = (raw.provider && typeof raw.provider === 'object' ? raw.provider : {}) as Record<
    string,
    unknown
  >;
  const perms = (
    raw.permissions && typeof raw.permissions === 'object' ? raw.permissions : {}
  ) as Record<string, unknown>;
  const autonomy = (raw.autonomy && typeof raw.autonomy === 'object' ? raw.autonomy : {}) as Record<
    string,
    unknown
  >;
  const reduced = raw.reducedMotion;
  return {
    provider: {
      id: str(provider.id, base.provider.id, 64) || 'mock',
      baseUrl: str(provider.baseUrl, base.provider.baseUrl),
      model: str(provider.model, base.provider.model, 128),
    },
    providerChosen: bool(raw.providerChosen, base.providerChosen),
    voice: str(raw.voice, base.voice, 128),
    vhsIntensity: clamp01(raw.vhsIntensity, base.vhsIntensity),
    faceTracking: bool(raw.faceTracking, base.faceTracking),
    reducedMotion:
      reduced === 'system' || reduced === 'on' || reduced === 'off' ? reduced : base.reducedMotion,
    showWebcamPreview: bool(raw.showWebcamPreview, base.showWebcamPreview),
    widgetEnabled: bool(raw.widgetEnabled, base.widgetEnabled),
    launchOnStartup: bool(raw.launchOnStartup, base.launchOnStartup),
    autonomy: {
      enabled: bool(autonomy.enabled, base.autonomy.enabled),
      talkativeness: clamp01(autonomy.talkativeness, base.autonomy.talkativeness),
      watchScreen: bool(autonomy.watchScreen, base.autonomy.watchScreen),
      watchSound: bool(autonomy.watchSound, base.autonomy.watchSound),
    },
    computerControl: bool(raw.computerControl, base.computerControl),
    wakeWord: bool(raw.wakeWord, base.wakeWord),
    permissions: {
      screen: bool(perms.screen, base.permissions.screen),
      filesystem: bool(perms.filesystem, base.permissions.filesystem),
      network: bool(perms.network, base.permissions.network),
      system: bool(perms.system, base.permissions.system),
      ai: bool(perms.ai, base.permissions.ai),
    },
  };
}

/** Deep-merges a partial patch onto settings, then validates. */
export function mergeSettings(current: Settings, patch: unknown): Settings {
  const p = (patch && typeof patch === 'object' ? patch : {}) as Partial<Settings>;
  return sanitizeSettings(
    {
      ...current,
      ...p,
      provider: { ...current.provider, ...(p.provider ?? {}) },
      autonomy: { ...current.autonomy, ...(p.autonomy ?? {}) },
      permissions: { ...current.permissions, ...(p.permissions ?? {}) },
    },
    current,
  );
}
