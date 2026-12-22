import { describe, expect, it } from 'vitest';
import { Endpointer, VoiceActivity, encodeWav } from '../audio/Ears';
import { Observer, ProactiveGate, parseProactiveReply, type ProactiveEvent } from './proactive';

const event = (kind: ProactiveEvent['kind']): ProactiveEvent => ({ kind, what: '', frame: null });
const MIN = 60_000;

describe('Observer', () => {
  const face = (count = 1, size = 0.2) => ({ present: true, count, size });
  const none = { present: false, count: 0, size: 0 };

  it('notices arrival, absence, return and company once each', () => {
    const o = new Observer();
    const kinds: string[] = [];
    const run = (from: number, to: number, s: typeof none): void => {
      for (let t = from; t < to; t += 200) {
        const e = o.face(s, t);
        if (e) kinds.push(e.kind);
      }
    };
    run(0, 5_000, face());
    run(5_000, 8_000, none); // a short look away is nothing
    run(8_000, 12_000, face());
    run(12_000, 5 * MIN, none);
    run(5 * MIN, 5 * MIN + 4_000, face());
    run(5 * MIN + 4_000, 5 * MIN + 8_000, face(2));
    run(5 * MIN + 8_000, 5 * MIN + 12_000, face(2, 0.5));
    expect(kinds).toEqual(['arrival', 'left', 'return', 'company', 'motion']);
  });

  it('notices screen changes, long idleness and the end of it', () => {
    const o = new Observer();
    expect(o.watch({ screenChange: 0.1, idleSec: 1 })).toBeNull();
    expect(o.watch({ screenChange: 0.9, idleSec: 1 })?.kind).toBe('screen');
    expect(o.watch({ screenChange: null, idleSec: 700 })?.kind).toBe('idle');
    expect(o.watch({ screenChange: null, idleSec: 703 })).toBeNull();
    expect(o.watch({ screenChange: null, idleSec: 0 })?.kind).toBe('back');
  });

  it('needs sustained speech, not a knock', () => {
    const o = new Observer();
    expect([true, true, false, true].map((v) => o.sound(v))).toEqual([null, null, null, null]);
    const many = Array.from({ length: 12 }, () => o.sound(true)?.kind);
    expect(many.filter(Boolean)).toEqual(['voice']);
  });
});

describe('ProactiveGate', () => {
  it('never asks when silent and limits the rate otherwise', () => {
    const g = new ProactiveGate();
    expect(g.allow(event('arrival'), 0, 0)).toBe(false);
    expect(g.allow(event('screen'), 0.1, 0)).toBe(false);
    expect(g.allow(event('screen'), 1, 0)).toBe(true);
    let asked = 0;
    for (let t = 0; t < 60 * MIN; t += 1000)
      if (g.allow(event('screen'), 1, t)) {
        g.spend(t);
        asked++;
      }
    expect(asked).toBe(ProactiveGate.perHour(1));
    expect(ProactiveGate.gapMs(0)).toBe(20 * MIN);
    expect(ProactiveGate.gapMs(1)).toBe(90_000);
  });

  it('backs off after an error', () => {
    const g = new ProactiveGate();
    g.backOff(0);
    expect(g.allow(event('arrival'), 1, 9 * MIN)).toBe(false);
    expect(g.allow(event('arrival'), 1, 11 * MIN)).toBe(true);
  });

  it('understands a declined turn', () => {
    expect(parseProactiveReply('[silent]')).toBeNull();
    expect(parseProactiveReply(' Silent. ')).toBeNull();
    expect(parseProactiveReply('You are back.')).toBe('You are back.');
  });
});

describe('hearing', () => {
  const block = (amp: number): Float32Array =>
    Float32Array.from({ length: 1600 }, (_, i) => Math.sin(i / 5) * amp);

  it('separates speech from background noise', () => {
    const v = new VoiceActivity();
    for (let i = 0; i < 20; i++) v.push(block(0.004));
    expect(v.push(block(0.004))).toBe(false);
    expect(v.push(block(0.1))).toBe(true);
    // Steady noise becomes background.
    let last = true;
    for (let i = 0; i < 1500; i++) last = v.push(block(0.05));
    expect(last).toBe(false);
  });

  it('ends an utterance after a pause, or gives up on silence', () => {
    const e = new Endpointer();
    const flags = [...Array<boolean>(10).fill(true), ...Array<boolean>(20).fill(false)];
    expect(flags.map((f) => e.push(f)).indexOf('done')).toBe(23);
    const quiet = new Endpointer();
    const verdicts = Array.from({ length: 70 }, () => quiet.push(false));
    expect(verdicts.at(-1)).toBe('nothing');
    expect(verdicts.indexOf('check')).toBe(11);
    expect(verdicts.filter((v) => v === 'check')).toHaveLength(1);
  });

  it('writes a valid WAV header', async () => {
    const wav = encodeWav(new Float32Array([0, 1, -1]));
    expect(wav.size).toBe(50);
    expect(wav.type).toBe('audio/wav');
  });
});
