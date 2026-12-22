import { utilityProcess, type UtilityProcess } from 'electron';
import type { Result, SpeechStatus } from '@shared/types';
import type { SpeechWorkerIn, SpeechWorkerOut } from './protocol';
import workerPath from './worker?modulePath';

const START_TIMEOUT_MS = 30_000;
const TRANSCRIBE_TIMEOUT_MS = 30_000;
/** Without a wake word to listen for, the process stops after this much silence. */
const IDLE_MS = 60_000;
/** Two minutes at 16 kHz. */
const MAX_SAMPLES = 16_000 * 120;

/** Owns the on-device speech process: started on demand, stopped when unused. */
export class SpeechService {
  private child: UtilityProcess | null = null;
  private ready: Promise<SpeechStatus> | null = null;
  private listening = false;
  private restartedAt = 0;
  private seq = 0;
  private readonly waiting = new Map<number, (r: Result<string>) => void>();
  private idleTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly modelDir: string,
    private readonly onWake: (word: string) => void,
  ) {}

  async start(): Promise<Result<SpeechStatus>> {
    this.listening = true;
    this.clearIdle();
    try {
      const status = await this.ensure();
      if (!status.wakeWord) {
        this.listening = false;
        this.scheduleIdle();
        return { ok: false, error: status.detail || 'The wake word engine is not available.' };
      }
      return { ok: true, value: status };
    } catch (error) {
      this.listening = false;
      return { ok: false, error: (error as Error).message };
    }
  }

  stop(): void {
    this.listening = false;
    this.scheduleIdle();
  }

  audio(samples: unknown): void {
    if (!this.listening || !(samples instanceof Float32Array) || samples.length > 16_000) return;
    if (!this.child) {
      // The engine died while listening: bring it back, but not in a tight loop.
      if (Date.now() - this.restartedAt < 10_000) return;
      this.restartedAt = Date.now();
      this.ensure().catch(() => undefined);
      return;
    }
    this.post({ type: 'audio', samples });
  }

  async transcribe(samples: unknown): Promise<Result<string>> {
    if (!(samples instanceof Float32Array) || samples.length === 0)
      return { ok: false, error: 'No audio.' };
    this.clearIdle();
    try {
      const status = await this.ensure();
      if (!status.transcription) return { ok: false, error: status.detail };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
    const id = ++this.seq;
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => finish({ ok: false, error: 'Local transcription took too long.' }),
        TRANSCRIBE_TIMEOUT_MS,
      );
      const finish = (result: Result<string>): void => {
        clearTimeout(timer);
        this.waiting.delete(id);
        this.scheduleIdle();
        resolve(result);
      };
      this.waiting.set(id, finish);
      this.post({ type: 'transcribe', id, samples: samples.subarray(0, MAX_SAMPLES) });
    });
  }

  dispose(): void {
    this.listening = false;
    this.clearIdle();
    this.child?.kill();
    this.child = null;
    this.ready = null;
  }

  private post(message: SpeechWorkerIn): void {
    this.child?.postMessage(message);
  }

  private ensure(): Promise<SpeechStatus> {
    if (this.ready) return this.ready;
    const child = utilityProcess.fork(workerPath, [], { serviceName: 'DOCTOR speech' });
    this.child = child;
    this.ready = new Promise<SpeechStatus>((resolve, reject) => {
      const fail = (message: string): void => {
        clearTimeout(timer);
        reject(new Error(message));
        if (this.child === child) {
          this.child = null;
          this.ready = null;
        }
        child.kill();
      };
      const timer = setTimeout(
        () => fail('The local speech engine did not start.'),
        START_TIMEOUT_MS,
      );
      child.on('message', (message: SpeechWorkerOut) => {
        if (message.type === 'ready') {
          clearTimeout(timer);
          const { wakeWord, transcription, detail } = message;
          resolve({ wakeWord, transcription, detail });
        } else if (message.type === 'wake') {
          if (this.listening) this.onWake(message.word);
        } else if (message.type === 'text') {
          this.waiting.get(message.id)?.(
            message.ok ? { ok: true, value: message.text } : { ok: false, error: message.text },
          );
        } else {
          console.error('[doctor] speech engine failed:', message.detail);
          fail(message.detail);
        }
      });
      child.on('exit', () => {
        fail('The local speech engine stopped.');
        if (this.child === null)
          for (const finish of [...this.waiting.values()])
            finish({ ok: false, error: 'The local speech engine stopped.' });
      });
    });
    this.post({ type: 'init', dir: this.modelDir });
    return this.ready;
  }

  private scheduleIdle(): void {
    this.clearIdle();
    if (this.listening || !this.child) return;
    this.idleTimer = setTimeout(() => {
      if (!this.listening && this.waiting.size === 0) this.dispose();
    }, IDLE_MS);
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }
}
