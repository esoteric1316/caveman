import type { FaceSample } from '@shared/types';
import { faceToGaze, pickLargest } from './faceMath';
import { OneEuroFilter } from './oneEuro';
import type { FromFaceWorker, ToFaceWorker } from './workerProtocol';

/** Chromium insertable streams (main-thread constructor), typed locally. */
type TrackProcessorCtor = new (init: { track: MediaStreamTrack; maxBufferSize?: number }) => {
  readable: ReadableStream<VideoFrame>;
};

export interface FaceTrackerCallbacks {
  onSample: (sample: FaceSample) => void;
  /** Detection became available (true) or unavailable (false, with reason). */
  onDetection: (available: boolean, reason?: string) => void;
}

/** Turns getUserMedia errors into short, human messages. */
export function describeCameraError(error: unknown): string {
  const name = (error as { name?: string })?.name ?? '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Camera permission denied';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No camera found';
    case 'NotReadableError':
    case 'AbortError':
      return 'Camera is busy or unavailable';
    default:
      return (error as Error)?.message || 'Camera error';
  }
}

/**
 * Owns the single camera stream. Frames go to the face worker (as a
 * transferred stream where supported, otherwise as throttled ImageBitmaps).
 * Results are filtered and emitted as mirrored FaceSamples.
 */
export class FaceTracker {
  private stream: MediaStream | null = null;
  private processorTrack: MediaStreamTrack | null = null;
  private worker: Worker | null = null;
  private video: HTMLVideoElement | null = null;
  private frameTimer: number | null = null;
  private frameInFlight = false;
  private paused = false;
  private stopped = false;
  private readonly fx = new OneEuroFilter(1.2, 0.02);
  private readonly fy = new OneEuroFilter(1.2, 0.02);
  private readonly fs = new OneEuroFilter(0.6, 0.005);

  constructor(
    private readonly callbacks: FaceTrackerCallbacks,
    private readonly fps = 18,
  ) {}

  get mediaStream(): MediaStream | null {
    return this.stream;
  }

  /** Opens the camera. Rejects with a readable message; detection problems do not reject. */
  async start(withDetection: boolean): Promise<MediaStream> {
    if (this.stream) return this.stream;
    this.stopped = false;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30 },
          facingMode: 'user',
        },
        audio: false,
      });
    } catch (error) {
      throw new Error(describeCameraError(error), { cause: error });
    }
    if (this.stopped) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('Camera start was cancelled');
    }
    this.stream = stream;
    const track = stream.getVideoTracks()[0];
    track?.addEventListener('ended', this.onTrackEnded);
    if (withDetection) this.startDetection();
    return stream;
  }

  /** Starts or stops face detection while keeping the camera open. */
  setDetection(enabled: boolean): void {
    if (enabled && this.stream && !this.worker) this.startDetection();
    if (!enabled) this.stopDetection();
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.post({ type: 'pause', paused });
  }

  stop(): void {
    this.stopped = true;
    this.stopDetection();
    if (this.stream) {
      const track = this.stream.getVideoTracks()[0];
      track?.removeEventListener('ended', this.onTrackEnded);
      this.stream.getTracks().forEach((t) => t.stop());
    }
    this.stream = null;
  }

  private readonly onTrackEnded = (): void => {
    this.callbacks.onDetection(false, 'Camera disconnected');
  };

  private startDetection(): void {
    const stream = this.stream;
    if (!stream) return;
    const track = stream.getVideoTracks()[0];
    if (!track) {
      this.callbacks.onDetection(false, 'No video track');
      return;
    }
    let worker: Worker;
    try {
      worker = new Worker(new URL('./faceWorker.ts', import.meta.url), {
        type: 'module',
        name: 'face-detector',
      });
    } catch (error) {
      this.callbacks.onDetection(false, `Face worker failed: ${(error as Error).message}`);
      return;
    }
    this.worker = worker;
    worker.onmessage = (e: MessageEvent<FromFaceWorker>) => this.onWorkerMessage(e.data);
    worker.onerror = (e) => {
      e.preventDefault();
      this.callbacks.onDetection(false, `Face worker error: ${e.message || 'unknown'}`);
      this.stopDetection();
    };
    const base = document.baseURI;
    this.post({
      type: 'init',
      wasmBase: new URL('mediapipe/wasm', base).toString(),
      modelUrl: new URL('mediapipe/face_detector.tflite', base).toString(),
      fps: this.fps,
    });
    this.post({ type: 'pause', paused: this.paused });

    const Processor = (globalThis as unknown as { MediaStreamTrackProcessor?: TrackProcessorCtor })
      .MediaStreamTrackProcessor;
    if (Processor) {
      try {
        // A clone shares the same capture device; the original stays free for previews.
        this.processorTrack = track.clone();
        const { readable } = new Processor({ track: this.processorTrack, maxBufferSize: 1 });
        worker.postMessage({ type: 'stream', readable } satisfies ToFaceWorker, [readable]);
        return;
      } catch {
        this.processorTrack?.stop();
        this.processorTrack = null;
      }
    }
    this.startBitmapLoop(stream);
  }

  /** Fallback: grab ImageBitmaps from a hidden video element on a timer. */
  private startBitmapLoop(stream: MediaStream): void {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    void video.play().catch(() => undefined);
    this.video = video;
    const step = async (): Promise<void> => {
      this.frameTimer = window.setTimeout(() => void step(), 1000 / this.fps);
      if (this.paused || this.frameInFlight || video.readyState < 2 || !this.worker) return;
      try {
        this.frameInFlight = true;
        const bitmap = await createImageBitmap(video);
        if (!this.worker) {
          bitmap.close();
          return;
        }
        this.worker.postMessage({ type: 'frame', bitmap } satisfies ToFaceWorker, [bitmap]);
      } catch {
        this.frameInFlight = false;
      }
    };
    void step();
  }

  private onWorkerMessage(msg: FromFaceWorker): void {
    switch (msg.type) {
      case 'ready':
        this.callbacks.onDetection(true);
        break;
      case 'error':
        this.callbacks.onDetection(false, msg.message);
        this.stopDetection();
        break;
      case 'frameDone':
        this.frameInFlight = false;
        break;
      case 'result': {
        const now = performance.now();
        const face = pickLargest(msg.faces);
        if (!face) {
          this.callbacks.onSample({
            present: false,
            x: 0,
            y: 0,
            size: 0,
            box: null,
            count: 0,
            t: now,
          });
          return;
        }
        const g = faceToGaze(face);
        this.callbacks.onSample({
          present: true,
          x: this.fx.filter(g.x, now),
          y: this.fy.filter(g.y, now),
          size: this.fs.filter(g.size, now),
          box: face,
          count: msg.faces.length,
          t: now,
        });
        break;
      }
    }
  }

  private post(msg: ToFaceWorker): void {
    this.worker?.postMessage(msg);
  }

  private stopDetection(): void {
    if (this.frameTimer !== null) window.clearTimeout(this.frameTimer);
    this.frameTimer = null;
    this.frameInFlight = false;
    if (this.video) {
      this.video.pause();
      this.video.srcObject = null;
      this.video = null;
    }
    if (this.worker) {
      const worker = this.worker;
      this.worker = null;
      worker.onmessage = null;
      worker.postMessage({ type: 'dispose' } satisfies ToFaceWorker);
      // Give the worker a moment to release MediaPipe, then make sure it is gone.
      window.setTimeout(() => worker.terminate(), 300);
    }
    this.processorTrack?.stop();
    this.processorTrack = null;
    this.fx.reset();
    this.fy.reset();
    this.fs.reset();
  }
}
