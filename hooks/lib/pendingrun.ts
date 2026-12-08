// Pending check runs: a test, build or check started through My Simple Shell (`start_run`, or the
// mcp-recipes `my-simple-shell/run` recipe) or Bash with `run_in_background` whose result says it is
// still going stays pending until a later `get_run`, `list_runs`, `wait` or `stop_run` call shows it ended.
// Two guards use it: a `git commit` while a run is pending gets a note ("read its result before
// committing"), and ending the turn with a pending run and edits since the last commit is held once
// per run ("wait for it, fix what fails, commit, then report"). Four of 24 A/B sessions ended their turn
// waiting for a run and committed nothing; one committed 9 minutes before its test result arrived.
// Dev servers (a run with a port) are never pending. Pure: no engine, no I/O, no clock.

import { isCheckCommand } from './claimcmd.ts';
import { recipeAsRun } from './claimevidence.ts';
import { isLive, parseRuns, type RunRecord } from './runrecords.ts';
import { runCommand, type WorkEvent } from './workcalls.ts';

/** One run being waited for: its My Simple Shell id (not known after a timed-out start), or a background shell's id. */
export type PendingRun = { id?: number; shell?: string; command?: string; label?: string; path?: string };

export type RunTrack = {
  pending: PendingRun[];
  /** Runs the Stop was held for, and the runs a commit note named: once each. */
  held: Set<string>;
  noted: Set<string>;
  /** Edits since the last commit. */
  edited: boolean;
};

export function newRunTrack(): RunTrack {
  return { pending: [], held: new Set(), noted: new Set(), edited: false };
}

const MAX_PENDING = 20;
const MAX_TEXT = 200_000;

function fieldOf(input: unknown, key: string): unknown {
  return typeof input === 'object' && input !== null ? (input as Record<string, unknown>)[key] : undefined;
}

/** The name a run goes by in a note and in the held set. */
export function runName(run: PendingRun): string {
  if (run.id !== undefined) return String(run.id);
  if (run.shell !== undefined) return `background shell ${run.shell}`;
  return `"${(run.command ?? '?').replace(/\s+/g, ' ').slice(0, 60)}"`;
}

function sameRun(run: PendingRun, rec: RunRecord): boolean {
  if (run.id !== undefined) return rec.id === run.id;
  // A start that timed out has no id: the same command, and the same label and folder when both are known (parallel sessions share commands).
  if (run.command === undefined || rec.command !== run.command) return false;
  if (run.label !== undefined && rec.label !== undefined && run.label !== rec.label) return false;
  return run.path === undefined || rec.path === undefined || run.path === rec.path;
}

function add(track: RunTrack, run: PendingRun): void {
  if (track.pending.some((p) => runName(p) === runName(run))) return;
  track.pending.push(run);
  if (track.pending.length > MAX_PENDING) track.pending.shift();
}

/** A run record in a result: new runs are pending while live; a known run ends, or is named by its id. */
function applyRecords(track: RunTrack, records: readonly RunRecord[], list: boolean): void {
  for (const rec of records) {
    const known = track.pending.findIndex((p) => sameRun(p, rec));
    if (known < 0) continue;
    const run = track.pending[known]!;
    if (!isLive(rec.state)) track.pending.splice(known, 1);
    else if (run.id === undefined && rec.id !== undefined) run.id = rec.id;
  }
  // A list that does not hold a run whose start timed out: it never started.
  if (list) track.pending = track.pending.filter((p) => p.id !== undefined || p.shell !== undefined || records.some((r) => sameRun(p, r)));
}

/** A check command started in the background by Bash: its shell id, from "Command running in background with ID: x". */
function backgroundShell(input: Record<string, unknown>, result: string): string | undefined {
  if (fieldOf(input, 'run_in_background') !== true) return undefined;
  return /\bID:\s*([\w-]+)/.exec(result)?.[1];
}

const SHELL_ID_KEYS = ['task_id', 'bash_id', 'shell_id', 'id'] as const;
const SHELL_DONE = /<status>\s*(?:completed|failed|killed|exited|stopped)|\bexit[_ ]code\b/i;

/** A My Simple Shell tool, or an mcp-recipes call of that server (a recipe `my-simple-shell/...` or a raw tool of it). */
function isShellCall(tool: string, input: Record<string, unknown>): boolean {
  if (tool.startsWith('mcp__my-simple-shell__')) return true;
  if (tool !== 'mcp__mcp-recipes__run') return false;
  const recipe = fieldOf(input, 'recipe');
  return fieldOf(input, 'server') === 'my-simple-shell' || (typeof recipe === 'string' && recipe.startsWith('my-simple-shell/'));
}

