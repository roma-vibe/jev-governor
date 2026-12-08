// Claim check, shell commands: which Bash command is a check run (tests, type check, lint, build), a
// read-only probe that shows something real (curl, ffprobe, wc, jq, sqlite3, a node or python script),
// or an edit made through the shell (git merge, sed -i, a python file write). Pure: no engine, no I/O.
// A command is split on `&&`, `||`, `;` and `|`; each segment loses a leading `(` or `{`, its env
// assignments and one runner word (`npx`, `time`) before its first word is looked at. Shell edits
// themselves are told apart in shelledit.ts.

import { isShellEdit } from './shelledit.ts';

/** Text longer than this is cut: a shell command never needs more, a hook must not stall. */
const MAX_TEXT = 200_000;

function textOf(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) : value;
}

/** A leading `NAME=value` word of a command segment. */
const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** Runner words in front of a command: `npx vitest`, `time npm test`. */
const RUNNERS = new Set(['npx', 'bunx', 'time']);

/** Runners that name their command after `exec`: `pnpm exec tsc`, `yarn exec vitest`. */
const EXEC_RUNNERS = new Set(['pnpm', 'yarn']);

/** Commands that are a check on their own. */
const BARE_CHECKS = new Set(['vitest', 'jest', 'mocha', 'tsc', 'eslint', 'vue-tsc', 'pytest', 'ruff', 'mypy']);

/** Commands that are a check only with one of these second words. */
const SUB_CHECKS = new Map<string, readonly string[]>([
  ['cargo', ['test', 'check', 'clippy', 'build', 'nextest']],
  ['go', ['test', 'vet', 'build']],
  ['make', ['test', 'check', 'lint']],
  ['walls', ['check']],
  ['secbase', ['check']],
]);

/** Package scripts that run tests, a check, a type check, a linter or a build. */
const CHECK_SCRIPTS = new Set(['test', 'check', 'typecheck', 'lint', 'build']);

const SHELLS = new Set(['sh', 'bash', 'zsh']);

function isCheckScript(script: string): boolean {
  return CHECK_SCRIPTS.has(script) || script.startsWith('test:') || script.startsWith('check:');
}

/** A shell script whose name says it checks or runs something: `scripts/check.sh`, `run1.sh`, `gate-tests.sh`. */
function isCheckScriptPath(word: string): boolean {
  if (!word.endsWith('.sh')) return false;
  const name = word.slice(word.lastIndexOf('/') + 1);
  return /^(?:check|test|tests|verify|gate|ci|run|heavy)(?:[-_.]|\d|\.sh$)/.test(name) || /[-_](?:check|test|tests|verify|gate)\.sh$/.test(name);
}

/** The words of one segment from its command word on: a leading `(`/`{`, env assignments and a runner dropped. */
function commandWords(segment: string): string[] {
  const tokens = segment.replace(/^[\s({]+/, '').split(/\s+/).filter((token) => token !== '');
  let at = 0;
  while (at < tokens.length && ENV_ASSIGN.test(tokens[at] ?? '')) at++;
  const runner = tokens[at] ?? '';
  if (EXEC_RUNNERS.has(runner) && tokens[at + 1] === 'exec') at += 2;
  else if (RUNNERS.has(runner)) at++;
  while (at < tokens.length && (tokens[at] ?? '').startsWith('-')) at++;
  return tokens.slice(at);
}

/** `vitest`, `cargo test`, `go vet`, `make lint`, `sh scripts/check.sh`, `zsh run1.sh`, `walls check`. */
function isCheckWord(words: readonly string[]): boolean {
  const head = words[0] ?? '';
  if (BARE_CHECKS.has(head)) return true;
  const sub = words[1] ?? '';
  const subs = SUB_CHECKS.get(head);
  if (subs !== undefined && subs.includes(sub)) return true;
  if (SHELLS.has(head)) return isCheckScriptPath(sub);
  return isCheckScriptPath(head);
}

/** `npm test`, `npm run <s>`, `pnpm [run] <s>`, `yarn [run] <s>`, `bun run <s>` with a check script. */
function isPackageCheck(words: readonly string[]): boolean {
  const [head = '', sub = '', script = ''] = words;
  if (head === 'npm') return sub === 'test' || sub === 't' || (sub === 'run' && isCheckScript(script));
  if (head === 'bun') return sub === 'run' && isCheckScript(script);
  if (head === 'pnpm' || head === 'yarn') return sub === 'run' ? isCheckScript(script) : isCheckScript(sub);
  return false;
}

function segments(command: unknown): string[] {
  return textOf(command).split(/&&|\|\||;|\||\n/);
}

/** Whether a shell command runs tests, a type check, a linter, a build or a project check. */
export function isCheckCommand(command: string): boolean {
  return segments(command).some((segment) => {
    const words = commandWords(segment);
    return isCheckWord(words) || isPackageCheck(words);
  });
}

/** Commands that read or measure something real: a request, a media probe, a count, a diff, a query, a script run. */
const PROBES = new Set([
  'curl', 'wget', 'ffprobe', 'ffmpeg', 'wc', 'diff', 'cmp', 'jq', 'sqlite3', 'psql', 'python', 'python3',
  'node', 'deno', 'bun', 'shasum', 'sha1sum', 'sha256sum', 'md5', 'md5sum', 'cargo', 'npm', 'pnpm', 'yarn',
  'ps', 'pgrep', 'lsof',
]);

/** Whether a shell command reads or measures something (and edits nothing): curl, ffprobe, wc, jq, node, ... */
export function isProbeCommand(command: string): boolean {
  if (isShellEdit(command)) return false;
  return segments(command).some((segment) => PROBES.has(commandWords(segment)[0] ?? ''));
}
