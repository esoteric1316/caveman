import { describe, expect, it } from 'vitest';
import { canTransition, initialMachineState, transition, type MachineEvent } from './machine';

const run = (events: MachineEvent[]) =>
  events.reduce((s, e, i) => transition(s, e, i + 1), initialMachineState(0));

describe('state machine', () => {
  it('starts idle with no error', () => {
    expect(initialMachineState(5)).toEqual({ status: 'idle', since: 5, error: null });
  });

  it('runs the full conversation cycle', () => {
    let s = initialMachineState(0);
    s = transition(s, { type: 'LISTEN_START' }, 1);
    expect(s.status).toBe('listening');
    s = transition(s, { type: 'SUBMIT' }, 2);
    expect(s.status).toBe('thinking');
    s = transition(s, { type: 'SPEAK_START' }, 3);
    expect(s.status).toBe('speaking');
    s = transition(s, { type: 'SPEAK_END' }, 4);
    expect(s).toEqual({ status: 'idle', since: 4, error: null });
  });

  it('ignores invalid events without creating a new object', () => {
    const s = initialMachineState(0);
    expect(transition(s, { type: 'SPEAK_END' }, 1)).toBe(s);
    expect(transition(s, { type: 'RECOVER' }, 1)).toBe(s);
    expect(transition(s, { type: 'LISTEN_END' }, 1)).toBe(s);
  });

  it('keeps the same object for a self transition', () => {
    const listening = run([{ type: 'LISTEN_START' }]);
    expect(transition(listening, { type: 'ATTEND' }, 9)).toBe(listening);
  });

  it('enters error from any state and records the reason', () => {
    for (const prefix of [
      [],
      [{ type: 'LISTEN_START' }],
      [{ type: 'SUBMIT' }],
      [{ type: 'SUBMIT' }, { type: 'SPEAK_START' }],
    ] as MachineEvent[][]) {
      const s = run([...prefix, { type: 'FAIL', reason: 'offline', message: 'no network' }]);
      expect(s.status).toBe('error');
      expect(s.error).toEqual({ reason: 'offline', message: 'no network' });
    }
  });

  it('updates the error message on a repeated failure', () => {
    const s = run([
      { type: 'FAIL', reason: 'error', message: 'a' },
      { type: 'FAIL', reason: 'offline', message: 'b' },
    ]);
    expect(s.error).toEqual({ reason: 'offline', message: 'b' });
  });

  it('recovers from error and clears it', () => {
    const s = run([{ type: 'FAIL', reason: 'error', message: 'x' }, { type: 'RECOVER' }]);
    expect(s.status).toBe('idle');
    expect(s.error).toBeNull();
  });

  it('allows retrying directly from error', () => {
    expect(run([{ type: 'FAIL', reason: 'error', message: 'x' }, { type: 'SUBMIT' }]).status).toBe(
      'thinking',
    );
  });

  it('supports barge-in while speaking', () => {
    const s = run([{ type: 'SUBMIT' }, { type: 'SPEAK_START' }, { type: 'LISTEN_START' }]);
    expect(s.status).toBe('listening');
  });

  it('supports unprompted messages: attend, then speak', () => {
    const s = run([{ type: 'ATTEND' }]);
    expect(s.status).toBe('listening');
    expect(transition(s, { type: 'SPEAK_START' }, 5).status).toBe('speaking');
  });

  it('cancels back to idle', () => {
    expect(run([{ type: 'SUBMIT' }, { type: 'CANCEL' }]).status).toBe('idle');
    expect(run([{ type: 'SUBMIT' }, { type: 'SPEAK_START' }, { type: 'CANCEL' }]).status).toBe(
      'idle',
    );
  });

  it('only updates "since" when the status changes', () => {
    const s = run([{ type: 'SUBMIT' }, { type: 'SPEAK_START' }]);
    const again = transition(s, { type: 'SPEAK_START' }, 99);
    expect(again.since).toBe(s.since);
  });

  it('exposes canTransition', () => {
    expect(canTransition('idle', 'SUBMIT')).toBe(true);
    expect(canTransition('idle', 'SPEAK_END')).toBe(false);
    expect(canTransition('error', 'RECOVER')).toBe(true);
  });
});
