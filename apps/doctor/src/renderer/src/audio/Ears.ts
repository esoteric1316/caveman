import { describeMicError } from './Recorder';

export const EARS_RATE = 16_000;

/**
 * An open microphone for the wake word and the sound watcher. Delivers 16 kHz
 * mono samples in 100 ms blocks to this page only. Everything is released on
 * stop, so the system's microphone indicator turns off.
 */
export class Ears {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private generation = 0;

  constructor(
    private readonly onSamples: (samples: Float32Array) => void,
    private readonly onLost: (reason: string) => void,
  ) {}

  get active(): boolean {
    return this.context !== null;
  }

  async start(): Promise<void> {
    if (this.context) return;
    const generation = ++this.generation;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
    } catch (error) {
      throw new Error(describeMicError(error), { cause: error });
    }
    const context = new AudioContext({ sampleRate: EARS_RATE });
    const release = (): void => {
      stream.getTracks().forEach((t) => t.stop());
      void context.close().catch(() => undefined);
    };
    try {
      await context.audioWorklet.addModule(new URL('pcm-worklet.js', document.baseURI).href);
      if (context.state === 'suspended') await context.resume();
    } catch (error) {
      release();
      throw error;
    }
    if (generation !== this.generation) {
      release(); // stopped while it was opening
      return;
    }
    const node = new AudioWorkletNode(context, 'pcm', { numberOfOutputs: 0 });
    node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      if (generation === this.generation) this.onSamples(e.data);
    };
    context.createMediaStreamSource(stream).connect(node);
    stream.getAudioTracks()[0]?.addEventListener('ended', () => {
      if (generation !== this.generation) return;
      this.stop();
      this.onLost('Microphone disconnected');
    });
    this.stream = stream;
    this.context = context;
  }

  stop(): void {
    this.generation++;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.context?.close().catch(() => undefined);
    this.context = null;
  }
}

/** Tells speech-like sound from the room's background, block by block. */
export class VoiceActivity {
  private floor = 0.004;

  /** True when this block is clearly louder than the room. */
  push(samples: Float32Array): boolean {
    let sum = 0;
    for (const v of samples) sum += v * v;
    const rms = Math.sqrt(sum / Math.max(1, samples.length));
    // The floor falls quickly to quiet and rises slowly under noise.
    this.floor += (rms - this.floor) * (rms < this.floor ? 0.3 : 0.004);
    this.floor = Math.max(0.0005, this.floor);
    return rms > Math.max(0.006, this.floor * 3);
  }
}

/** Decides when a hands-free utterance is over. Feed it one flag per 100 ms block. */
export class Endpointer {
  private spoken = 0;
  private quiet = 0;
  private total = 0;
  private checked = false;

  /**
   * 'check': it went quiet right after the wake word. Perhaps the command was
   * spoken in the same breath and is already over.
   */
  push(voice: boolean): 'continue' | 'done' | 'nothing' | 'check' {
    this.total++;
    if (voice) {
      this.spoken++;
      this.quiet = 0;
    } else this.quiet++;
    if (this.spoken >= 3 && this.quiet >= 14) return 'done';
    if (this.spoken < 3 && this.quiet === 12 && !this.checked) {
      this.checked = true;
      return 'check';
    }
    if (this.spoken < 3 && this.total >= 70) return 'nothing';
    return this.total >= 300 ? 'done' : 'continue';
  }
}

/** Decodes any recording to 16 kHz mono samples. */
export async function decodeTo16k(blob: Blob): Promise<Float32Array> {
  // Decoding with a context at the target rate resamples on the way.
  const context = new OfflineAudioContext(1, 1, EARS_RATE);
  const audio = await context.decodeAudioData(await blob.arrayBuffer());
  const out = new Float32Array(audio.length);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const channel = audio.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i]! += channel[i]! / audio.numberOfChannels;
  }
  return out;
}

/** 16-bit mono WAV: the one format every speech API accepts. */
export function encodeWav(samples: Float32Array, rate = EARS_RATE): Blob {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const ascii = (at: number, s: string): void =>
    [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((v, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 0x7fff, true));
  return new Blob([view.buffer as ArrayBuffer], { type: 'audio/wav' });
}
