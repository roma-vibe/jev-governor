import { describe, expect, it } from 'vitest';

import { checkpointDue, newCheckpoint, noteOwnerMessage, noteSpawn, ownerAway, saysAway, takeCheckpoint, type CheckpointConfig } from '../hooks/lib/checkpoint.ts';
import { DEFAULT_CONFIG, resolveConfig } from '../hooks/lib/config.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const cfg: CheckpointConfig = { enabled: true, afterMinutes: 60, afterSpawns: 20, repeatMinutes: 180, spawnQuietMinutes: 15, awayHours: 12 };

function spawn(s: ReturnType<typeof newCheckpoint>, n: number): void {
  for (let i = 0; i < n; i++) noteSpawn(s);
}

describe('checkpoint', () => {
  it('is not due before 60 minutes and before 20 launches', () => {
    const s = newCheckpoint(0);
    spawn(s, 19);
    expect(checkpointDue(s, 59 * MIN, cfg)).toBe(false);
    expect(takeCheckpoint(s, 59 * MIN, cfg)).toBeUndefined();
  });

  it('is due at 60 minutes of wall time since the owner last wrote', () => {
    const s = newCheckpoint(0);
    noteOwnerMessage(s, 10 * MIN, 'Сделай лендинг');
    expect(checkpointDue(s, 69 * MIN, cfg)).toBe(false);
    const note = takeCheckpoint(s, 70 * MIN, cfg);
    expect(note).toContain('<checkpoint-note>');
    expect(note).toContain('60 minutes');
    expect(note).toContain('ask whether this is the direction he wants');
  });

  it('is due at 20 subagent launches once 15 minutes have passed since the owner wrote', () => {
    const s = newCheckpoint(0);
    noteOwnerMessage(s, 0, 'запусти агентов');
    spawn(s, 30);
    // The fan-out he just ordered: no note in the first 15 minutes.
    expect(takeCheckpoint(s, 3 * MIN, cfg)).toBeUndefined();
    expect(takeCheckpoint(s, 14 * MIN, cfg)).toBeUndefined();
    expect(takeCheckpoint(s, 15 * MIN, cfg)).toContain('30 subagent launches');
  });

  it('after the first note repeats only by the clock, 3 hours apart', () => {
    const s = newCheckpoint(0);
    expect(takeCheckpoint(s, 61 * MIN, cfg)).toBeDefined();
    spawn(s, 50);
    expect(takeCheckpoint(s, 62 * MIN, cfg)).toBeUndefined();
    expect(takeCheckpoint(s, 120 * MIN, cfg)).toBeUndefined();
    expect(takeCheckpoint(s, 61 * MIN + 179 * MIN, cfg)).toBeUndefined();
    const second = takeCheckpoint(s, 61 * MIN + 180 * MIN, cfg);
    expect(second).toContain('4 hours');
    expect(second).toContain('50 subagent launches');
    expect(s.notes).toBe(2);
  });

  it('gives no repeats with repeatMinutes 0', () => {
    const s = newCheckpoint(0);
    expect(takeCheckpoint(s, 61 * MIN, { ...cfg, repeatMinutes: 0 })).toBeDefined();
    expect(takeCheckpoint(s, 48 * HOUR, { ...cfg, repeatMinutes: 0 })).toBeUndefined();
  });

  it('starts over when the owner writes, launches and repeats included', () => {
    const s = newCheckpoint(0);
    spawn(s, 19);
    expect(takeCheckpoint(s, 61 * MIN, cfg)).toBeDefined();
    noteOwnerMessage(s, 70 * MIN, 'ок, дальше');
    noteSpawn(s);
    expect(checkpointDue(s, 100 * MIN, cfg)).toBe(false);
    expect(checkpointDue(s, 130 * MIN, cfg)).toBe(true);
  });

  it('is never due when off, and a 0 limit switches only that limit off', () => {
    const s = newCheckpoint(0);
    spawn(s, 20);
    expect(checkpointDue(s, 999 * MIN, { ...cfg, enabled: false })).toBe(false);
    expect(checkpointDue(s, 16 * MIN, { ...cfg, afterSpawns: 0 })).toBe(false);
    expect(checkpointDue(s, 999 * MIN, { ...cfg, afterMinutes: 0, afterSpawns: 0 })).toBe(false);
    expect(checkpointDue(s, 16 * MIN, { ...cfg, afterMinutes: 0 })).toBe(true);
    expect(checkpointDue(s, 1 * MIN, { ...cfg, afterMinutes: 0, spawnQuietMinutes: 0 })).toBe(true);
  });

  it('words long gaps in hours', () => {
    const s = newCheckpoint(0);
    expect(takeCheckpoint(s, 6 * HOUR, cfg)).toContain('6 hours');
  });
});

