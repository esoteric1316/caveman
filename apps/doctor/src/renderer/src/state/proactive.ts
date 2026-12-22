import type { FaceSample, WatchSample } from '@shared/types';

/**
 * Proactive mode, the local half: notices things for free and decides when it
 * is worth asking the model. No Electron, no timers; the controller feeds it.
 */
export type ProactiveKind =
  'arrival' | 'return' | 'company' | 'left' | 'motion' | 'screen' | 'idle' | 'back' | 'voice';

export interface ProactiveEvent {
  kind: ProactiveKind;
  /** What happened, told to the model. */
  what: string;
  /** Which single picture helps to judge it. */
  frame: 'camera' | 'screen' | null;
}

const minutes = (ms: number): string => {
  const m = Math.round(ms / 60_000);
  return m < 1 ? 'less than a minute' : m === 1 ? 'a minute' : `${m} minutes`;
};

const STEADY_MS = 1500;
const ABSENT_MS = 60_000;
const IDLE_SEC = 10 * 60;
const SCREEN_CHANGE = 0.55;

/** Turns raw samples into notable events. */
export class Observer {
  private seen = false;
  private present = false;
  private presentSince: number | null = null;
  private absentSince: number | null = null;
  private count = 0;
  private countCandidate = { count: 0, since: 0 };
  private size = 0;
  private closeSince: number | null = null;
  private idleReported = false;
  private voiceBlocks: boolean[] = [];

  face(sample: Pick<FaceSample, 'present' | 'count' | 'size'>, now: number): ProactiveEvent | null {
    if (!sample.present) {
      this.presentSince = null;
      this.closeSince = null;
      this.absentSince ??= now;
      if (this.present && now - this.absentSince >= ABSENT_MS) {
        this.present = false;
        this.count = 0;
        return { kind: 'left', what: 'The user has left the camera view.', frame: null };
      }
      return null;
    }

    this.presentSince ??= now;
    if (!this.present) {
      if (now - this.presentSince < STEADY_MS) return null;
      const away = this.absentSince === null ? 0 : now - this.absentSince;
      this.absentSince = null;
      this.present = true;
      this.count = sample.count;
      this.countCandidate = { count: sample.count, since: now };
      this.size = sample.size;
      if (!this.seen) {
        this.seen = true;
        return {
          kind: 'arrival',
          what: 'Someone has just sat down in front of you.',
          frame: 'camera',
        };
      }
      return {
        kind: 'return',
        what: `The user is back after ${minutes(away)} away.`,
        frame: 'camera',
      };
    }
    this.absentSince = null;

    if (sample.count !== this.countCandidate.count)
      this.countCandidate = { count: sample.count, since: now };
    else if (sample.count !== this.count && now - this.countCandidate.since >= STEADY_MS) {
      const more = sample.count > this.count;
      this.count = sample.count;
      if (more)
        return {
          kind: 'company',
          what: `Another person has appeared: ${sample.count} faces are in view now.`,
          frame: 'camera',
        };
    }

    if (sample.size > this.size * 1.6 && this.size > 0) {
      this.closeSince ??= now;
      if (now - this.closeSince >= STEADY_MS) {
        this.size = sample.size;
        this.closeSince = null;
        return {
          kind: 'motion',
          what: 'The user has leaned in very close to you.',
          frame: 'camera',
        };
      }
    } else {
      this.closeSince = null;
      this.size += (sample.size - this.size) * 0.02;
    }
    return null;
  }

  watch(sample: WatchSample): ProactiveEvent | null {
    if (sample.idleSec >= IDLE_SEC) {
      if (this.idleReported) return null;
      this.idleReported = true;
      return {
        kind: 'idle',
        what: `The user has not touched the keyboard or mouse for ${minutes(sample.idleSec * 1000)}.`,
        frame: null,
      };
    }
    if (this.idleReported) {
      this.idleReported = false;
      return {
        kind: 'back',
        what: 'The user is at the keyboard again after a long pause.',
        frame: null,
      };
    }
    if (sample.screenChange !== null && sample.screenChange >= SCREEN_CHANGE)
      return {
        kind: 'screen',
        what: 'The screen has changed a lot: the user opened or switched to something else.',
        frame: 'screen',
      };
    return null;
  }

  /** One flag per 100 ms of microphone: speech needs about a second of it. */
  sound(voice: boolean): ProactiveEvent | null {
    this.voiceBlocks.push(voice);
    if (this.voiceBlocks.length > 25) this.voiceBlocks.shift();
    if (this.voiceBlocks.filter(Boolean).length < 12) return null;
    this.voiceBlocks = [];
    return {
      kind: 'voice',
      what: 'You hear someone speaking nearby, not necessarily to you.',
      frame: null,
    };
  }
}

/** Common events matter less, so they only count for a talkative DOCTOR. */
const NEEDS: Record<ProactiveKind, number> = {
  arrival: 0.05,
  return: 0.05,
  company: 0.05,
  back: 0.2,
  idle: 0.2,
  motion: 0.35,
  voice: 0.4,
  screen: 0.3,
  left: 0.75,
};

/** Rate limit: how often the model may be asked at all, by talkativeness (0..1). */
export class ProactiveGate {
  private asked: number[] = [];
  private blockedUntil = 0;

  static gapMs(talkativeness: number): number {
    // 20 minutes between questions when reserved, 90 seconds when chatty.
    return Math.round(20 * 60_000 * (90 / 1200) ** talkativeness);
  }

  static perHour(talkativeness: number): number {
    return Math.max(1, Math.round(2 + talkativeness * 16));
  }

  allow(event: ProactiveEvent, talkativeness: number, now: number): boolean {
    if (talkativeness <= 0 || talkativeness < NEEDS[event.kind]) return false;
    if (now < this.blockedUntil) return false;
    this.asked = this.asked.filter((t) => now - t < 60 * 60_000);
    const last = this.asked[this.asked.length - 1];
    if (last !== undefined && now - last < ProactiveGate.gapMs(talkativeness)) return false;
    return this.asked.length < ProactiveGate.perHour(talkativeness);
  }

  /** Counts a question to the model, whatever it answers. */
  spend(now: number): void {
    this.asked.push(now);
  }

  /** After a provider error: leave the API alone for a while. */
  backOff(now: number, ms = 10 * 60_000): void {
    this.blockedUntil = now + ms;
  }
}

export const talkativenessLabel = (t: number): string =>
  t <= 0
    ? 'silent'
    : t < 0.3
      ? 'reserved'
      : t < 0.6
        ? 'measured'
        : t < 0.85
          ? 'talkative'
          : 'chatty';

/** The question the model gets. It may decline by answering [silent]. */
export function proactivePrompt(event: ProactiveEvent, talkativeness: number, now: Date): string {
  return `[A note from your own senses. The user did not write this and cannot see it.]
What you noticed: ${event.what}
Local time: ${now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}. Your talkativeness is set to "${talkativenessLabel(talkativeness)}".
Should you say something to the user right now, unprompted? Stay quiet unless a remark is genuinely apt, useful or amusing, and do not repeat earlier remarks. Do not claim to have seen anything that is not in this note${event.frame ? ' or the attached picture' : ''}.
To stay quiet, answer exactly: [silent]
Otherwise answer only with your line: an emotion tag, then one or two short sentences in character.`;
}

/** The model's line, or null when it chose to stay quiet. */
export function parseProactiveReply(text: string): string | null {
  const line = text.trim();
  return !line || /^\W*silent\W*$/i.test(line) || /\[\s*silent\s*\]/i.test(line) ? null : line;
}
