import { describe, expect, it } from 'vitest';

import {
  DEFAULT_LOOP_SETTINGS,
  newLoopState,
  noteCall,
  type LoopCall,
  type LoopSettings,
  type LoopState,
  type LoopVerdict,
} from '../hooks/lib/loopguard.ts';

const read = (file: string, extra: Record<string, unknown> = {}): LoopCall => ({ tool: 'Read', input: { file_path: file, ...extra } });
const grep = (pattern: string): LoopCall => ({ tool: 'Grep', input: { pattern } });
const bash = (command: string, output = '', isError = false): LoopCall => ({ tool: 'Bash', input: { command }, output, isError });
const edit: LoopCall = { tool: 'Edit', input: { file_path: '/a.ts', old_string: 'x', new_string: 'y' } };

/** Feeds the calls one by one; returns the verdict (or undefined) of each. */
function feed(
  calls: LoopCall[],
  settings?: LoopSettings,
  from: LoopState = newLoopState(),
): { verdicts: (LoopVerdict | undefined)[]; state: LoopState } {
  let state = from;
  const verdicts: (LoopVerdict | undefined)[] = [];
  for (const call of calls) {
    const r = noteCall(state, call, settings);
    state = r.state;
    verdicts.push(r.verdict);
  }
  return { verdicts, state };
}

const kinds = (vs: (LoopVerdict | undefined)[]): (string | undefined)[] => vs.map((v) => v?.kind);

describe('defaults', () => {
  it('has the documented default settings', () => {
    expect(DEFAULT_LOOP_SETTINGS).toEqual({ repeatAt: 3, testsAt: 2, window: 8, cycleAt: 4, cooldown: 5 });
  });

  it('starts with an empty, JSON-serialisable state', () => {
    const s = newLoopState();
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });
});

