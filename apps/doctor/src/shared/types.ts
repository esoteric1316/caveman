/** Types shared by the main process, preload and both renderer windows. */

export const ASSISTANT_STATES = ['idle', 'listening', 'thinking', 'speaking', 'error'] as const;
export type AssistantState = (typeof ASSISTANT_STATES)[number];

export const EMOTIONS = [
  'neutral',
  'calm',
  'curious',
  'interested',
  'surprised',
  'suspicious',
  'serious',
  'focused',
  'tired',
  'bored',
  'amused',
  'smug',
] as const;
export type Emotion = (typeof EMOTIONS)[number];

export const PERMISSION_KEYS = [
  'camera',
  'microphone',
  'screen',
  'filesystem',
  'network',
  'system',
  'ai',
] as const;
export type PermissionKey = (typeof PERMISSION_KEYS)[number];

export type DeviceStatus = 'on' | 'off' | 'error';

/** Permissions persisted between launches. Camera and microphone always start off. */
export type PersistedPermissions = Record<Exclude<PermissionKey, 'camera' | 'microphone'>, boolean>;

export type ReducedMotionSetting = 'system' | 'on' | 'off';

export interface ProviderSettings {
  /** Provider id as registered in src/renderer/src/ai/providers. */
  id: string;
  /** Base URL of a remote API. The secure bridge only allows requests to this origin. */
  baseUrl: string;
  model: string;
}

export interface Settings {
  provider: ProviderSettings;
  /**
   * False until the user picks a provider in Settings. Until then DOCTOR picks one
   * at startup: DeepSeek when its key is available, otherwise the offline mock.
   */
  providerChosen: boolean;
  voice: string;
  /** 0..1 strength of the VHS treatment. */
  vhsIntensity: number;
  faceTracking: boolean;
  reducedMotion: ReducedMotionSetting;
  showWebcamPreview: boolean;
  widgetEnabled: boolean;
  launchOnStartup: boolean;
  permissions: PersistedPermissions;
}

/**
 * A face observation in normalized, already mirrored coordinates.
 * x: -1 (user's left as seen on screen) .. 1, y: -1 (up) .. 1 (down).
 * size: face box width as a fraction of the frame width.
 */
export interface FaceSample {
  present: boolean;
  x: number;
  y: number;
  size: number;
  /** Raw (unmirrored) box in 0..1 frame coordinates, for the debug overlay. */
  box: { x: number; y: number; w: number; h: number } | null;
  count: number;
  t: number;
}

/** Eye state broadcast from the main window to the widget. */
export interface SharedEyeState {
  state: AssistantState;
  emotion: Emotion;
  intensity: number;
  /** Timestamp (ms, performance clock of the sender is irrelevant: a counter) of the last stressed word. */
  stressToken: number;
  /** Increments on every spoken word; drives small lid motions with the rhythm of the text. */
  wordToken: number;
  blinkToken: number;
  vhsIntensity: number;
  reducedMotion: boolean;
  /** True when the camera is tracking a face and face samples should be preferred over the cursor. */
  faceTracking: boolean;
}

export interface CursorSample {
  /** Cursor position relative to the widget eye center, in widget-widths. */
  dx: number;
  dy: number;
}

export interface WindowVisibility {
  main: boolean;
  widget: boolean;
}

export interface PickedFile {
  name: string;
  size: number;
  mime: string;
  /** UTF-8 text for text files, otherwise null. */
  text: string | null;
  /** Base64 data for binary files up to the size limit, otherwise null. */
  base64: string | null;
  truncated: boolean;
}

export interface ScreenCapture {
  dataUrl: string;
  width: number;
  height: number;
  sourceName: string;
}

export interface SystemInfo {
  platform: string;
  arch: string;
  versions: { electron: string; chrome: string; node: string };
  appVersion: string;
  cpus: number;
  memoryGb: number;
  uptimeMin: number;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export interface SecureRequest {
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Header values may contain the literal token {{API_KEY}}; the main process substitutes the stored key. */
  headers?: Record<string, string>;
  body?: string;
}

export type SecurePortMessage =
  | { type: 'head'; status: number; headers: Record<string, string> }
  | { type: 'chunk'; data: Uint8Array }
  | { type: 'end' }
  | { type: 'error'; message: string; kind: SecureErrorKind };

/** Why a secure request failed: no key, blocked by settings, network failure or aborted. */
export type SecureErrorKind = 'auth' | 'config' | 'network' | 'aborted';

/** What the main process knows about the API key for one provider (never the key itself). */
export interface KeyStatus {
  encryptionAvailable: boolean;
  hasKey: boolean;
  /** True when the key comes from an environment variable (.env in development). */
  fromEnv: boolean;
  /** The environment variable the key is read from, e.g. DEEPSEEK_API_KEY. */
  envVar: string;
}

export type WidgetMenuAction = 'open' | 'toggle-mute' | 'hide' | 'quit';