/** A TaskOutput / BashOutput / TaskStop / KillShell call on a pending background shell. */
function applyShellCall(track: RunTrack, tool: string, input: Record<string, unknown>, result: string): void {
  if (!/^(?:TaskOutput|BashOutput|TaskStop|KillShell|KillBash)$/.test(tool)) return;
  const id = SHELL_ID_KEYS.map((key) => fieldOf(input, key)).find((v): v is string => typeof v === 'string');
  if (id === undefined) return;
  if (tool === 'TaskStop' || tool === 'KillShell' || tool === 'KillBash' || SHELL_DONE.test(result)) track.pending = track.pending.filter((p) => p.shell !== id);
}

/**
 * Records one finished call of a loop: edits and commits (`event`, from workcalls.ts), a check run that
 * starts and is still going, and any run record that shows a pending run ended. `failed` is the engine's
 * error flag: a failed start whose result says "timed out" may have started a run (its id comes from the
 * next `list_runs`).
 */
export function noteRunCall(track: RunTrack, tool: string, input: Record<string, unknown>, result: string, failed: boolean, event: WorkEvent): void {
  if (event === 'edit') track.edited = true;
  if (event === 'commit') track.edited = false;
  const out = typeof result === 'string' ? (result.length > MAX_TEXT ? result.slice(0, MAX_TEXT) : result) : '';
  const run = recipeAsRun(tool, input) ?? { tool, input };
  if (tool === 'Bash') {
    const shell = backgroundShell(input, out);
    const command = runCommand(tool, input);
    if (shell !== undefined && command !== undefined && isCheckCommand(command)) add(track, { shell, command });
    return;
  }
  applyShellCall(track, tool, input, out);
  if (!isShellCall(tool, input)) return;
  const parsed = parseRuns(out);
  const command = run.tool.endsWith('start_run') ? runCommand(tool, input) : undefined;
  const started = command !== undefined && isCheckCommand(command) && fieldOf(run.input, 'port') === undefined;
  if (started) {
    const rec = parsed.records.find((r) => r.command === undefined || r.command === command) ?? parsed.records[0];
    const label = typeof fieldOf(run.input, 'label') === 'string' ? (fieldOf(run.input, 'label') as string) : undefined;
    const path = typeof fieldOf(run.input, 'path') === 'string' ? (fieldOf(run.input, 'path') as string) : undefined;
    const named = { command, ...(label !== undefined ? { label } : {}), ...(path !== undefined ? { path } : {}) };
    if (rec && isLive(rec.state) && rec.port === undefined) add(track, rec.id !== undefined ? { ...named, id: rec.id } : named);
    else if (!rec && failed && /timed out/i.test(out)) add(track, named);
    if (rec) return;
  }
  if (parsed.records.length > 0) applyRecords(track, parsed.records, parsed.list);
}

/** Runs still going that the loop has not been told of yet (`seen` is `held` or `noted`). */
function fresh(track: RunTrack, seen: Set<string>): PendingRun[] {
  return track.pending.filter((p) => !seen.has(runName(p)));
}

/** The note for a `git commit` made while a check run is pending, once per run; undefined when none. */
export function commitRunNote(track: RunTrack): string | undefined {
  const runs = fresh(track, track.noted);
  if (runs.length === 0) return undefined;
  for (const run of runs) track.noted.add(runName(run));
  const names = runs.map(runName).join(', ');
  return `<run-note>A check run is still going (${names}): read its result before committing. If it fails, fix and commit again.</run-note>`;
}

/**
 * Why the turn is not over: a check run still going and edits since the last commit. Once per run.
 * `live` lists the ids of the background shells the harness still has running, when it says (a shell
 * that is not in it has ended); undefined leaves the background shells as they are.
 */
export function stopHold(track: RunTrack, live?: readonly string[]): { reason: string; runs: string[] } | undefined {
  if (live !== undefined) track.pending = track.pending.filter((p) => p.shell === undefined || live.includes(p.shell));
  if (!track.edited) return undefined;
  const runs = fresh(track, track.held);
  if (runs.length === 0) return undefined;
  for (const run of runs) track.held.add(runName(run));
  const names = runs.map(runName);
  return {
    reason: `check run ${names.join(', ')} is still going: wait for it (get_run with waitSeconds), fix what fails, commit, then report`,
    runs: names,
  };
}
