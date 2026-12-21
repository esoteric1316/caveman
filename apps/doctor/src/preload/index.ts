/// <reference lib="dom" />
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  EVENT_CHANNELS,
  INVOKE_CHANNELS,
  SECURE_FETCH_CHANNEL,
  SECURE_FETCH_MESSAGE,
  SEND_CHANNELS,
  type DoctorBridge,
  type EventChannel,
  type InvokeChannel,
  type SendChannel,
} from '@shared/ipc';

const invokeSet = new Set<string>(INVOKE_CHANNELS);
const sendSet = new Set<string>(SEND_CHANNELS);
const eventSet = new Set<string>(EVENT_CHANNELS);

const bridge: DoctorBridge = {
  invoke: ((channel: InvokeChannel, ...args: unknown[]) => {
    if (!invokeSet.has(channel)) return Promise.reject(new Error(`Blocked channel ${channel}`));
    return ipcRenderer.invoke(channel, ...args);
  }) as DoctorBridge['invoke'],
  send: ((channel: SendChannel, payload: unknown) => {
    if (sendSet.has(channel)) ipcRenderer.send(channel, payload);
  }) as DoctorBridge['send'],
  on: ((channel: EventChannel, listener: (payload: unknown) => void) => {
    if (!eventSet.has(channel)) return () => undefined;
    const wrapped = (_event: IpcRendererEvent, payload: unknown): void => listener(payload);
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  }) as DoctorBridge['on'],
  platform: process.platform,
};

contextBridge.exposeInMainWorld('doctor', bridge);

// MessagePorts cannot cross contextBridge, so streaming requests come in as
// window messages with a transferred port and are forwarded to the main process.
window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  const data = event.data as { type?: string; request?: unknown } | null;
  if (data?.type !== SECURE_FETCH_MESSAGE || !event.ports[0]) return;
  ipcRenderer.postMessage(SECURE_FETCH_CHANNEL, data.request, [event.ports[0]]);
});
