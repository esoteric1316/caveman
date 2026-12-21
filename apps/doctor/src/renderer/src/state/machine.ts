import type { AssistantState } from '@shared/types';

/**
 * The central state machine. Every visual (eye, subtitles, status) derives from
 * its state; only the AssistantController dispatches events into it.
 */
export type ErrorReason = 'error' | 'offline';

export type MachineEvent =
  | { type: 'LISTEN_START' }
  | { type: 'LISTEN_END' }
  | { type: 'ATTEND' }
  | { type: 'SUBMIT' }
  | { type: 'SPEAK_START' }
  | { type: 'SPEAK_END' }
  | { type: 'CANCEL' }
  | { type: 'FAIL'; reason: ErrorReason; message: string }
  | { type: 'RECOVER' };

export interface MachineState {
  status: AssistantState;
  /** ms timestamp of the last status change. */
  since: number;
  error: { reason: ErrorReason; message: string } | null;
}

type Table = {
  [S in AssistantState]: Partial<Record<MachineEvent['type'], AssistantState>>;
};

const TABLE: Table = {
  idle: {
    LISTEN_START: 'listening',
    ATTEND: 'listening',
    SUBMIT: 'thinking',
    SPEAK_START: 'speaking',
    FAIL: 'error',
  },
  listening: {
    LISTEN_END: 'idle',
    CANCEL: 'idle',
    ATTEND: 'listening',
    SUBMIT: 'thinking',
    SPEAK_START: 'speaking',
    FAIL: 'error',
  },
  thinking: {
    SPEAK_START: 'speaking',
    SPEAK_END: 'idle',
    CANCEL: 'idle',
    LISTEN_START: 'listening',
    SUBMIT: 'thinking',
    FAIL: 'error',
  },
  speaking: {
    SPEAK_END: 'idle',
    CANCEL: 'idle',
    LISTEN_START: 'listening',
    SUBMIT: 'thinking',
    SPEAK_START: 'speaking',
    FAIL: 'error',
  },
  error: {
    RECOVER: 'idle',
    CANCEL: 'idle',
    LISTEN_START: 'listening',
    SUBMIT: 'thinking',
    ATTEND: 'listening',
    FAIL: 'error',
  },
};

export const initialMachineState = (now = 0): MachineState => ({
  status: 'idle',
  since: now,
  error: null,
});

export function canTransition(status: AssistantState, event: MachineEvent['type']): boolean {
  return TABLE[status][event] !== undefined;
}

/** Pure transition. Invalid events return the same object (no change, no re-render). */
export function transition(state: MachineState, event: MachineEvent, now: number): MachineState {
  const next = TABLE[state.status][event.type];
  if (next === undefined) return state;
  const error = event.type === 'FAIL' ? { reason: event.reason, message: event.message } : null;
  if (next === state.status && next !== 'error') return state;
  return { status: next, since: next === state.status ? state.since : now, error };
}