describe('checkpoint while the owner is away', () => {
  const away = [
    'мне нужно отойти, я тебе доверяю, начинай без меня',
    'Я спать. Делай все сам и меня не спрашивай ничего',
    'Иду спать, утром посмотрю',
    "I'm away for a few hours, don't ask me anything",
    'going to sleep now',
  ];
  const present = ['Сделай лендинг на React', 'Проверь, что всё работает', 'Обучение нам не нужно!', 'Не спеши, проверь всё', 'Рассписание', 'a sleepy cat'];

  it('reads the away words, and not other words', () => {
    for (const t of away) expect(saysAway(t), t).toBe(true);
    for (const t of present) expect(saysAway(t), t).toBe(false);
  });

  it('switches the note to a hand-over that does not wait for him, for 12 hours', () => {
    const s = newCheckpoint(0);
    noteOwnerMessage(s, 0, 'Я спать… меня не спрашивай ничего');
    expect(ownerAway(s, HOUR, cfg)).toBe(true);
    const first = takeCheckpoint(s, 61 * MIN, cfg);
    expect(first).toContain('he said he is away: do not wait for an answer');
    expect(first).toContain('hand-over note');
    expect(first).toContain('Keep to the scope he agreed');
    expect(first).not.toContain('Go on only after he answers');
    expect(takeCheckpoint(s, 61 * MIN + 3 * HOUR, cfg)).toContain('he said he is away');
    // Past the away window the usual note comes back.
    expect(ownerAway(s, 12 * HOUR, cfg)).toBe(false);
    expect(takeCheckpoint(s, 61 * MIN + 12 * HOUR, cfg)).toContain('Go on only after he answers');
  });

  it('ends when he writes again without saying so, or when awayHours is 0', () => {
    const s = newCheckpoint(0);
    noteOwnerMessage(s, 0, 'мне нужно отойти');
    expect(ownerAway(s, MIN, { ...cfg, awayHours: 0 })).toBe(false);
    noteOwnerMessage(s, 30 * MIN, 'Я вернулся, покажи что есть');
    expect(ownerAway(s, 31 * MIN, cfg)).toBe(false);
    expect(takeCheckpoint(s, 91 * MIN, cfg)).toContain('Go on only after he answers');
  });
});

describe('checkpoint, ownerRules and claimVerify config', () => {
  it('defaults: 60 minutes, 20 launches, repeats 3 h apart, 15 quiet minutes, 12 away hours; rules 5 lines, 600 characters, 6 h, 8 messages', () => {
    expect(DEFAULT_CONFIG.checkpoint).toEqual({ enabled: true, afterMinutes: 60, afterSpawns: 20, repeatMinutes: 180, spawnQuietMinutes: 15, awayHours: 12 });
    expect(DEFAULT_CONFIG.ownerRules).toEqual({ enabled: true, maxLines: 5, maxChars: 600, maxAgeHours: 6, maxMessages: 8 });
    expect(DEFAULT_CONFIG.claimVerify).toEqual({ enabled: true });
  });

  it('reads the keys and keeps the defaults for junk', () => {
    const c = resolveConfig({
      checkpoint: { afterMinutes: 30, afterSpawns: 'x', repeatMinutes: 0, spawnQuietMinutes: 5, awayHours: 'long' },
      ownerRules: { maxLines: 2, maxAgeHours: 0, maxMessages: 3 },
      claimVerify: { enabled: false },
    });
    expect(c.checkpoint).toEqual({ enabled: true, afterMinutes: 30, afterSpawns: 20, repeatMinutes: 0, spawnQuietMinutes: 5, awayHours: 12 });
    expect(c.ownerRules).toEqual({ enabled: true, maxLines: 2, maxChars: 600, maxAgeHours: 0, maxMessages: 3 });
    expect(c.claimVerify.enabled).toBe(false);
  });
});
