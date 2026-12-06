# Spec: `hooks/lib/ladder.ts`

Pure module. TypeScript strict, no `any`, no `!`. May import `type Provider` and the constants
`VIBE_CODER_MODEL` (`'deepseek-v4-1-flash-1017'`) and `VIBE_FALLBACK_MODEL` (`'zai-glm-5-3'`) from
`./contractors.ts`.

Purpose: the model ladder. Code with a testable spec is written from the cheapest coder up; a rung is
climbed only after its fix round fails the tests. Tests are always written by the strong model. When
two different coders fail the same test cases, the tests themselves are suspect and their author is told
to recheck those cases before a third coder tries.

## Exports

```ts
export type Rung = 'vibe-deepseek' | 'vibe-glm' | 'grok' | 'codex-sol' | 'claude-opus';
export function ladderRungs(avail: Record<Provider, boolean>): Rung[];
export function nextRung(avail: Record<Provider, boolean>, current: Rung | undefined): Rung | undefined;
export function rungLabel(r: Rung): string;
export function parseFailures(output: string): string[];
export type CaseTrack = Map<string, Map<string, Set<string>>>;   // module -> case label -> coders
export function noteFailures(track: CaseTrack, module: string, coder: string, labels: readonly string[]): void;
export function suspectCases(track: CaseTrack, module: string, coders: number): string[];
export function recheckNote(module: string, labels: readonly string[]): string;
```

### `ladderRungs(avail)`
The code rungs in order, skipping providers without limit (`avail[p] === false`):
1. `vibe-deepseek` and then `vibe-glm`, both only if `avail.vibe`.
2. `grok` only if `!avail.vibe && avail.grok` (Grok stands in for Vibe at Vibe's limit).
3. `codex-sol` if `avail.codex`.
4. `claude-opus` always (last).
Examples: all true → `['vibe-deepseek','vibe-glm','codex-sol','claude-opus']`; vibe false, grok true,
codex true → `['grok','codex-sol','claude-opus']`; all false → `['claude-opus']`.

### `nextRung(avail, current)`
`current === undefined` → first of `ladderRungs(avail)`. Otherwise the rung after `current` in
`ladderRungs(avail)`; if `current` is not in that list (its provider ran out since), the first rung of
the list that comes after `current` in the full order
`['vibe-deepseek','vibe-glm','grok','codex-sol','claude-opus']`. After `claude-opus` → `undefined`.
Example: avail vibe false, grok false, codex true, current `vibe-deepseek` → `codex-sol`.

### `rungLabel(r)`
- `vibe-deepseek` → ``Vibe (Corpags `delegate` to `vibe`, mode `write`, model `deepseek-v4-1-flash-1017`)``
- `vibe-glm` → the string `Vibe on ` followed by the model in backticks: 'Vibe on \`zai-glm-5-3\`' (no trailing space)
- `grok` → ``Grok (Corpags `delegate` to `grok`, mode `write`; slow, one module)``
- `codex-sol` → ``Codex Sol (Corpags `delegate` to `codex`, model `gpt-6.2-sol`, mode `write`)``
- `claude-opus` → ``an Opus subagent (Agent with `model: "opus"`)``
The model names must come from the imported constants where they exist.

### `parseFailures(output)`
Failing test case labels from a test run's output, in order of appearance, without duplicates:
- Lines `FAIL <label> — expected …` (em dash) or `FAIL <label> - expected …` (hyphen): label is the text
  between `FAIL ` and ` — expected` / ` - expected`, trimmed.
- Vitest lines ` FAIL  <file> > <suite> > <name>` (one or more spaces after FAIL, then a path containing
  ` > `): label is everything after the first ` > `, trimmed, i.e. `<suite> > <name>`.
- Vitest/Jest lines starting (after optional spaces) with `×` or `✗` or `✕` followed by a space: label is
  the rest of the line with a trailing duration like ` 12ms` or ` (12 ms)` removed, trimmed.
- Cargo lines `test <path> ... FAILED`: label is `<path>`.
Lines like `FAIL  tests/a.test.ts` with no ` > ` are file summaries, not cases: ignore them.
Split lines on `\n` and drop a trailing `\r` from each line first. The Cargo status must be exactly the
word `FAILED` at the end of the line (`... FAILEDISH` is no failure). Only the first 2,000,000 characters of
`output` are read, and lines longer than 4,000 characters are skipped, so a huge log can never stall the hook.

### `noteFailures(track, module, coder, labels)`
Adds `coder` to the set of every label of `module`. Empty `labels` changes nothing.

### `suspectCases(track, module, coders)`
Labels of `module` failed by at least `coders` distinct coders, sorted alphabetically. Unknown module → `[]`.

### `recheckNote(module, labels)`
Exactly: `<ladder-note>Two different coders failed the same cases of ${module}: ${labels.join('; ')}. Before a third coder, have the test author (the strong model that wrote the tests) recheck these cases against the spec, and fix the tests if they are wrong.</ladder-note>`

## Tests
Vitest file `tests/ladder.test.ts`, importing from `../hooks/lib/ladder.ts`.
