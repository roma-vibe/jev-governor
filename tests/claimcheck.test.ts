import { describe, expect, it } from 'vitest';

import {
  checkOutcome,
  claimNote,
  claimsPass,
  isCheckCommand,
  newClaimTrack,
  noteToolCall,
  type ClaimTrack,
} from '../hooks/lib/claimcheck.ts';

const START = 'mcp__my-simple-shell__start_run';
const GET = 'mcp__my-simple-shell__get_run';

const NOTE_NONE = '<claim-note>This answer says the checks pass, but this agent ran no check that succeeded. Treat the claim as unverified until a check run passes.</claim-note>';
const noteFailed = (f: number): string =>
  `<claim-note>This answer says the checks pass, but the last check run of this agent failed (step ${f}) and none succeeded after it. Treat the claim as unverified until a check run passes.</claim-note>`;
const noteEdited = (e: number, k: number): string =>
  `<claim-note>This answer says the checks pass, but files were edited (step ${e}) after the last successful check (step ${k}). Treat the claim as unverified until a check run passes.</claim-note>`;

describe('isCheckCommand', () => {
  it('is true for npm test, npm t and npm run of test/check/typecheck/lint/build', () => {
    for (const c of ['npm test', 'npm t', 'npm run test', 'npm run check', 'npm run typecheck', 'npm run lint', 'npm run build']) {
      expect(isCheckCommand(c), c).toBe(true);
    }
  });

  it('is true for scripts starting with test: or check:', () => {
    expect(isCheckCommand('npm run test:unit')).toBe(true);
    expect(isCheckCommand('npm run check:all')).toBe(true);
  });

  it('is true for pnpm, pnpm run, yarn and bun run with a check script', () => {
    for (const c of ['pnpm test', 'pnpm run lint', 'pnpm check', 'yarn build', 'yarn test', 'bun run test', 'bun run typecheck']) {
      expect(isCheckCommand(c), c).toBe(true);
    }
  });

  it('is false for a script that only begins with the word test', () => {
    expect(isCheckCommand('npm run testing')).toBe(false);
  });

  it('is true for the named test, type check and lint tools', () => {
    for (const c of ['vitest run', 'jest', 'mocha', 'tsc --noEmit', 'eslint .', 'vue-tsc --noEmit', 'pytest -q', 'ruff check .', 'mypy src']) {
      expect(isCheckCommand(c), c).toBe(true);
    }
  });

  it('is true for cargo test/check/clippy/build/nextest and go test/vet/build', () => {
    for (const c of ['cargo test', 'cargo check', 'cargo clippy', 'cargo build --release', 'cargo nextest run', 'go test ./...', 'go vet ./...', 'go build ./cmd/x']) {
      expect(isCheckCommand(c), c).toBe(true);
    }
  });

  it('is true for make test/check/lint, the check.sh scripts, walls check and secbase check', () => {
    for (const c of ['make test', 'make check', 'make lint', 'sh scripts/check.sh', 'bash scripts/check.sh', './scripts/check.sh', 'walls check', 'secbase check']) {
      expect(isCheckCommand(c), c).toBe(true);
    }
  });

  it('finds the check inside chained or prefixed commands', () => {
    for (const c of ['cd hooks && npm test', 'git status; npm run lint', 'npm test | tail -5', 'TZ=UTC npx vitest run', 'npx tsc -p tsconfig.json --noEmit', 'cd x && TZ=UTC npm run test:unit']) {
      expect(isCheckCommand(c), c).toBe(true);
    }
  });

  it('is false for commands that only mention tests', () => {
    for (const c of ['git status', 'ls test', 'cat tests/a.test.ts', 'npm install', 'cargo run', 'make install', 'rg vitest', 'grep -r eslint src', 'echo npm test']) {
      expect(isCheckCommand(c), c).toBe(false);
    }
  });

});

