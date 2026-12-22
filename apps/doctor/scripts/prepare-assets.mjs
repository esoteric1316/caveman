// Copies the MediaPipe wasm runtime and downloads the face detector model into
// src/renderer/public/mediapipe so face tracking runs fully offline.
// Failure is not fatal: without the model, DOCTOR falls back to mouse tracking.
// Downloads the on-device speech models (wake word, speech to text) into
// resources/speech. Without them the wake word is unavailable and the
// microphone needs a provider that can transcribe.
// Also creates .env from .env.example when there is none, for the API key.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'src/renderer/public/mediapipe');
const wasmSrc = join(root, 'node_modules/@mediapipe/tasks-vision/wasm');
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite';

async function exists(path) {
  try {
    return (await stat(path)).size > 0;
  } catch {
    return false;
  }
}

// .env holds the API key and is gitignored; start one from the example.
const envPath = join(root, '.env');
if (!(await exists(envPath))) {
  try {
    await copyFile(join(root, '.env.example'), envPath);
    console.info(
      '[assets] created .env from .env.example: put your GEMINI_API_KEY or DEEPSEEK_API_KEY in it',
    );
  } catch (error) {
    console.warn('[assets] could not create .env:', error.message);
  }
}

await mkdir(join(target, 'wasm'), { recursive: true });

try {
  for (const name of await readdir(wasmSrc)) {
    if (name.startsWith('vision_wasm'))
      await copyFile(join(wasmSrc, name), join(target, 'wasm', name));
  }
  console.info('[assets] MediaPipe wasm copied');
} catch (error) {
  console.warn('[assets] could not copy MediaPipe wasm:', error.message);
}

const modelPath = join(target, 'face_detector.tflite');
if (await exists(modelPath)) {
  console.info('[assets] face model already present');
} else {
  try {
    const response = await fetch(MODEL_URL);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await writeFile(modelPath, Buffer.from(await response.arrayBuffer()));
    console.info('[assets] face model downloaded');
  } catch (error) {
    console.warn(
      `[assets] could not download the face model (${error.message}). ` +
        `Download ${MODEL_URL} to ${modelPath} manually; until then DOCTOR follows the mouse.`,
    );
  }
}

const RELEASES = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
const KWS = 'epoch-12-avg-2-chunk-16-left-64.int8.onnx';
const SPEECH_MODELS = [
  {
    // Zipformer keyword spotter trained on GigaSpeech (Apache-2.0).
    dir: 'kws',
    archive: 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01',
    release: 'kws-models',
    sha256: 'f170013b4716e41b62b9bfd809687c207cef798ef9bc6534d524e17af9b6561a',
    files: {
      [`encoder-${KWS}`]: 'encoder.onnx',
      [`decoder-${KWS}`]: 'decoder.onnx',
      [`joiner-${KWS}`]: 'joiner.onnx',
      'tokens.txt': 'tokens.txt',
    },
  },
  {
    // NVIDIA NeMo stt_en_conformer_ctc_small, exported by the sherpa-onnx project.
    dir: 'asr',
    archive: 'sherpa-onnx-nemo-ctc-en-conformer-small',
    release: 'asr-models',
    sha256: '83dcb462aece5bef4e8072c267419389f0b8d1f91152d8851765f284ff664caa',
    files: { 'model.int8.onnx': 'model.int8.onnx', 'tokens.txt': 'tokens.txt' },
  },
];

async function speechModel({ dir, archive, release, sha256, files }) {
  const out = join(root, 'resources/speech', dir);
  const present = await Promise.all(Object.values(files).map((f) => exists(join(out, f))));
  if (present.every(Boolean)) {
    console.info(`[assets] speech model "${dir}" already present`);
    return;
  }
  const url = `${RELEASES}/${release}/${archive}.tar.bz2`;
  await mkdir(out, { recursive: true });
  // Unpacked next to the target, so moving the files is a plain rename.
  const temp = await mkdtemp(join(root, 'resources/speech', '.tmp-'));
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = Buffer.from(await response.arrayBuffer());
    const actual = createHash('sha256').update(data).digest('hex');
    if (actual !== sha256) throw new Error(`checksum mismatch (${actual})`);
    await writeFile(join(temp, 'model.tar.bz2'), data);
    // tar ships with Windows 10+, macOS and Linux. The archive name is relative
    // because GNU tar reads "C:" as a remote host.
    await promisify(execFile)('tar', ['-xjf', 'model.tar.bz2'], { cwd: temp });
    for (const [from, to] of Object.entries(files))
      await rename(join(temp, archive, from), join(out, to));
    console.info(`[assets] speech model "${dir}" downloaded`);
  } catch (error) {
    console.warn(
      `[assets] could not install the speech model "${dir}" (${error.message}). ` +
        `Unpack ${url} yourself and copy ${Object.keys(files).join(', ')} to ${out} as ` +
        `${Object.values(files).join(', ')}.`,
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

if (process.env.DOCTOR_SKIP_SPEECH_MODELS !== '1')
  await Promise.all(SPEECH_MODELS.map(speechModel));
