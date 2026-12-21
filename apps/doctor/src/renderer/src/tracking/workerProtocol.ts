import type { RawFace } from './faceMath';

export type ToFaceWorker =
  | { type: 'init'; wasmBase: string; modelUrl: string; fps: number }
  | { type: 'stream'; readable: ReadableStream<VideoFrame> }
  | { type: 'frame'; bitmap: ImageBitmap }
  | { type: 'pause'; paused: boolean }
  | { type: 'dispose' };

export type FromFaceWorker =
  | { type: 'ready' }
  | { type: 'error'; message: string }
  | { type: 'result'; faces: RawFace[] }
  | { type: 'frameDone' };