describe('checkOutcome', () => {
  it('Bash: false on a line starting with Exit code and a non-zero number', () => {
    expect(checkOutcome('Bash', 'FAIL x\nExit code 1\nmore')).toBe(false);
    expect(checkOutcome('Bash', 'Exit code 10')).toBe(false);
  });

  it('Bash: false on exit code N anywhere, any case', () => {
    expect(checkOutcome('Bash', 'process ended with exit code 2')).toBe(false);
    expect(checkOutcome('Bash', 'EXIT CODE 3')).toBe(false);
  });

  it('Bash: true when there is no non-zero exit code', () => {
    expect(checkOutcome('Bash', 'all 12 tests passed')).toBe(true);
    expect(checkOutcome('Bash', 'Exit code 0')).toBe(true);
    expect(checkOutcome('Bash', '')).toBe(true);
  });

  it('start_run: exitCode 0 is true, another number false, with or without a space', () => {
    expect(checkOutcome(START, '{"id": 3, "exitCode": 0, "state": "succeeded"}')).toBe(true);
    expect(checkOutcome(START, '{"exitCode":0}')).toBe(true);
    expect(checkOutcome(START, '{"exitCode": 1}')).toBe(false);
    expect(checkOutcome(START, '{"exitCode":137}')).toBe(false);
  });

  it('start_run: exitCode null or absent is unknown (still running)', () => {
    expect(checkOutcome(START, '{"exitCode": null, "state": "running"}')).toBeUndefined();
    expect(checkOutcome(START, '{"state": "running"}')).toBeUndefined();
    expect(checkOutcome(START, '')).toBeUndefined();
  });

  it('start_run: state succeeded/failed decides when no exitCode number is present', () => {
    expect(checkOutcome(START, '{"state": "succeeded"}')).toBe(true);
    expect(checkOutcome(START, '{"state": "failed"}')).toBe(false);
  });

  it('start_run: an exitCode number wins over the state', () => {
    expect(checkOutcome(START, '{"exitCode": 0, "state": "failed"}')).toBe(true);
    expect(checkOutcome(START, '{"exitCode": 2, "state": "succeeded"}')).toBe(false);
  });

  it('get_run is read the same way as start_run, matched by the name ending', () => {
    expect(checkOutcome(GET, '{"exitCode": 0}')).toBe(true);
    expect(checkOutcome(GET, '{"exitCode": 1}')).toBe(false);
    expect(checkOutcome(GET, '{"exitCode": null}')).toBeUndefined();
    expect(checkOutcome('get_run', '{"state": "failed"}')).toBe(false);
  });

  it('any other tool is unknown', () => {
    expect(checkOutcome('Read', 'Exit code 1')).toBeUndefined();
    expect(checkOutcome('Edit', '{"exitCode": 0}')).toBeUndefined();
  });
});

describe('noteToolCall', () => {
  it('a new track is at step 0 with nothing recorded', () => {
    expect(newClaimTrack()).toEqual({ step: 0 });
  });

  it('a plain call only advances the step', () => {
    const t = newClaimTrack();
    noteToolCall(t, 'Read', { file_path: '/a.ts' }, 'text');
    noteToolCall(t, 'Grep', { pattern: 'x' }, 'Exit code 1');
    expect(t).toEqual({ step: 2 });
  });

  it('Edit, Write, MultiEdit and NotebookEdit set lastEdit to the new step', () => {
    for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) {
      const t = newClaimTrack();
      noteToolCall(t, 'Read', {}, '');
      noteToolCall(t, tool, { file_path: '/a.ts' }, 'ok');
      expect(t, tool).toEqual({ step: 2, lastEdit: 2 });
    }
  });

  it('a passing Bash check sets lastOk, a failing one lastFail', () => {
    const t = newClaimTrack();
    noteToolCall(t, 'Bash', { command: 'npm test' }, 'Tests 3 passed');
    expect(t).toEqual({ step: 1, lastOk: 1 });
    const u = newClaimTrack();
    noteToolCall(u, 'Bash', { command: 'npx vitest run' }, 'FAIL\nExit code 1');
    expect(u).toEqual({ step: 1, lastFail: 1 });
  });

  it('a Bash command that is no check records nothing, even when it fails', () => {
    const t = newClaimTrack();
    noteToolCall(t, 'Bash', { command: 'ls test' }, 'Exit code 1');
    noteToolCall(t, 'Bash', { command: 'git status' }, 'clean');
    expect(t).toEqual({ step: 2 });
  });

  it('a Bash call without a string command records nothing', () => {
    const t = newClaimTrack();
    noteToolCall(t, 'Bash', { command: 42 }, 'ok');
    noteToolCall(t, 'Bash', {}, 'ok');
    expect(t).toEqual({ step: 2 });
  });

  it('start_run with a check command records its outcome', () => {
    const t = newClaimTrack();
    noteToolCall(t, START, { command: 'npx vitest run', path: '/p' }, '{"exitCode": 0}');
    expect(t).toEqual({ step: 1, lastOk: 1 });
    noteToolCall(t, START, { command: 'npm run typecheck' }, '{"exitCode": 2}');
    expect(t).toEqual({ step: 2, lastOk: 1, lastFail: 2 });
  });

  it('start_run that is still running changes nothing but the step', () => {
    const t = newClaimTrack();
    noteToolCall(t, START, { command: 'npm test' }, '{"exitCode": null, "state": "running"}');
    expect(t).toEqual({ step: 1 });
  });

  it('start_run with a command that is no check records no check, only a probe when it succeeded', () => {
    const t = newClaimTrack();
    noteToolCall(t, START, { command: 'npm install' }, '{"exitCode": 0}');
    expect(t).toEqual({ step: 1, lastProbe: 1 });
    noteToolCall(t, START, { command: 'npm install' }, '{"exitCode": 1}');
    expect(t).toEqual({ step: 2, lastProbe: 1 });
  });

  it('get_run always counts as a check result, without a command', () => {
    const t = newClaimTrack();
    noteToolCall(t, START, { command: 'npm test' }, '{"exitCode": null}');
    noteToolCall(t, GET, { id: 7 }, '{"exitCode": 0, "state": "succeeded"}');
    expect(t).toEqual({ step: 2, lastOk: 2 });
    noteToolCall(t, GET, { id: 8 }, '{"state": "failed"}');
    expect(t.lastFail).toBe(3);
  });

  it('the latest edit and the latest ok are kept by step', () => {
    const t = newClaimTrack();
    noteToolCall(t, 'Edit', {}, '');
    noteToolCall(t, 'Bash', { command: 'npm test' }, 'ok');
    noteToolCall(t, 'Edit', {}, '');
    expect(t).toEqual({ step: 3, lastEdit: 3, lastOk: 2 });
  });
});

