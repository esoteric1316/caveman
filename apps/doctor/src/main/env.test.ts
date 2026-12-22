import { describe, expect, it, vi } from 'vitest';
import { parseDotEnv } from './env';
import { changedShare } from './watcher';

vi.mock('electron', () => ({ desktopCapturer: {}, powerMonitor: {} }));

describe('parseDotEnv', () => {
  it('reads keys the way people paste them', () => {
    const text = [
      '\uFEFFGEMINI_API_KEY=abc123',
      'export DEEPSEEK_API_KEY = "sk-1#2" # mine',
      "QUOTED='a b'",
      '# COMMENTED=1',
      'EMPTY= # paste the key here',
      'TRAILING=value # note',
      'not a line',
    ].join('\r\n');
    expect(parseDotEnv(text)).toEqual({
      GEMINI_API_KEY: 'abc123',
      DEEPSEEK_API_KEY: 'sk-1#2',
      QUOTED: 'a b',
      EMPTY: '',
      TRAILING: 'value',
    });
  });
});

describe('changedShare', () => {
  const picture = (...grays: number[]): Uint8Array =>
    Uint8Array.from(grays.flatMap((g) => [g, g, g, 255]));

  it('counts the cells that clearly changed', () => {
    expect(changedShare(picture(10, 10, 10, 10), picture(10, 10, 12, 10))).toBe(0);
    expect(changedShare(picture(10, 10, 10, 10), picture(200, 200, 10, 10))).toBe(0.5);
    expect(changedShare(picture(10), picture(10, 10))).toBe(1);
  });
});
