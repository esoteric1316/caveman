import { describe, expect, it } from 'vitest';
import { confirmsWakeWord, afterWakeWord } from './wakeWords';

describe('confirmsWakeWord', () => {
  it('accepts how the small local model spells the names', () => {
    for (const t of ['doctor', 'hey doctor are you there', 'the factctor'])
      expect(confirmsWakeWord('doctor', t), t).toBe(true);
    for (const t of ['harley open steam', 'parley', 'hurley', 'hary'])
      expect(confirmsWakeWord('harley', t), t).toBe(true);
  });
  it('rejects similar everyday words', () => {
    for (const t of ['a new tractor and a motor', 'the actor', 'director', 'document', ''])
      expect(confirmsWakeWord('doctor', t), t).toBe(false);
    for (const t of ['hardly working', 'particularly', 'in a hurry', 'darling'])
      expect(confirmsWakeWord('harley', t), t).toBe(false);
    expect(confirmsWakeWord('constructor', 'doctor')).toBe(false);
  });
});

describe('afterWakeWord', () => {
  it('keeps only the command', () => {
    expect(afterWakeWord('harley', 'Harley, open Steam please.')).toBe('open Steam please.');
    expect(afterWakeWord('doctor', 'as i said hey doctor what time is it')).toBe('what time is it');
    expect(afterWakeWord('doctor', 'Doctor.')).toBe('');
    expect(afterWakeWord('doctor', 'open steam')).toBe('open steam');
  });
});
