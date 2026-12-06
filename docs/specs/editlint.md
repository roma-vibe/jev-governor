# edit-lint: check each edit at once

Research (SWE-agent, arXiv 2405.15793): a lint check right after each edit raised solved tasks
from 15% to 18%. The mod's engine interface cannot run processes, so this is a Claude Code
**command hook** (PostToolUse, matcher `Edit|Write|MultiEdit`) shipped in the repo.

Two files, plus tests:
- `hooks/lib/editlint.ts`: pure (no I/O): which check to run for a file, how to read its output.
- `scripts/edit-lint.ts`: the hook. Runs with plain `node scripts/edit-lint.ts` (Node 26 strips
  TypeScript types natively; import with `.ts` extensions as the rest of the repo does). Reads the
  hook JSON from stdin, does the I/O, prints the hook answer.
- `tests/editlint.test.ts`: unit tests of the pure module, plus an end-to-end test that spawns the
  script with a temp HOME/config and a temp project (see "Done when").

## Pure module API (exact)

```ts
export type ProjectFacts = {
  /** Absolute project root: the nearest ancestor of the file (or the file's dir) holding one of the markers. */
  root: string;
  /** Marker files present at `root`, by base name: 'package.json', 'tsconfig.json', 'eslint.config.js',
   *  'eslint.config.mjs', 'eslint.config.ts', '.eslintrc.json', '.eslintrc.cjs', '.eslintrc.js', 'Cargo.toml',
   *  'pyproject.toml', 'ruff.toml'. */
  markers: ReadonlySet<string>;
  /** Executables found: in `<root>/node_modules/.bin/` (eslint, tsc, vue-tsc) and on PATH (ruff, cargo, bash, python3). */
  bins: ReadonlySet<string>;
};

export type LintPlan =
  | { kind: 'json' }                                   // checked in-process: JSON.parse of the file
  | { kind: 'exec'; tool: string; argv: string[]; cwd: string };

/** The check for one edited file, or undefined when none fits (never guess a tool that is absent). */
export function planLint(filePath: string, facts: ProjectFacts): LintPlan | undefined;

/** Lines of a check's output about this file, at most `maxLines`, each clipped to 300 chars. */
export function relevantLines(tool: string, output: string, filePath: string, root: string, maxLines: number): string[];

/** The text added to the edit's result, or undefined when the file is clean. */
export function renderLintNote(tool: string, filePath: string, lines: readonly string[], exitCode: number): string | undefined;

/** Markers to look for, in order of the walk up from the file's directory. */
export const MARKERS: readonly string[];
```

### planLint rules (first match wins)

| File | Check |
|---|---|
| `*.json` (not `package-lock.json`, not `*.jsonc`, not `tsconfig*.json`) | `{ kind: 'json' }` |
| `*.ts *.tsx *.mts *.cts *.js *.jsx *.mjs *.cjs *.vue` and an eslint config marker and `eslint` in bins | `eslint` with argv `['<root>/node_modules/.bin/eslint', '--format', 'unix', '--no-warn-ignored', <file>]` |
| `*.ts *.tsx *.mts *.cts` (no eslint) and `tsconfig.json` marker and `tsc` in bins | `tsc` with argv `['<root>/node_modules/.bin/tsc', '--noEmit', '-p', '<root>/tsconfig.json', '--pretty', 'false']` (project-wide; output filtered by `relevantLines`) |
| `*.vue` (no eslint) and `vue-tsc` in bins and tsconfig marker | `vue-tsc` same argv shape as tsc |
| `*.rs` and `Cargo.toml` marker and `cargo` in bins | `cargo` with argv `['cargo', 'check', '--quiet', '--message-format', 'short']` |
| `*.py` and `ruff` in bins | `ruff` with argv `['ruff', 'check', '--output-format', 'concise', <file>]` |
| `*.py` and `python3` in bins | `python3` with argv `['python3', '-m', 'py_compile', <file>]` |
| `*.sh *.bash` and `bash` in bins | `bash` with argv `['bash', '-n', <file>]` |
| anything else (md, css, html, txt, yaml, toml, lockfiles) | undefined |

`cwd` is always `root`. Files under `node_modules/`, `target/`, `dist/`, `.git/` give undefined.

### relevantLines

Keep only lines mentioning the file (absolute path, or its path relative to `root`), plus for
`python3`/`bash`/`json` every non-empty line (their output is only about that file). Drop eslint's
final summary line (`N problems`). Keep order, de-duplicate, cut at `maxLines`.

### renderLintNote

Undefined when `exitCode === 0` and `lines` is empty, or when `lines` is empty (a project-wide tsc
failing only in other files says nothing about this edit). Otherwise:

```
<lint-note>Check after this edit (<tool>, <relative or base file name>): <n> problem line(s). Fix them before running tests.
<line 1>
...
</lint-note>
```

## The hook script

1. Read stdin as JSON: `{ tool_name, tool_input: { file_path }, cwd }`. Anything missing or a parse
   error: print nothing, exit 0. The hook must never fail the edit.
2. Settings: read `~/.claude/jev-governor/config.json` (HOME from the env), apply
   `withPathOverrides(raw, cwd, HOME)` then `resolveConfig(...)` from `hooks/lib/config.ts`; stop
   (exit 0, no output) unless `config.enabled !== false && config.editLint.enabled`. A missing file
   means defaults (`editLint.enabled` is true by default).
3. Find `root` by walking up from the file's directory (stop at HOME or `/`) to the first directory
   holding any `MARKERS` entry; collect markers there; collect bins (`<root>/node_modules/.bin/x`
   exists; PATH lookup for the others).
4. `planLint`. `json`: parse the file, a SyntaxError message is the one line. `exec`: run with
   `child_process.spawnSync(argv[0], argv.slice(1), { cwd, timeout: editLint.timeoutMs, encoding: 'utf8', maxBuffer: 4 MB })`,
   stdout+stderr joined. A timeout or spawn error: no output, exit 0.
5. `relevantLines` with `editLint.maxLines`, `renderLintNote`. When there is a note, print exactly
   `{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":<note>}}` and exit 0.
6. Append one line to `~/.claude/jev-governor/editlint.jsonl`:
   `{ ts, cwd, file, tool, ms, exit, lines: n, noted: boolean }` (no file contents). Failures to
   write it are ignored.

## Done when

- `npx vitest run tests/editlint.test.ts` passes; `npx tsc -p tsconfig.json` has no errors.
- Unit tests cover every row of the table, the excluded dirs, missing bins, relevantLines filtering
  (absolute and relative paths, eslint summary dropped, maxLines, de-dup), and renderLintNote's
  undefined cases.
- The end-to-end test runs `node scripts/edit-lint.ts` with `HOME` set to a temp dir containing
  `.claude/jev-governor/config.json`, on a temp project with a broken `.json` and a broken `.sh`:
  it prints the hookSpecificOutput JSON; with `editLint.enabled: false` (or the same via a
  `pathOverrides` entry for that project folder) it prints nothing. Exit code 0 in all cases,
  including garbage stdin.
