export type SpeechWorkerIn =
  | { type: 'init'; dir: string }
  | { type: 'audio'; samples: Float32Array }
  | { type: 'transcribe'; id: number; samples: Float32Array };

export type SpeechWorkerOut =
  | { type: 'ready'; wakeWord: boolean; transcription: boolean; detail: string }
  | { type: 'wake'; word: string }
  | { type: 'text'; id: number; ok: boolean; text: string }
  | { type: 'failed'; detail: string };
