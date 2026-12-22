/**
 * Runs in its own utility process: on-device wake word and speech to text with
 * sherpa-onnx (WebAssembly). Audio never leaves this process and is never saved.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { WAKE_KEYWORDS, confirmsWakeWord } from '@shared/wakeWords';
import type { SpeechWorkerIn, SpeechWorkerOut } from './protocol';

const RATE = 16_000;
/** How much audio before a match is transcribed to confirm it. */
const CONFIRM_SAMPLES = RATE * 2;
/** Keep listening this long after a match, so the end of the word is included. */
const TAIL_SAMPLES = RATE * 0.2;
const COOLDOWN_SAMPLES = RATE * 2;

interface Stream {
  acceptWaveform(rate: number, samples: Float32Array): void;
  free(): void;
}
interface Spotter {
  createStream(): Stream;
  isReady(s: Stream): boolean;
  decode(s: Stream): void;
  reset(s: Stream): void;
  getResult(s: Stream): { keyword: string };
}
interface Recognizer {
  createStream(): Stream;
  decode(s: Stream): void;
  getResult(s: Stream): { text: string };
}

const port = process.parentPort;
const post = (message: SpeechWorkerOut): void => port.postMessage(message);

let spotter: Spotter | null = null;
let spotStream: Stream | null = null;
let recognizer: Recognizer | null = null;
const ring = new Float32Array(CONFIRM_SAMPLES);
let ringLength = 0;
let pending: { word: string; left: number } | null = null;
let cooldown = 0;

function init(dir: string): void {
  const kws = join(dir, 'kws');
  const asr = join(dir, 'asr');
  const missing: string[] = [];
  const sherpa = createRequire(import.meta.url)('sherpa-onnx') as {
    createKws(config: unknown): Spotter;
    createOfflineRecognizer(config: unknown): Recognizer;
  };
  if (existsSync(join(asr, 'model.int8.onnx')) && existsSync(join(asr, 'tokens.txt'))) {
    recognizer = sherpa.createOfflineRecognizer({
      modelConfig: {
        nemoCtc: { model: join(asr, 'model.int8.onnx') },
        tokens: join(asr, 'tokens.txt'),
        modelType: 'nemo_ctc',
        numThreads: 1,
        provider: 'cpu',
        debug: 0,
      },
    });
  } else missing.push('speech-to-text model');
  if (existsSync(join(kws, 'encoder.onnx')) && existsSync(join(kws, 'tokens.txt'))) {
    spotter = sherpa.createKws({
      featConfig: { samplingRate: RATE, featureDim: 80 },
      modelConfig: {
        transducer: {
          encoder: join(kws, 'encoder.onnx'),
          decoder: join(kws, 'decoder.onnx'),
          joiner: join(kws, 'joiner.onnx'),
        },
        tokens: join(kws, 'tokens.txt'),
        numThreads: 1,
        provider: 'cpu',
        debug: 0,
      },
      maxActivePaths: 4,
      numTrailingBlanks: 1,
      keywordsScore: 1.5,
      keywordsThreshold: 0.1,
      keywords: WAKE_KEYWORDS,
    });
    spotStream = spotter.createStream();
  } else missing.push('wake word model');
  post({
    type: 'ready',
    // Without the second stage the wake word would fire on far too much.
    wakeWord: spotter !== null && recognizer !== null,
    transcription: recognizer !== null,
    detail: missing.length ? `Missing: ${missing.join(', ')}. Run "npm run assets".` : '',
  });
}

function transcribe(samples: Float32Array): string {
  if (!recognizer) throw new Error('The local speech model is missing. Run "npm run assets".');
  const stream = recognizer.createStream();
  try {
    stream.acceptWaveform(RATE, samples);
    recognizer.decode(stream);
    return recognizer.getResult(stream).text.trim();
  } finally {
    stream.free();
  }
}

function listen(samples: Float32Array): void {
  if (!spotter || !spotStream || !recognizer) return;
  const recent = samples.subarray(-CONFIRM_SAMPLES);
  ring.copyWithin(0, recent.length);
  ring.set(recent, CONFIRM_SAMPLES - recent.length);
  ringLength = Math.min(CONFIRM_SAMPLES, ringLength + recent.length);
  cooldown = Math.max(0, cooldown - samples.length);

  spotStream.acceptWaveform(RATE, samples);
  while (spotter.isReady(spotStream)) {
    spotter.decode(spotStream);
    const { keyword } = spotter.getResult(spotStream);
    if (!keyword) continue;
    spotter.reset(spotStream);
    if (cooldown === 0) pending = { word: keyword, left: TAIL_SAMPLES };
  }
  if (!pending) return;
  pending.left -= samples.length;
  if (pending.left > 0) return;
  const { word } = pending;
  pending = null;
  if (!confirmsWakeWord(word, transcribe(ring.slice(CONFIRM_SAMPLES - ringLength)))) return;
  cooldown = COOLDOWN_SAMPLES;
  post({ type: 'wake', word });
}

port.on('message', ({ data }: { data: SpeechWorkerIn }) => {
  try {
    if (data.type === 'init') init(data.dir);
    else if (data.type === 'audio') listen(data.samples);
    else post({ type: 'text', id: data.id, ok: true, text: transcribe(data.samples) });
  } catch (error) {
    // The WebAssembly runtime can throw bare numbers.
    const message = error instanceof Error ? error.message : `speech engine error ${String(error)}`;
    if (data.type === 'transcribe') post({ type: 'text', id: data.id, ok: false, text: message });
    else post({ type: 'failed', detail: message });
  }
});
