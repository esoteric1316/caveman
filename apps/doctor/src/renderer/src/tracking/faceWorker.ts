/// <reference lib="webworker" />
/**
 * Face detection off the UI thread. Runs MediaPipe Face Detector (BlazeFace,
 * CPU delegate) entirely locally on frames from the camera track and posts
 * normalized face boxes at ~15-20 fps. No frame ever leaves this worker.
 */
import { FaceDetector, FilesetResolver } from '@mediapipe/tasks-vision';
import type { RawFace } from './faceMath';
import type { FromFaceWorker, ToFaceWorker } from './workerProtocol';

const scope = self as unknown as DedicatedWorkerGlobalScope;
let detector: FaceDetector | null = null;
let paused = false;
let disposed = false;
let intervalMs = 1000 / 18;
let lastRun = 0;
let lastTimestamp = 0;
let reader: ReadableStreamDefaultReader<VideoFrame> | null = null;

const post = (msg: FromFaceWorker): void => scope.postMessage(msg);

function detect(image: VideoFrame | ImageBitmap, width: number, height: number): void {
  if (!detector || width <= 0 || height <= 0) return;
  // detectForVideo needs strictly increasing timestamps.
  const ts = Math.max(performance.now(), lastTimestamp + 1);
  lastTimestamp = ts;
  const result = detector.detectForVideo(image, ts);
  const faces: RawFace[] = [];
  for (const d of result.detections) {
    const b = d.boundingBox;
    if (!b) continue;
    faces.push({
      x: b.originX / width,
      y: b.originY / height,
      w: b.width / width,
      h: b.height / height,
    });
  }
  post({ type: 'result', faces });
}

function due(): boolean {
  const now = performance.now();
  if (paused || !detector || now - lastRun < intervalMs) return false;
  lastRun = now;
  return true;
}

async function pump(readable: ReadableStream<VideoFrame>): Promise<void> {
  reader = readable.getReader();
  try {
    while (!disposed) {
      const { done, value: frame } = await reader.read();
      if (done || !frame) break;
      try {
        if (due()) detect(frame, frame.displayWidth, frame.displayHeight);
      } catch (error) {
        post({ type: 'error', message: `Detection failed: ${(error as Error).message}` });
      } finally {
        frame.close();
      }
    }
  } catch (error) {
    if (!disposed)
      post({ type: 'error', message: `Camera stream ended: ${(error as Error).message}` });
  }
}

scope.onmessage = async (event: MessageEvent<ToFaceWorker>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'init':
      intervalMs = 1000 / Math.min(30, Math.max(5, msg.fps));
      try {
        const fileset = await FilesetResolver.forVisionTasks(msg.wasmBase, true);
        if (disposed) return;
        detector = await FaceDetector.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: msg.modelUrl, delegate: 'CPU' },
          // MediaPipe uploads frames through WebGL even on the CPU delegate; a worker has no
          // document, so it needs an OffscreenCanvas of its own.
          canvas: new OffscreenCanvas(1, 1),
          runningMode: 'VIDEO',
          minDetectionConfidence: 0.5,
        });
        if (disposed) {
          detector.close();
          detector = null;
          return;
        }
        post({ type: 'ready' });
      } catch (error) {
        post({ type: 'error', message: `Face model could not load: ${(error as Error).message}` });
      }
      break;
    case 'stream':
      void pump(msg.readable);
      break;
    case 'frame':
      try {
        if (due()) detect(msg.bitmap, msg.bitmap.width, msg.bitmap.height);
      } catch (error) {
        post({ type: 'error', message: `Detection failed: ${(error as Error).message}` });
      } finally {
        msg.bitmap.close();
        post({ type: 'frameDone' });
      }
      break;
    case 'pause':
      paused = msg.paused;
      break;
    case 'dispose':
      disposed = true;
      try {
        await reader?.cancel();
      } catch {
        /* already closed */
      }
      detector?.close();
      detector = null;
      scope.close();
      break;
  }
};
