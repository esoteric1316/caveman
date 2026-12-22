/**
 * Typed IPC contract. Every channel the preload exposes is declared here, so the
 * main process handlers and the renderer calls cannot drift apart.
 */
import type {
  CursorSample,
  KeyStatus,
  FaceSample,
  PickedFile,
  Result,
  ScreenCapture,
  Settings,
  SharedEyeState,
  SystemInfo,
  WidgetMenuAction,
  WindowVisibility,
} from './types';

/** renderer -> main, request/response (ipcRenderer.invoke). */
export interface InvokeChannels {
  'settings:get': { args: []; result: Settings };
  'settings:update': { args: [patch: Partial<Settings>]; result: Settings };
  'secrets:status': { args: [providerId: string]; result: KeyStatus };
  'secrets:setKey': { args: [providerId: string, key: string]; result: Result<true> };
  'secrets:clearKey': { args: [providerId: string]; result: Result<true> };
  'fs:pickFile': { args: []; result: Result<PickedFile | null> };
  'screen:capture': { args: []; result: Result<ScreenCapture> };
  'system:info': { args: []; result: Result<SystemInfo> };
  'window:showMain': { args: []; result: void };
  'widget:setVisible': { args: [visible: boolean]; result: void };
}

/** renderer -> main, fire and forget (ipcRenderer.send). */
export interface SendChannels {
  'face:sample': FaceSample;
  'eye:state': SharedEyeState;
  'mic:state': { muted: boolean };
  'widget:dragBy': { dx: number; dy: number };
  'widget:dragEnd': null;
  'widget:click': null;
  'widget:contextMenu': null;
}

/** main -> renderer events. */
export interface EventChannels {
  'face:sample': FaceSample;
  'eye:state': SharedEyeState;
  'cursor:sample': CursorSample;
  'app:visibility': WindowVisibility;
  'settings:changed': Settings;
  'widget:menu': WidgetMenuAction;
}

export type InvokeChannel = keyof InvokeChannels;
export type SendChannel = keyof SendChannels;
export type EventChannel = keyof EventChannels;

export const INVOKE_CHANNELS: readonly InvokeChannel[] = [
  'settings:get',
  'settings:update',
  'secrets:status',
  'secrets:setKey',
  'secrets:clearKey',
  'fs:pickFile',
  'screen:capture',
  'system:info',
  'window:showMain',
  'widget:setVisible',
];

export const SEND_CHANNELS: readonly SendChannel[] = [
  'face:sample',
  'eye:state',
  'mic:state',
  'widget:dragBy',
  'widget:dragEnd',
  'widget:click',
  'widget:contextMenu',
];

export const EVENT_CHANNELS: readonly EventChannel[] = [
  'face:sample',
  'eye:state',
  'cursor:sample',
  'app:visibility',
  'settings:changed',
  'widget:menu',
];

/** Name of the MessagePort-based streaming fetch channel (preload -> main). */
export const SECURE_FETCH_CHANNEL = 'net:fetch';

/**
 * contextBridge cannot transfer MessagePorts, so the renderer posts this message
 * type to its own window with the port attached and the preload forwards it.
 */
export const SECURE_FETCH_MESSAGE = 'doctor:secure-fetch';

/** The API exposed on window.doctor by the preload script. */
export interface DoctorBridge {
  invoke<C extends InvokeChannel>(
    channel: C,
    ...args: InvokeChannels[C]['args']
  ): Promise<InvokeChannels[C]['result']>;
  send<C extends SendChannel>(channel: C, payload: SendChannels[C]): void;
  on<C extends EventChannel>(channel: C, listener: (payload: EventChannels[C]) => void): () => void;
  platform: string;
}
