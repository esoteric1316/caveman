// Copies the MediaPipe wasm runtime and downloads the face detector model into
// src/renderer/public/mediapipe so face tracking runs fully offline.
// Failure is not fatal: without the model, DOCTOR falls back to mouse tracking.
// Also creates .env from .env.example when there is none, for the API key.
import { copyFile, mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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
    console.info('[assets] created .env from .env.example: put your DEEPSEEK_API_KEY in it');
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