describe('claimsPass', () => {
  it('finds English pass claims about tests', () => {
    for (const s of ['All tests pass.', 'The test passed.', 'Tests are passing now.', 'Ran all 42 tests.', '12 tests pass', 'Result: 12/12 pass', '12/12 tests pass']) {
      expect(claimsPass(s), s).toBe(true);
    }
  });

  it('finds English claims about type check, lint, build and checks', () => {
    for (const s of ['typecheck passes', 'type check passed', 'tsc is clean', 'lint clean', 'eslint passed', 'clippy is clean', 'build passed', 'checks all pass', 'check passes']) {
      expect(claimsPass(s), s).toBe(true);
    }
  });

  it('finds exit code 0 claims', () => {
    for (const s of ['it exited with code 0', 'exit code 0', 'exit 0', 'exited 0']) {
      expect(claimsPass(s), s).toBe(true);
    }
  });

  it('counts green only as tests green or all green', () => {
    expect(claimsPass('tests are green')).toBe(true);
    expect(claimsPass('test green')).toBe(true);
    expect(claimsPass('all green')).toBe(true);
    expect(claimsPass('The button is green now.')).toBe(false);
  });

  it('is case-insensitive', () => {
    expect(claimsPass('TESTS PASS')).toBe(true);
    expect(claimsPass('Тесты прошли')).toBe(true);
  });

  it('finds Russian pass claims', () => {
    for (const s of ['все тесты проходят', 'тесты прошли', 'проверки все прошли', 'код выхода 0', 'всё зелёное', 'всё зеленое']) {
      expect(claimsPass(s), s).toBe(true);
    }
  });

  it('is false for text without a pass claim', () => {
    for (const s of ['I edited the parser.', 'Tests fail.', 'I did not run the tests.', '']) {
      expect(claimsPass(s), s).toBe(false);
    }
  });

  it('a negation word in the 12 characters before the match cancels it', () => {
    for (const s of ['It did not exit with code 0.', 'It never exited 0.', "We couldn't get tests passing.", 'It is not all green.', 'тесты не проходят', 'они не прошли']) {
      expect(claimsPass(s), s).toBe(false);
    }
  });

  it('the negation window is exactly 12 characters', () => {
    // 12 characters before the match: "not xxxxxxx " contains "not " -> negated
    expect(claimsPass('not xxxxxxx tests pass')).toBe(false);
    // 13 characters before: the window is "ot xxxxxxxx " -> not negated
    expect(claimsPass('not xxxxxxxx tests pass')).toBe(true);
  });

  it('one match that is not negated is enough', () => {
    expect(claimsPass('It did not exit with code 0 at first; after the fix all tests pass.')).toBe(true);
  });

  it('fail words elsewhere do not cancel a claim', () => {
    expect(claimsPass('One test failed earlier, now all tests pass.')).toBe(true);
    expect(claimsPass('Один тест падает раньше, теперь тесты прошли.')).toBe(true);
  });
});

