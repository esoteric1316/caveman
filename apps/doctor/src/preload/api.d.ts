import type { DoctorBridge } from '../shared/ipc';

declare global {
  interface Window {
    /** Present in Electron; absent when the renderer runs in a plain browser. */
    doctor?: DoctorBridge;
  }
}

export {};
