// Loop guard: catch an agent repeating itself. The mod sees every finished
// tool call, so it keeps one LoopState per loop (main chat, each subagent) and
// feeds each call to noteCall; a verdict becomes a short note appended to that
// tool result. Three patterns: the same call again and again ('repeat'), a
// test/build run re-run with no edit and the same outcome ('tests-no-edit'),
// and one call keeps coming back among the recent ones ('cycle'). Pure: no
// engine, no I/O, no clock; the state is plain JSON data and is never mutated.

import { rerunKey } from './archive.ts';
import { isTestOrBuildCommand } from './trim.ts';

export type LoopSettings = {
  /** The same call key this many times in a row (ignoring calls with no key) -> 'repeat'. */
  repeatAt: number;
  /** Test/build runs with no edit between them, this many in a row with the same outcome -> 'tests-no-edit'. */
  testsAt: number;
  /** Within the last `window` keyed calls, one key seen `cycleAt` times or more -> 'cycle'. */
  window: number;
  cycleAt: number;
  /** After any verdict, no further verdict for this many calls. */
  cooldown: number;
};

export const DEFAULT_LOOP_SETTINGS: LoopSettings = { repeatAt: 3, testsAt: 2, window: 8, cycleAt: 4, cooldown: 5 };

export type LoopCall = {
  tool: string;
  input: Record<string, unknown>;
  isError?: boolean;
  /** Result text (may be long; only a fingerprint is kept). */
  output?: string;
};

export type LoopVerdict = {
  kind: 'repeat' | 'tests-no-edit' | 'cycle';
  key: string;
  count: number;
  note: string;
};

export type LoopState = {
  /** The last `window` keyed calls, oldest first. */
  recent: string[];
  /** The run of the same key among keyed calls. */
  run: { key: string; count: number } | null;
  /** The run of identical test/build outcomes since the last edit. */
  tests: { key: string; fingerprint: string; count: number } | null;
  /** Calls left in which no verdict is given. */
  cooldown: number;
};

export function newLoopState(): LoopState {
  return { recent: [], run: null, tests: null, cooldown: 0 };
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

function atLeast(value: number, min: number): number {
  return Number.isFinite(value) ? Math.max(min, Math.floor(value)) : min;
}

/** The call's key: rerunKey, with a Read's offset/limit told apart. */
function callKey(tool: string, input: Record<string, unknown>): string | undefined {
  const key = rerunKey(tool, input);
  if (key === undefined || tool !== 'Read') return key;
  const part = (v: unknown): string => (typeof v === 'number' || typeof v === 'string' ? String(v) : '');
  const offset = part(input.offset);
  const limit = part(input.limit);
  return offset || limit ? `${key}@${offset}:${limit}` : key;
}

/** FNV-1a over the text with its digits removed (timings and counts differ run to run). */
function hashWithoutDigits(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 48 && code <= 57) continue;
    h = Math.imul(h ^ code, 0x01000193) >>> 0;
  }
  return h.toString(16);
}

function fingerprint(call: LoopCall): string {
  return `${call.isError === true ? 'E' : 'O'}:${hashWithoutDigits(call.output ?? '')}`;
}

/** A test / build run, also through a package runner (`npx vitest`, `bunx jest`, `pnpm exec tsc`). */
function isTestRun(command: string): boolean {
  return isTestOrBuildCommand(command) || isTestOrBuildCommand(command.replace(/\b(?:npx|bunx|(?:pnpm|yarn)\s+exec)\s+(?:--?\S+\s+)*/g, ''));
}

function note(kind: LoopVerdict['kind'], key: string, count: number, window: number): string {
  const label = key.slice(0, 80);
  const body =
    kind === 'repeat'
      ? `You ran ${label} ${count} times in a row with no change in between. Its result will not differ. Stop, state what you learned, and try a different approach or ask.`
      : kind === 'tests-no-edit'
        ? `${label} gave the same result ${count} times with no edit in between. Re-running will not change it: read the failure, change the code, then run it again.`
        : `You keep returning to ${label} (${count} of the last ${window} calls). Summarise what you know in two lines and pick a different next step.`;
  return `<loop-note>Loop guard (${kind}): ${body}</loop-note>`;
}

/** Records one finished call; returns the new state and a verdict when a loop is seen. */
export function noteCall(
  state: LoopState,
  call: LoopCall,
  settings: LoopSettings = DEFAULT_LOOP_SETTINGS,
): { state: LoopState; verdict?: LoopVerdict } {
  const repeatAt = atLeast(settings.repeatAt, 2);
  const testsAt = atLeast(settings.testsAt, 2);
  const cycleAt = atLeast(settings.cycleAt, 2);
  const window = atLeast(settings.window, 1);
  const cooldown = atLeast(settings.cooldown, 0);

  const next: LoopState = {
    recent: [...state.recent],
    run: state.run ? { ...state.run } : null,
    tests: state.tests ? { ...state.tests } : null,
    cooldown: state.cooldown,
  };

  const isEdit = EDIT_TOOLS.has(call.tool);
  const key = isEdit ? undefined : callKey(call.tool, call.input);
  if (!isEdit && key === undefined) return { state: next }; // no key, not an edit: ignored entirely

  // Keyed and edit calls both use up the cooldown.
  const suppressed = next.cooldown > 0;
  next.cooldown = Math.max(0, next.cooldown - 1);

  if (key === undefined) {
    // An edit: the runs start over, the cycle window too (edit, test, edit, test is work, not a loop).
    next.run = null;
    next.tests = null;
    next.recent = [];
    return { state: next };
  }

  next.run = next.run && next.run.key === key ? { key, count: next.run.count + 1 } : { key, count: 1 };
  next.recent.push(key);
  if (next.recent.length > window) next.recent.splice(0, next.recent.length - window);

  let testsCount = 0;
  const command = call.input.command;
  if (call.tool === 'Bash' && typeof command === 'string' && isTestRun(command)) {
    const fp = fingerprint(call);
    const prev = next.tests;
    const same = prev !== null && prev.key === key && prev.fingerprint === fp;
    testsCount = same ? prev.count + 1 : 1;
    next.tests = { key, fingerprint: fp, count: testsCount };
  }

  let verdict: LoopVerdict | undefined;
  if (testsCount >= testsAt) {
    verdict = { kind: 'tests-no-edit', key, count: testsCount, note: note('tests-no-edit', key, testsCount, window) };
  } else if (next.run.count >= repeatAt) {
    verdict = { kind: 'repeat', key, count: next.run.count, note: note('repeat', key, next.run.count, window) };
  } else {
    const seen = next.recent.filter((k) => k === key).length;
    if (seen >= cycleAt) verdict = { kind: 'cycle', key, count: seen, note: note('cycle', key, seen, window) };
  }

  if (!verdict || suppressed) return { state: next };
  next.cooldown = cooldown;
  return { state: next, verdict };
}
