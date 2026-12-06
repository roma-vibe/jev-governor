# loopguard: catch an agent repeating itself

Module `hooks/lib/loopguard.ts`, pure (no engine, no I/O), tests in `tests/loopguard.test.ts`.

Research (arXiv 2608.03222): catching near-identical repeated steps and restarting with a short
summary saves 14–20% tokens and solves more tasks. The mod sees every tool call and result
(register.ts), so it keeps one `LoopState` per loop (main chat, each subagent) and feeds each
finished call to `noteCall`. A verdict becomes a short note appended to that tool result.

## API (exact)

```ts
import { rerunKey } from './archive.ts';            // same command / file / search / URL key
import { isTestOrBuildCommand } from './trim.ts';   // test, build, lint, typecheck runs

export type LoopSettings = {
  /** The same call key this many times in a row (ignoring calls with no key) -> 'repeat'. */
  repeatAt: number;            // default 3
  /** Test/build runs with no edit between them, this many in a row with the same outcome -> 'tests-no-edit'. */
  testsAt: number;             // default 2  (i.e. the 2nd identical run without an edit)
  /** Within the last `window` keyed calls, one key seen `cycleAt` times or more -> 'cycle'. */
  window: number;              // default 8
  cycleAt: number;             // default 4
  /** After any verdict, no further verdict for this many calls. */
  cooldown: number;            // default 5
};
export const DEFAULT_LOOP_SETTINGS: LoopSettings;

export type LoopCall = {
  tool: string;                          // 'Bash', 'Read', 'Edit', ...
  input: Record<string, unknown>;        // the tool's arguments
  isError?: boolean;
  /** Result text (may be long; only a fingerprint is kept). */
  output?: string;
};

export type LoopVerdict = {
  kind: 'repeat' | 'tests-no-edit' | 'cycle';
  key: string;      // the repeated key (for tests-no-edit: the run's key)
  count: number;    // how many times it was seen (in a row for repeat/tests-no-edit, in window for cycle)
  note: string;     // text for the model, see "Note" below
};

export type LoopState = { /* opaque to callers; plain JSON-serialisable data */ };
export function newLoopState(): LoopState;

/** Records one finished call; returns the new state and a verdict when a loop is seen. */
export function noteCall(state: LoopState, call: LoopCall, settings?: LoopSettings): { state: LoopState; verdict?: LoopVerdict };
```

`noteCall` must not mutate `state` (return a new object). State size is bounded (keep at most
`window` recent keys and a few counters).

## Rules

1. Key = `rerunKey(tool, input)`. Edit tools (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`) have no
   key but count as an **edit**: they reset the `repeat` run and the `tests-no-edit` run.
   An edit also clears the `cycle` window (edit, test, edit, test is work, not a loop).
   Test runs through a package runner (`npx vitest`, `bunx jest`, `pnpm exec tsc`) count as test runs.
   Any other call without a key (e.g. `TodoWrite`, `Agent`) is ignored entirely (does not reset, not counted).
2. **repeat**: the same key `repeatAt` times in a row among keyed calls. A different key in between
   resets the run. Reads of the same file at a different `offset`/`limit` are NOT the same: the key
   for Read is `rerunKey` plus `@offset:limit` when either is given.
3. **tests-no-edit**: a Bash call where `isTestOrBuildCommand(command)` is true. Its outcome
   fingerprint = `isError` flag + a hash of the output with digits removed (timings differ).
   If the previous test/build run had the same key, the same fingerprint and no edit happened
   since, the run counter grows; at `testsAt` -> verdict. A Bash call that is not a test/build
   run between them does not reset this counter (only edits do).
   When a call would give both `repeat` and `tests-no-edit`, `tests-no-edit` wins.
4. **cycle**: among the last `window` keyed calls, some key occurs `cycleAt`+ times (A,B,A,B,A,B,A,B
   with window 8 -> cycle at the 7th call for A, count 4). Only checked when neither rule 2 nor 3 fired.
5. **cooldown**: after a verdict, the next `cooldown` keyed-or-edit calls give no verdict (the
   counters keep running). After the cooldown the same pattern may fire again.
6. A verdict never comes from fewer calls than its threshold; `settings` values below 2 for
   `repeatAt`/`testsAt`/`cycleAt` are treated as 2.

## Note

One English paragraph, under 400 characters, starting with `<loop-note>` and ending with
`</loop-note>`. It names the kind and the label (the key clipped to 80 chars) and says what to do:
- repeat: "You ran <label> <n> times in a row with no change in between. Its result will not differ. Stop, state what you learned, and try a different approach or ask."
- tests-no-edit: "<label> gave the same result <n> times with no edit in between. Re-running will not change it: read the failure, change the code, then run it again."
- cycle: "You keep returning to <label> (<n> of the last <window> calls). Summarise what you know in two lines and pick a different next step."

## Done when

`npx vitest run tests/loopguard.test.ts` passes and `npx tsc -p tsconfig.json` has no errors in
the new files. Tests must cover each rule, the cooldown, the reset by edits, Read offset keys, the
precedence of tests-no-edit, digits-insensitive fingerprints, immutability of the passed state,
and the clamp of thresholds below 2.
