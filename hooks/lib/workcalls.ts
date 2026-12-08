// Discipline guards, what a finished call did to the work tree: an edit (Edit, Write, a shell edit) or a
// `git commit` (Bash, or a My Simple Shell run / mcp-recipes `my-simple-shell/run` whose command commits).
// Both guards (requirements.ts via reqnote.ts, pendingrun.ts) ask "edits since the last commit?" and
// "is this call a commit?"; the answer lives here once. Pure: no engine, no I/O.
// Unlike claimevidence.ts, an edit of a doc counts (it needs a commit too); scratch, memory and /tmp files do not.

import { checkOutcome, recipeAsRun } from './claimevidence.ts';
import { isShellEdit } from './shelledit.ts';

export type WorkEvent = 'edit' | 'commit' | undefined;

const MAX_TEXT = 200_000;
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/** Files that are not part of the work: scratch, notes, the temp folder, the harness's own data. */
const SCRATCH = /(?:^|\/)(?:scratchpad|memory|tmp)\/|^\/(?:private\/)?(?:tmp|var\/folders)\/|\/\.claude\/(?:projects|plugins|jev-governor|todos|shell-snapshots)\//;

/** A segment that starts a `git commit` (a leading `cd x &&`, env assignments and `-C dir` / `-c k=v` allowed). */
const COMMIT = /^(?:[A-Za-z_]\w*=\S*\s+)*git\s+(?:(?:-C|-c)\s+\S+\s+)*commit(?=\s|$)/;

function textOf(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) : value;
}

function fieldOf(input: unknown, key: string): unknown {
  return typeof input === 'object' && input !== null ? (input as Record<string, unknown>)[key] : undefined;
}

/** Whether a shell command makes a commit (`git add -A && git commit -m x`, `cd d && git commit`). */
export function isCommitCommand(command: unknown): boolean {
  return textOf(command)
    .split(/&&|\|\||;|\n/)
    .some((segment) => COMMIT.test(segment.replace(/^[\s({]+/, '')) && !/\s--dry-run\b/.test(segment));
}

/** The command of a Bash call or of a My Simple Shell run (also through the mcp-recipes `run` recipe). */
export function runCommand(tool: string, input: Record<string, unknown>): string | undefined {
  const run = recipeAsRun(tool, input) ?? { tool, input };
  const command = fieldOf(run.input, 'command');
  if (typeof command !== 'string') return undefined;
  return run.tool === 'Bash' || run.tool.endsWith('start_run') ? command : undefined;
}

/**
 * What a finished call did: `edit` (a successful edit of a work file, or a shell edit) or `commit` (a
 * `git commit` that did not fail). `failed` is the engine's error flag; a call with an "Exit code N"
 * result did nothing.
 */
export function workEvent(tool: string, input: Record<string, unknown>, result: string, failed = false): WorkEvent {
  if (typeof tool !== 'string' || failed === true) return undefined;
  if (EDIT_TOOLS.has(tool)) {
    const path = fieldOf(input, 'file_path') ?? fieldOf(input, 'notebook_path');
    return typeof path === 'string' && SCRATCH.test(path) ? undefined : 'edit';
  }
  const command = runCommand(tool, input);
  if (command === undefined) return undefined;
  const bare = tool === 'Bash' ? 'Bash' : 'mcp__my-simple-shell__get_run';
  if (checkOutcome(bare, textOf(result)) === false) return undefined;
  if (isCommitCommand(command)) return 'commit';
  return isShellEdit(command) ? 'edit' : undefined;
}
