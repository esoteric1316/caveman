import { create } from 'zustand';
import { DEFAULT_SETTINGS } from '@shared/defaults';
import type {
  AssistantState,
  DeviceStatus,
  Emotion,
  FaceSample,
  PermissionKey,
  Settings,
} from '@shared/types';
import type { Attachment, ChatMessage } from '../ai/types';
import type { EyePose } from '../eye/expression';
import type { ActivityEntry, ConfirmRequest } from '../tools/types';
import { initialMachineState, transition, type MachineEvent, type MachineState } from './machine';

export interface DeviceState {
  status: DeviceStatus;
  detail: string;
}

export interface DevOverrides {
  enabled: boolean;
  state: AssistantState | null;
  emotion: Emotion;
  intensity: number;
  open: number | null;
  pupil: number | null;
  gaze: { x: number; y: number } | null;
  /** A named eye pose (wide, narrowed, crescent...) overriding the lids. */
  pose: EyePose | null;
}

export interface PendingConfirm extends ConfirmRequest {
  id: number;
}

export interface AppState {
  machine: MachineState;
  emotion: Emotion;
  intensity: number;
  /** The eye looks straight at the user before an unprompted message. */
  attending: boolean;
  messages: ChatMessage[];
  devices: Record<PermissionKey, DeviceState>;
  settings: Settings;
  settingsLoaded: boolean;
  chatOpen: boolean;
  chatTab: 'chat' | 'activity';
  settingsOpen: boolean;
  devOpen: boolean;
  dev: DevOverrides;
  activity: ActivityEntry[];
  confirms: PendingConfirm[];
  attachments: Attachment[];
  face: FaceSample | null;
  faceTrackingActive: boolean;
  cameraStream: MediaStream | null;
  /** wake: started by the wake word, ends by itself after a pause. */
  recording: null | 'toggle' | 'ptt' | 'wake';
  stressToken: number;
  wordToken: number;
  blinkToken: number;
  alertToken: number;
  systemReducedMotion: boolean;
}

const device = (status: DeviceStatus, detail: string): DeviceState => ({ status, detail });

export const initialAppState = (): AppState => ({
  machine: initialMachineState(Date.now()),
  emotion: 'neutral',
  intensity: 0,
  attending: false,
  messages: [],
  devices: {
    camera: device('off', 'Camera off'),
    microphone: device('off', 'Microphone off'),
    screen: device('off', 'Screen access off'),
    filesystem: device('off', 'File access off'),
    network: device('on', 'Online'),
    system: device('on', 'System access on'),
    ai: device('on', 'AI ready'),
  },
  settings: DEFAULT_SETTINGS,
  settingsLoaded: false,
  chatOpen: true,
  chatTab: 'chat',
  settingsOpen: false,
  devOpen: false,
  dev: {
    enabled: false,
    state: null,
    emotion: 'neutral',
    intensity: 0.7,
    open: null,
    pupil: null,
    gaze: null,
    pose: null,
  },
  activity: [],
  confirms: [],
  attachments: [],
  face: null,
  faceTrackingActive: false,
  cameraStream: null,
  recording: null,
  stressToken: 0,
  wordToken: 0,
  blinkToken: 0,
  alertToken: 0,
  systemReducedMotion: false,
});

export const useApp = create<AppState>()(() => initialAppState());

/** Feeds one event through the state machine. */
export function dispatch(event: MachineEvent): void {
  useApp.setState((s) => {
    const machine = transition(s.machine, event, Date.now());
    return machine === s.machine ? s : { machine };
  });
}

export function setDevice(key: PermissionKey, status: DeviceStatus, detail: string): void {
  useApp.setState((s) => {
    const cur = s.devices[key];
    if (cur.status === status && cur.detail === detail) return s;
    return { devices: { ...s.devices, [key]: { status, detail } } };
  });
}

let activitySeq = 0;
export function logActivity(entry: Omit<ActivityEntry, 'id' | 'at'>): void {
  const full: ActivityEntry = { ...entry, id: `a${++activitySeq}`, at: Date.now() };
  useApp.setState((s) => ({ activity: [full, ...s.activity].slice(0, 300) }));
}

let messageSeq = 0;
export function newId(prefix = 'm'): string {
  return `${prefix}${Date.now().toString(36)}${(++messageSeq).toString(36)}`;
}

export function addMessage(message: Omit<ChatMessage, 'id' | 'createdAt'>): string {
  const id = newId();
  useApp.setState((s) => ({
    messages: [...s.messages, { ...message, id, createdAt: Date.now() }].slice(-500),
  }));
  return id;
}

export function patchMessage(
  id: string,
  patch: Partial<ChatMessage> | ((m: ChatMessage) => Partial<ChatMessage>),
): void {
  useApp.setState((s) => ({
    messages: s.messages.map((m) =>
      m.id === id ? { ...m, ...(typeof patch === 'function' ? patch(m) : patch) } : m,
    ),
  }));
}

// ---- Confirmation dialogs (queued) --------------------------------------

let confirmSeq = 0;
const resolvers = new Map<number, (ok: boolean) => void>();

/** Asks the user. Aborting the signal (the turn was stopped) counts as "no". */
export function requestConfirm(request: ConfirmRequest, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  const id = ++confirmSeq;
  return new Promise((resolve) => {
    const onAbort = (): void => resolveConfirm(id, false);
    resolvers.set(id, (ok) => {
      signal?.removeEventListener('abort', onAbort);
      resolve(ok);
    });
    signal?.addEventListener('abort', onAbort, { once: true });
    useApp.setState((s) => ({ confirms: [...s.confirms, { ...request, id }] }));
  });
}

export function resolveConfirm(id: number, ok: boolean): void {
  resolvers.get(id)?.(ok);
  resolvers.delete(id);
  useApp.setState((s) => ({ confirms: s.confirms.filter((c) => c.id !== id) }));
}

/** Declines every open dialog (used on teardown so no promise hangs). */
export function declineAllConfirms(): void {
  for (const [id, resolve] of resolvers) {
    resolve(false);
    resolvers.delete(id);
  }
  useApp.setState({ confirms: [] });
}

// ---- Selectors -----------------------------------------------------------

export function reducedMotion(s: Pick<AppState, 'settings' | 'systemReducedMotion'>): boolean {
  const pref = s.settings.reducedMotion;
  return pref === 'on' || (pref === 'system' && s.systemReducedMotion);
}

/** The state the eye shows: the machine's, unless the dev menu overrides it. */
export function eyeExpression(s: AppState): {
  state: AssistantState;
  emotion: Emotion;
  intensity: number;
} {
  if (s.dev.enabled) {
    return {
      state: s.dev.state ?? s.machine.status,
      emotion: s.dev.emotion,
      intensity: s.dev.intensity,
    };
  }
  // About to speak unprompted: the face changes before the words come.
  const state = s.attending && s.machine.status !== 'error' ? 'speaking' : s.machine.status;
  return { state, emotion: s.emotion, intensity: s.intensity };
}
