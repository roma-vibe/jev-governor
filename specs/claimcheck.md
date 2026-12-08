# Spec: `hooks/lib/claimcheck.ts`

Pure module, no I/O, no imports except types. TypeScript strict, no `any`, no `!`.

Purpose: an agent (main chat or subagent) often ends with "tests pass" although it edited files after
its last successful check, or never ran one. The mod tracks edits and check runs per agent and, at the
end of the agent's turn, appends a note to an answer whose pass claim is not backed by a run.

## Exports

```ts
export type ClaimTrack = { step: number; lastEdit?: number; lastOk?: number; lastFail?: number };
export function newClaimTrack(): ClaimTrack;               // { step: 0 }
export function isCheckCommand(command: string): boolean;
export function checkOutcome(tool: string, result: string): boolean | undefined;
export function noteToolCall(track: ClaimTrack, tool: string, input: Record<string, unknown>, result: string): void;
export function claimsPass(text: string): boolean;
export function claimNote(track: ClaimTrack, answer: string): string | undefined;
```

### `isCheckCommand(command)`
True when the shell command runs tests, a type check, a linter, a build or a project check. Split the
command into segments on `&&`, `||`, `;` and `|`; in each segment drop leading env assignments
(`NAME=value`, any number) and one leading runner word (`npx`, `bunx`, `pnpm exec`, `yarn exec`, `time`)
with the flags (`-x`, `--name`) that follow it. A segment
matches when what is left STARTS with one of the forms below (so `rg vitest` and `cat tests/a.test.ts`
are false, `cd x && TZ=UTC npx vitest run` is true):
- `npm test`, `npm t`, `npm run <s>` / `pnpm <s>` / `pnpm run <s>` / `yarn <s>` / `yarn run <s>` / `bun run <s>` where `<s>` is
  `test`, `check`, `typecheck`, `lint`, `build`, or starts with `test:` / `check:`.
- `vitest`, `jest`, `mocha`, `tsc`, `eslint`, `vue-tsc`, `pytest`, `ruff`, `mypy`.
- `cargo test|check|clippy|build|nextest`, `go test|vet|build`.
- `make test|check|lint`, `sh scripts/check.sh`, `bash scripts/check.sh`, `./scripts/check.sh`,
  `walls check`, `secbase check`.
False for anything else, e.g. `git status`, `ls test`, `cat tests/a.test.ts`, `echo npm test`,
`npm install`, `rg vitest` (no quote parsing needed).

### `checkOutcome(tool, result)`
Whether a check call succeeded, from its result text; `undefined` when unknown.
- `tool === 'Bash'`: `false` if the result contains a line matching `/^Exit code [1-9]\d*/m` or
  `/exit code [1-9]\d*/i`; otherwise `true`.
- `tool` ending in `start_run` or `get_run` (My Simple Shell, e.g. `mcp__my-simple-shell__start_run`):
  parse `"exitCode": <n>` (also `"exitCode":<n>`); `0` → `true`, other number → `false`; `"exitCode": null`
  or absent → `undefined` (still running). Also `"state": "succeeded"` → `true`, `"state": "failed"` → `false`
  when no exitCode number is present.
- Any other tool: `undefined`.

### `noteToolCall(track, tool, input, result)`
Increments `track.step` by 1 first, then:
- Edit-like calls set `lastEdit = step`: tool is `Edit`, `Write`, `MultiEdit` or `NotebookEdit`.
- A check: tool `Bash` with `input.command` a string and `isCheckCommand` true, or tool ending in
  `start_run` with `input.command` a string and `isCheckCommand` true, or tool ending in `get_run`
  (always treated as a check result of an earlier start_run). Outcome from `checkOutcome`: `true` sets
  `lastOk = step`, `false` sets `lastFail = step`, `undefined` changes nothing.
- Anything else only advances `step`.

### `claimsPass(text)`
True when the text claims tests, checks, a type check, lint or a build pass. Case-insensitive. Patterns
(English and Russian):
- English: `tests? pass`, `tests? (are )?passing`, `tests? passed`, `all \d+ tests`, `\d+ tests? pass`,
  `\d+\/\d+ (tests )?pass`, `(typecheck|type check|tsc|lint|eslint|clippy|build|checks?) (all )?(pass|passed|passes|are clean|is clean|clean)`,
  `exit(ed)? (with )?(code )?0`, `green`  (only as `tests? (are )?green` or `all green`).
- Russian: `тест\S* проход`, `тест\S* прош`, `проверк\S* (все )?прош`, `проходят`, `прошли`, `код выхода 0`,
  `зелён`, `зелен`.
Negation: a match is negated when the 12 characters just before it contain one of `not `, `n't `,
`не `, `never `. The text claims a pass when at least one match is not negated. Words like `fail`,
`failed`, `падает` elsewhere in the text do not make it false (an answer may say "one failed earlier,
now all pass").

### `claimNote(track, answer)`
- `undefined` if `!claimsPass(answer)`.
- `undefined` if `track.lastOk !== undefined && (track.lastEdit === undefined || track.lastOk > track.lastEdit)`.
- Otherwise a note string, exactly this shape (one line, no trailing newline):
  - no successful check at all and no failed one: `<claim-note>This answer says the checks pass, but this agent ran no check that succeeded. Treat the claim as unverified until a check run passes.</claim-note>`
  - no successful check but a failed one: `<claim-note>This answer says the checks pass, but the last check run of this agent failed (step F) and none succeeded after it. Treat the claim as unverified until a check run passes.</claim-note>` with F = `lastFail`.
  - a successful check before the last edit: `<claim-note>This answer says the checks pass, but files were edited (step E) after the last successful check (step K). Treat the claim as unverified until a check run passes.</claim-note>` with E = `lastEdit`, K = `lastOk`.
  - If both a failed check after the last ok one and an edit exist, the "edited after" form wins when `lastEdit > lastOk`.

## Tests
Vitest file `tests/claimcheck.test.ts`, importing from `../hooks/lib/claimcheck.ts`.

### Robustness (all functions)
Every function runs inside a hook on each tool call: it never throws, whatever it is given (`null`,
`undefined`, non-object input, non-string fields, huge strings). Text arguments are cut to their first
200,000 characters before any regex, and no regex may backtrack worse than linearly on long lines.
In `claimsPass`, words such as `green`, `pass`, `passed` match only as whole words (`protests are green`
is no claim).

## The firm form (`hooks/lib/claimverify.ts`)
`ClaimTrack` gains `lastLook` (a page read or screenshot of a browser or screen tool, `isLookCall`).
`claimNote(track, answer, verify = true)`: the pass notes above come first; with `verify` on, an answer
with a "verified / проверено / работает" claim (`verifyClaim`) gets `<claim-note>Not verified: the answer
claims "<sentence>", but ...` when no `lastOk` or `lastLook` follows the last edit (for a claim about the
running app only a `lastLook` backs it, edits or not; a plain claim of an agent that edited nothing is left
alone). Tests: `tests/claimcheck.verify.test.ts`.
