import type { SpeechResult } from '../ai/types';

export interface PlaybackHandlers {
  onWord: (index: number) => void;
}

/**
 * Plays one utterance and reports word boundaries in sync with it. With audio
 * the AudioContext clock drives the words; without audio (mock or silent
 * voice) the timings run on the performance clock.
 */
export class SpeechPlayer {
  private ctx: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private raf = 0;
  private timer: number | null = null;
  private cancelCurrent: (() => void) | null = null;

  async play(
    speech: SpeechResult,
    handlers: PlaybackHandlers,
    signal?: AbortSignal,
  ): Promise<void> {
    this.stop();
    if (signal?.aborted) return;

    let clock: () => number;
    let duration = speech.durationMs;
    let source: AudioBufferSourceNode | null = null;

    if (speech.audio && speech.audio.byteLength > 0) {
      try {
        const ctx = (this.ctx ??= new AudioContext());
        if (ctx.state === 'suspended') await ctx.resume();
        const buffer = await ctx.decodeAudioData(speech.audio.slice(0));
        if (signal?.aborted) return;
        source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        const startAt = ctx.currentTime + 0.03;
        source.start(startAt);
        this.source = source;
        duration = Math.max(duration, buffer.duration * 1000);
        clock = () => (ctx.currentTime - startAt) * 1000;
      } catch (error) {
        console.warn('[doctor] could not play speech audio; continuing silently', error);
        const t0 = performance.now();
        clock = () => performance.now() - t0;
      }
    } else {
      const t0 = performance.now();
      clock = () => performance.now() - t0;
    }

    await new Promise<void>((resolve) => {
      let next = 0;
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        cancelAnimationFrame(this.raf);
        if (this.timer !== null) clearTimeout(this.timer);
        this.raf = 0;
        this.timer = null;
        signal?.removeEventListener('abort', finish);
        this.cancelCurrent = null;
        resolve();
      };
      this.cancelCurrent = finish;
      signal?.addEventListener('abort', finish, { once: true });

      const step = (): void => {
        if (done) return;
        const now = clock();
        while (next < speech.words.length && speech.words[next]!.startMs <= now) {
          handlers.onWord(next);
          next++;
        }
        if (now >= duration + 150 && next >= speech.words.length) {
          finish();
          return;
        }
        // rAF stops when the window is hidden; a timer keeps speech moving then.
        if (document.hidden) this.timer = window.setTimeout(step, 50);
        else this.raf = requestAnimationFrame(step);
      };
      step();
    });

    if (this.source === source) this.stopSource();
  }

  stop(): void {
    this.stopSource();
    this.cancelCurrent?.();
  }

  private stopSource(): void {
    if (this.source) {
      try {
        this.source.stop();
      } catch {
        /* not started */
      }
      this.source.disconnect();
      this.source = null;
    }
  }

  dispose(): void {
    this.stop();
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
  }
}