describe('repeat', () => {
  it('fires on the 3rd identical call in a row, not before', () => {
    const { verdicts } = feed([read('/a.ts'), read('/a.ts'), read('/a.ts')]);
    expect(kinds(verdicts)).toEqual([undefined, undefined, 'repeat']);
    expect(verdicts[2]?.count).toBe(3);
    expect(verdicts[2]?.key).toBe('Read:/a.ts');
  });

  it('is reset by a different key in between', () => {
    const settings = { ...DEFAULT_LOOP_SETTINGS, cycleAt: 99 };
    const { verdicts } = feed([read('/a.ts'), read('/a.ts'), read('/b.ts'), read('/a.ts'), read('/a.ts')], settings);
    expect(kinds(verdicts)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it('works for Grep, with the pattern and path as key', () => {
    const { verdicts } = feed([grep('foo'), grep('foo'), grep('foo')]);
    expect(verdicts[2]?.kind).toBe('repeat');
    expect(verdicts[2]?.key).toContain('Grep:foo');
  });

  it('works for Bash commands that are not test runs, ignoring whitespace differences', () => {
    const { verdicts } = feed([bash('git  status'), bash('git status'), bash(' git status ')]);
    expect(verdicts[2]?.kind).toBe('repeat');
  });

  it('respects a custom repeatAt', () => {
    const settings = { ...DEFAULT_LOOP_SETTINGS, repeatAt: 5, cycleAt: 99 };
    const { verdicts } = feed(
      Array.from({ length: 5 }, () => read('/a.ts')),
      settings,
    );
    expect(kinds(verdicts)).toEqual([undefined, undefined, undefined, undefined, 'repeat']);
    expect(verdicts[4]?.count).toBe(5);
  });

  it('ignores calls without a key: they neither reset nor count', () => {
    const todo: LoopCall = { tool: 'TodoWrite', input: { todos: [] } };
    const agent: LoopCall = { tool: 'Agent', input: { prompt: 'x' } };
    const { verdicts } = feed([read('/a.ts'), todo, read('/a.ts'), agent, read('/a.ts')]);
    expect(kinds(verdicts)).toEqual([undefined, undefined, undefined, undefined, 'repeat']);
  });

  it('ignored calls return an equal state', () => {
    const { state } = feed([read('/a.ts')]);
    const r = noteCall(state, { tool: 'TodoWrite', input: {} });
    expect(r.state).toEqual(state);
    expect(r.verdict).toBeUndefined();
  });

  it('is reset by an edit tool', () => {
    for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) {
      const { verdicts } = feed([read('/a.ts'), read('/a.ts'), { tool, input: { file_path: '/b.ts' } }, read('/a.ts')]);
      expect(kinds(verdicts), tool).toEqual([undefined, undefined, undefined, undefined]);
    }
  });

  it('an edit does not make the next two reads a verdict either: the run starts from 1', () => {
    const settings = { ...DEFAULT_LOOP_SETTINGS, cycleAt: 99 };
    const { verdicts } = feed([read('/a.ts'), read('/a.ts'), edit, read('/a.ts'), read('/a.ts'), read('/a.ts')], settings);
    expect(kinds(verdicts)).toEqual([undefined, undefined, undefined, undefined, undefined, 'repeat']);
    expect(verdicts[5]?.count).toBe(3);
  });
});

describe('Read offset and limit', () => {
  it('different offsets are different calls', () => {
    const { verdicts } = feed([read('/a.ts', { offset: 0 }), read('/a.ts', { offset: 100 }), read('/a.ts', { offset: 200 })]);
    expect(kinds(verdicts)).toEqual([undefined, undefined, undefined]);
  });

  it('different limits are different calls', () => {
    const { verdicts } = feed([read('/a.ts', { limit: 50 }), read('/a.ts', { limit: 60 }), read('/a.ts', { limit: 70 })]);
    expect(kinds(verdicts)).toEqual([undefined, undefined, undefined]);
  });

  it('the same offset and limit repeat, with @offset:limit in the key', () => {
    const { verdicts } = feed([
      read('/a.ts', { offset: 10, limit: 20 }),
      read('/a.ts', { offset: 10, limit: 20 }),
      read('/a.ts', { offset: 10, limit: 20 }),
    ]);
    expect(verdicts[2]?.kind).toBe('repeat');
    expect(verdicts[2]?.key).toBe('Read:/a.ts@10:20');
  });

  it('a Read with an offset differs from one without', () => {
    const { verdicts } = feed([read('/a.ts'), read('/a.ts', { offset: 5 }), read('/a.ts')]);
    expect(kinds(verdicts)).toEqual([undefined, undefined, undefined]);
  });

  it('a plain Read keeps the plain key', () => {
    const { verdicts } = feed([read('/a.ts'), read('/a.ts'), read('/a.ts')]);
    expect(verdicts[2]?.key).toBe('Read:/a.ts');
  });
});

describe('tests-no-edit', () => {
  it('fires on the 2nd identical run with the same outcome and no edit', () => {
    const { verdicts } = feed([bash('npm test', 'FAIL a.test.ts\n1 failed', true), bash('npm test', 'FAIL a.test.ts\n1 failed', true)]);
    expect(kinds(verdicts)).toEqual([undefined, 'tests-no-edit']);
    expect(verdicts[1]?.count).toBe(2);
    expect(verdicts[1]?.key).toBe('Bash:npm test');
  });

  it('is reset by an edit between the runs', () => {
    const { verdicts } = feed([bash('npm test', 'FAIL x', true), edit, bash('npm test', 'FAIL x', true)]);
    expect(kinds(verdicts)).toEqual([undefined, undefined, undefined]);
  });

  it('a Write between the runs resets it as well', () => {
    const { verdicts } = feed([
      bash('cargo test', 'boom', true),
      { tool: 'Write', input: { file_path: '/n.rs', content: '' } },
      bash('cargo test', 'boom', true),
    ]);
    expect(kinds(verdicts)).toEqual([undefined, undefined, undefined]);
  });

  it('a different outcome starts the count over', () => {
    const { verdicts } = feed([bash('npm test', 'FAIL a', true), bash('npm test', 'FAIL b', true), bash('npm test', 'FAIL b', true)]);
    expect(kinds(verdicts)).toEqual([undefined, undefined, 'tests-no-edit']);
  });

  it('the isError flag is part of the fingerprint', () => {
    const { verdicts } = feed([bash('npm test', 'done', true), bash('npm test', 'done', false)]);
    expect(kinds(verdicts)).toEqual([undefined, undefined]);
  });

  it('a different test command starts the count over', () => {
    const { verdicts } = feed([bash('npm test', 'same'), bash('cargo test', 'same'), bash('npm run build', 'same')]);
    expect(kinds(verdicts)).toEqual([undefined, undefined, undefined]);
  });

  it('digits do not change the fingerprint (timings, counts)', () => {
    const { verdicts } = feed([
      bash('npm test', 'Tests 3 failed, finished in 1.23s\nFAIL a.test.ts:41', true),
      bash('npm test', 'Tests 3 failed, finished in 4.87s\nFAIL a.test.ts:97', true),
    ]);
    expect(verdicts[1]?.kind).toBe('tests-no-edit');
  });

  it('letters still change the fingerprint', () => {
    const { verdicts } = feed([bash('npm test', 'FAIL a.test.ts', true), bash('npm test', 'FAIL b.test.ts', true)]);
    expect(kinds(verdicts)).toEqual([undefined, undefined]);
  });

  it('a missing output is the same as an empty one', () => {
    const { verdicts } = feed([{ tool: 'Bash', input: { command: 'npm test' } }, bash('npm test', '')]);
    expect(verdicts[1]?.kind).toBe('tests-no-edit');
  });

  it('a non-test Bash call between the runs does not reset the counter', () => {
    const { verdicts } = feed([bash('npm test', 'FAIL', true), bash('git diff'), bash('npm test', 'FAIL', true)]);
    expect(kinds(verdicts)).toEqual([undefined, undefined, 'tests-no-edit']);
  });

  it('a Read between the runs does not reset the counter', () => {
    const { verdicts } = feed([bash('npm test', 'FAIL', true), read('/a.ts'), bash('npm test', 'FAIL', true)]);
    expect(kinds(verdicts)).toEqual([undefined, undefined, 'tests-no-edit']);
  });

  it('respects a custom testsAt', () => {
    const settings = { ...DEFAULT_LOOP_SETTINGS, testsAt: 3, repeatAt: 9, cycleAt: 9 };
    const { verdicts } = feed([bash('npm test', 'x'), bash('npm test', 'x'), bash('npm test', 'x')], settings);
    expect(kinds(verdicts)).toEqual([undefined, undefined, 'tests-no-edit']);
    expect(verdicts[2]?.count).toBe(3);
  });

  it('wins over repeat when both apply (repeatAt 2, testsAt 2)', () => {
    const settings = { ...DEFAULT_LOOP_SETTINGS, repeatAt: 2 };
    const { verdicts } = feed([bash('npm test', 'x'), bash('npm test', 'x')], settings);
    expect(verdicts[1]?.kind).toBe('tests-no-edit');
  });

  it('with different outcomes the same command falls back to repeat at the 3rd run', () => {
    const { verdicts } = feed([bash('npm test', 'a'), bash('npm test', 'b'), bash('npm test', 'c')]);
    expect(kinds(verdicts)).toEqual([undefined, undefined, 'repeat']);
  });

  it('wins over cycle when both apply', () => {
    const settings = { ...DEFAULT_LOOP_SETTINGS, cycleAt: 2, repeatAt: 9 };
    const { verdicts } = feed([bash('npm test', 'x'), read('/a.ts'), bash('npm test', 'x')], settings);
    expect(verdicts[2]?.kind).toBe('tests-no-edit');
  });
});

describe('cycle', () => {
  it('A,B,A,B,A,B,A,B gives a cycle at the 7th call for A with count 4', () => {
    const calls = ['/a', '/b', '/a', '/b', '/a', '/b', '/a', '/b'].map((f) => read(f));
    const { verdicts } = feed(calls);
    expect(kinds(verdicts)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, 'cycle', undefined]);
    expect(verdicts[6]?.key).toBe('Read:/a');
    expect(verdicts[6]?.count).toBe(4);
  });

  it('does not fire when the occurrences fall outside the window', () => {
    const settings = { ...DEFAULT_LOOP_SETTINGS, window: 6 };
    const calls = ['/a', '/b', '/a', '/b', '/a', '/b', '/a', '/b'].map((f) => read(f));
    const { verdicts } = feed(calls, settings);
    expect(kinds(verdicts).every((k) => k === undefined)).toBe(true);
  });

  it('counts only keyed calls toward the window; unkeyed ones are ignored', () => {
    const todo: LoopCall = { tool: 'TodoWrite', input: {} };
    const calls = [read('/a'), todo, read('/b'), todo, read('/a'), read('/b'), todo, read('/a'), read('/b'), read('/a')];
    const { verdicts } = feed(calls);
    expect(verdicts.filter((v) => v !== undefined).map((v) => v?.kind)).toEqual(['cycle']);
  });

  it('respects a custom cycleAt', () => {
    const settings = { ...DEFAULT_LOOP_SETTINGS, cycleAt: 3 };
    const calls = ['/a', '/b', '/a', '/b', '/a'].map((f) => read(f));
    const { verdicts } = feed(calls, settings);
    expect(verdicts[4]?.kind).toBe('cycle');
    expect(verdicts[4]?.count).toBe(3);
  });

  it('is not checked when repeat fires on the same call', () => {
    const settings = { ...DEFAULT_LOOP_SETTINGS, repeatAt: 4, cycleAt: 4 };
    const { verdicts } = feed(
      Array.from({ length: 4 }, () => read('/a')),
      settings,
    );
    expect(verdicts[3]?.kind).toBe('repeat');
  });

  it('an edit clears the window: edit, test, edit, test is work, not a cycle', () => {
    const calls = [read('/a'), read('/b'), read('/a'), edit, read('/b'), read('/a'), read('/b'), read('/a')];
    const { verdicts } = feed(calls);
    expect(verdicts[7]).toBeUndefined();
    const tdd = [bash('npm test', 'f1'), edit, bash('npm test', 'f2'), edit, bash('npm test', 'f3'), edit, bash('npm test', 'f4'), edit, bash('npm test', 'f5')];
    expect(kinds(feed(tdd).verdicts).filter(Boolean)).toEqual([]);
  });

  it('the same cycle without edits still fires', () => {
    const calls = [read('/a'), read('/b'), read('/a'), read('/b'), read('/a'), read('/b'), read('/a')];
    expect(feed(calls).verdicts[6]?.kind).toBe('cycle');
  });

  it('keeps at most `window` keys in the state', () => {
    const calls = Array.from({ length: 40 }, (_, i) => read(`/f${i}`));
    const { state } = feed(calls);
    expect(state.recent.length).toBeLessThanOrEqual(DEFAULT_LOOP_SETTINGS.window);
    expect(JSON.stringify(state).length).toBeLessThan(2000);
  });
});

describe('package runners', () => {
  it('npx vitest and pnpm exec tsc count as test runs', () => {
    expect(kinds(feed([bash('npx vitest run', 'x'), bash('npx vitest run', 'x')]).verdicts)).toEqual([undefined, 'tests-no-edit']);
    expect(kinds(feed([bash('cd app && pnpm exec tsc --noEmit', 'e'), bash('cd app && pnpm exec tsc --noEmit', 'e')]).verdicts)).toEqual([undefined, 'tests-no-edit']);
  });
});

describe('cooldown', () => {
  it('after a verdict the next 5 calls give none, then the pattern may fire again', () => {
    const settings = { ...DEFAULT_LOOP_SETTINGS, cycleAt: 99 };
    const { verdicts } = feed(
      Array.from({ length: 9 }, () => read('/a')),
      settings,
    );
    // 3rd call fires; calls 4..8 are in the cooldown; the 9th fires again
    expect(kinds(verdicts)).toEqual([undefined, undefined, 'repeat', undefined, undefined, undefined, undefined, undefined, 'repeat']);
    expect(verdicts[8]?.count).toBe(9);
  });

  it('the counters keep running during the cooldown', () => {
    const settings = { ...DEFAULT_LOOP_SETTINGS, cooldown: 2, cycleAt: 99 };
    const { verdicts } = feed(
      Array.from({ length: 6 }, () => read('/a')),
      settings,
    );
    expect(kinds(verdicts)).toEqual([undefined, undefined, 'repeat', undefined, undefined, 'repeat']);
    expect(verdicts[5]?.count).toBe(6);
  });

  it('edit calls use up the cooldown too', () => {
    const settings = { ...DEFAULT_LOOP_SETTINGS, cooldown: 2, cycleAt: 99 };
    const calls = [read('/a'), read('/a'), read('/a'), edit, edit, read('/a'), read('/a'), read('/a')];
    const { verdicts } = feed(calls, settings);
    expect(verdicts[2]?.kind).toBe('repeat');
    expect(verdicts[7]?.kind).toBe('repeat');
    expect(verdicts.slice(3, 7).every((v) => v === undefined)).toBe(true);
  });

  it('ignored calls do not use up the cooldown', () => {
    const settings = { ...DEFAULT_LOOP_SETTINGS, cooldown: 2, cycleAt: 99 };
    const todo: LoopCall = { tool: 'TodoWrite', input: {} };
    const { verdicts } = feed(
      [read('/a'), read('/a'), read('/a'), todo, todo, todo, edit, edit, read('/b'), read('/b'), read('/b')],
      settings,
    );
    // edit, edit use the 2 cooldown calls; the three reads of /b then fire
    expect(verdicts[10]?.kind).toBe('repeat');
    const tight = feed([read('/a'), read('/a'), read('/a'), todo, todo, todo, read('/b'), read('/b'), read('/b')], settings);
    // read b, read b use the cooldown; the third /b fires only if cooldown is spent: it is
    expect(tight.verdicts[8]?.kind).toBe('repeat');
  });

  it('a cooldown of 0 allows a verdict on every call that matches', () => {
    const settings = { ...DEFAULT_LOOP_SETTINGS, cooldown: 0, cycleAt: 99 };
    const { verdicts } = feed(
      Array.from({ length: 5 }, () => read('/a')),
      settings,
    );
    expect(kinds(verdicts)).toEqual([undefined, undefined, 'repeat', 'repeat', 'repeat']);
  });

  it('a verdict suppressed by the cooldown does not restart it', () => {
    const settings = { ...DEFAULT_LOOP_SETTINGS, cooldown: 2, cycleAt: 99 };
    const { verdicts } = feed(
      Array.from({ length: 7 }, () => read('/a')),
      settings,
    );
    expect(kinds(verdicts)).toEqual([undefined, undefined, 'repeat', undefined, undefined, 'repeat', undefined]);
  });
});

describe('note', () => {
  const label = 'Read:/a.ts';

  it('repeat note names the label and the count', () => {
    const v = feed([read('/a.ts'), read('/a.ts'), read('/a.ts')]).verdicts[2];
    expect(v?.note).toContain(`You ran ${label} 3 times in a row with no change in between.`);
    expect(v?.note).toContain('try a different approach or ask.');
  });

  it('tests-no-edit note', () => {
    const v = feed([bash('npm test', 'x'), bash('npm test', 'x')]).verdicts[1];
    expect(v?.note).toContain('Bash:npm test gave the same result 2 times with no edit in between.');
    expect(v?.note).toContain('read the failure, change the code, then run it again.');
  });

  it('cycle note', () => {
    const v = feed(['/a', '/b', '/a', '/b', '/a', '/b', '/a'].map((f) => read(f))).verdicts[6];
    expect(v?.note).toContain('You keep returning to Read:/a (4 of the last 8 calls).');
    expect(v?.note).toContain('pick a different next step.');
  });

  it('is wrapped in <loop-note> tags and under 400 characters, even for a long key', () => {
    const long = `/very/long/${'dir/'.repeat(100)}file.ts`;
    const verdicts = [
      feed([read(long), read(long), read(long)]).verdicts[2],
      feed([bash(`npm test -- ${'x'.repeat(300)}`, 'o'), bash(`npm test -- ${'x'.repeat(300)}`, 'o')]).verdicts[1],
      feed([...Array.from({ length: 3 }, (_, i) => read(i % 2 ? long : '/b')), read(long), read(long)], {
        ...DEFAULT_LOOP_SETTINGS,
        repeatAt: 99,
        cycleAt: 3,
      }).verdicts.find((v) => v),
    ];
    for (const v of verdicts) {
      expect(v).toBeDefined();
      expect(v?.note.startsWith('<loop-note>')).toBe(true);
      expect(v?.note.endsWith('</loop-note>')).toBe(true);
      expect(v?.note.length).toBeLessThan(400);
      expect(v?.note).not.toContain(long);
      expect(v?.note).toContain(v?.key.slice(0, 80) ?? 'missing');
      expect(v?.note).not.toContain(v?.key.slice(0, 81) ?? 'missing');
    }
  });

  it('clips the label to 80 characters', () => {
    const cmd = `git log ${'z'.repeat(200)}`;
    const v = feed([bash(cmd), bash(cmd), bash(cmd)]).verdicts[2];
    expect(v?.note).toContain(`Bash:${cmd}`.slice(0, 80));
    expect(v?.note).not.toContain(`Bash:${cmd}`.slice(0, 81));
    expect(v?.key).toBe(`Bash:${cmd}`);
  });
});

describe('immutability and thresholds', () => {
  it('does not mutate the state it was given', () => {
    const { state } = feed([read('/a.ts'), bash('npm test', 'x'), read('/a.ts')]);
    const before = JSON.stringify(state);
    const r1 = noteCall(state, read('/a.ts'));
    noteCall(state, bash('npm test', 'x'));
    noteCall(state, edit);
    noteCall(state, { tool: 'TodoWrite', input: {} });
    expect(JSON.stringify(state)).toBe(before);
    expect(r1.state).not.toBe(state);
    expect(r1.state.recent).not.toBe(state.recent);
  });

  it('the same state gives the same answer twice', () => {
    const { state } = feed([read('/a.ts'), read('/a.ts')]);
    expect(noteCall(state, read('/a.ts'))).toEqual(noteCall(state, read('/a.ts')));
  });

  it('does not mutate the call or the settings', () => {
    const call = bash('npm test', 'x');
    const settings = { repeatAt: 1, testsAt: 0, window: 8, cycleAt: 1, cooldown: 5 };
    const callBefore = JSON.stringify(call);
    const settingsBefore = JSON.stringify(settings);
    noteCall(newLoopState(), call, settings);
    expect(JSON.stringify(call)).toBe(callBefore);
    expect(JSON.stringify(settings)).toBe(settingsBefore);
  });

  it('survives a JSON round trip of the state', () => {
    const { state } = feed([read('/a.ts'), read('/a.ts')]);
    const revived = JSON.parse(JSON.stringify(state)) as LoopState;
    expect(noteCall(revived, read('/a.ts')).verdict?.kind).toBe('repeat');
  });

  it('repeatAt below 2 is treated as 2', () => {
    for (const repeatAt of [1, 0, -5]) {
      const { verdicts } = feed([read('/a'), read('/a'), read('/a')], { ...DEFAULT_LOOP_SETTINGS, repeatAt, cooldown: 0 });
      expect(kinds(verdicts), String(repeatAt)).toEqual([undefined, 'repeat', 'repeat']);
    }
  });

  it('testsAt below 2 is treated as 2: the first run never gives a verdict', () => {
    for (const testsAt of [1, 0, -1]) {
      const { verdicts } = feed([bash('npm test', 'x'), bash('npm test', 'x')], { ...DEFAULT_LOOP_SETTINGS, testsAt });
      expect(kinds(verdicts), String(testsAt)).toEqual([undefined, 'tests-no-edit']);
    }
  });

  it('cycleAt below 2 is treated as 2', () => {
    for (const cycleAt of [1, 0]) {
      const { verdicts } = feed([read('/a'), read('/b'), read('/a')], { ...DEFAULT_LOOP_SETTINGS, cycleAt, repeatAt: 99 });
      expect(kinds(verdicts), String(cycleAt)).toEqual([undefined, undefined, 'cycle']);
      expect(verdicts[2]?.count).toBe(2);
    }
  });

  it('a first call never gives a verdict, whatever the settings', () => {
    const tiny: LoopSettings = { repeatAt: 1, testsAt: 1, window: 1, cycleAt: 1, cooldown: 0 };
    for (const call of [read('/a'), bash('npm test', 'x'), grep('x')]) {
      expect(noteCall(newLoopState(), call, tiny).verdict).toBeUndefined();
    }
  });
});