describe('claimNote', () => {
  it('no note when the answer claims no pass', () => {
    expect(claimNote(newClaimTrack(), 'I renamed the file.')).toBeUndefined();
    expect(claimNote({ step: 5, lastEdit: 5 }, 'Done, see the diff.')).toBeUndefined();
  });

  it('no note when the last ok check came after the last edit', () => {
    expect(claimNote({ step: 3, lastEdit: 1, lastOk: 2 }, 'All tests pass.')).toBeUndefined();
  });

  it('no note when there is an ok check and no edit at all', () => {
    expect(claimNote({ step: 1, lastOk: 1 }, 'All tests pass.')).toBeUndefined();
  });

  it('an ok check after the last edit is enough even if a later check failed', () => {
    expect(claimNote({ step: 4, lastEdit: 1, lastOk: 2, lastFail: 4 }, 'All tests pass.')).toBeUndefined();
  });

  it('the no-check form when nothing ran', () => {
    expect(claimNote(newClaimTrack(), 'All tests pass.')).toBe(NOTE_NONE);
    expect(claimNote({ step: 3, lastEdit: 2 }, 'tests pass')).toBe(NOTE_NONE);
  });

  it('the failed form with F = lastFail when only failed checks ran', () => {
    expect(claimNote({ step: 3, lastFail: 3 }, 'All tests pass.')).toBe(noteFailed(3));
    expect(claimNote({ step: 9, lastEdit: 9, lastFail: 4 }, 'tsc is clean')).toBe(noteFailed(4));
  });

  it('the edited form with E and K when the ok check came before the last edit', () => {
    expect(claimNote({ step: 4, lastEdit: 4, lastOk: 2 }, 'All tests pass.')).toBe(noteEdited(4, 2));
  });

  it('the edited form wins over a later failed check when the edit is after the ok', () => {
    expect(claimNote({ step: 4, lastEdit: 4, lastOk: 2, lastFail: 3 }, 'All tests pass.')).toBe(noteEdited(4, 2));
    expect(claimNote({ step: 5, lastEdit: 3, lastOk: 2, lastFail: 5 }, 'All tests pass.')).toBe(noteEdited(3, 2));
  });

  it('works on a track built by noteToolCall', () => {
    const t: ClaimTrack = newClaimTrack();
    noteToolCall(t, 'Edit', {}, '');
    noteToolCall(t, 'Bash', { command: 'cd x && npm test' }, 'ok');
    noteToolCall(t, 'Write', {}, '');
    expect(claimNote(t, 'Done, all tests pass.')).toBe(noteEdited(3, 2));
    noteToolCall(t, START, { command: 'npm test' }, '{"exitCode": 0}');
    expect(claimNote(t, 'Done, all tests pass.')).toBeUndefined();
  });
});

describe('robustness and review fixes', () => {
  it('drops any number of env assignments and runner flags; yarn run counts', () => {
    for (const c of ['A=1 B=2 C=3 D=4 E=5 npm test', 'npx --yes vitest run', 'yarn run test', 'cd x && bunx --bun tsc --noEmit']) {
      expect(isCheckCommand(c), c).toBe(true);
    }
  });

  it('green and pass match only as whole words', () => {
    for (const s of ['The protests are green.', 'I bypassed the cache.', 'Compass points north.']) {
      expect(claimsPass(s), s).toBe(false);
    }
  });

  it('never throws on odd input', () => {
    const t = newClaimTrack();
    const odd: unknown[] = [null, undefined, 42, 'x', { command: 7 }, { command: null }];
    for (const input of odd) {
      expect(() => noteToolCall(t, 'Bash', input as never, null as never)).not.toThrow();
      expect(() => noteToolCall(t, 'Edit', input as never, undefined as never)).not.toThrow();
    }
    expect(() => isCheckCommand(undefined as never)).not.toThrow();
    expect(() => claimsPass(null as never)).not.toThrow();
    expect(() => claimNote(t, undefined as never)).not.toThrow();
    expect(() => checkOutcome('Bash', null as never)).not.toThrow();
  });

  it('stays fast on a huge single line', () => {
    const big = 'tests pass '.repeat(5) + 'a'.repeat(3_000_000);
    const t0 = Date.now();
    claimsPass(big);
    isCheckCommand('npm ' + 'x'.repeat(3_000_000));
    checkOutcome('Bash', 'b'.repeat(3_000_000));
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});
