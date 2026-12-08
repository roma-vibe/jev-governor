// Claim check, tool calls: what one finished call means for a claim. An edit of code arms it (a doc or
// scratch edit does not); a check run (Bash, My Simple Shell, or the mcp-recipes `my-simple-shell/run`
// and `/wait` recipes) passes or fails; a page read, screenshot or image read is a look at the app; and a
// probe (a read-only shell command, a My Simple Shell call, another MCP tool) is evidence for a plain
// "проверил / works" claim. A failed call is no evidence. Pure: no engine, no I/O.
// Replay of 22 owner sessions (3-7 Dec 2026): 42 of 103 firm notes were backed by such calls.

import { isCheckCommand, isProbeCommand } from './claimcmd.ts';
import { isDocPath, isShellEdit } from './shelledit.ts';
import { isLookCall } from './claimverify.ts';

export type CallKind = 'edit' | 'look' | 'ok' | 'fail' | 'probe' | undefined;

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const IMAGE = /\.(?:png|jpe?g|webp|gif)$/i;

const EXIT_CODE_LINE = /^Exit code [1-9]\d*/m;
const EXIT_CODE_ANY = /exit code [1-9]\d*/i;
const RUN_EXIT_CODE = /"exitCode"\s*:\s*(-?\d+)/;
const RUN_STATE = /"state"\s*:\s*"([^"]+)"/;

/** MCP servers whose calls show nothing about the work: the desktop app, the corporation, memory, widgets. */
const NO_EVIDENCE = /^mcp__(?:ccd_|corpags__|mnema-memory__|visualize__|scheduled-tasks__|jev-governor__|mcp-recipes__find$|mcp-registry__)/;
/** Browser and screen servers: only a read or a screenshot of them is evidence (a click or navigation sees nothing). */
const LOOK_SERVER = /claude_browser|claude-in-chrome|playwright|puppeteer|chrome-devtools|computer-use/i;
/** mcp-recipes recipes of servers that show nothing about the work. */
const NO_EVIDENCE_RECIPE = /^(?:corpags|mnema-memory)\//;

function fieldOf(input: unknown, key: string): unknown {
  return typeof input === 'object' && input !== null ? (input as Record<string, unknown>)[key] : undefined;
}

/** My Simple Shell: `mcp__my-simple-shell__start_run`, `..._get_run`, or a bare `start_run`. */
function isRunTool(tool: string): boolean {
  return tool.endsWith('start_run') || tool.endsWith('get_run');
}

/**
 * The outcome of a check call, from its result text; undefined when the call is not a check or the run is
 * still going. Bash reports failures as "Exit code N"; My Simple Shell as a JSON run record where a number
 * wins over the state.
 */
export function checkOutcome(tool: string, result: string): boolean | undefined {
  if (typeof tool !== 'string') return undefined;
  const out = typeof result === 'string' ? (result.length > 200_000 ? result.slice(0, 200_000) : result) : '';
  if (tool === 'Bash') return EXIT_CODE_LINE.test(out) || EXIT_CODE_ANY.test(out) ? false : true;
  if (!isRunTool(tool)) return undefined;
  const code = RUN_EXIT_CODE.exec(out);
  if (code !== null) {
    const digits = code[1];
    if (digits !== undefined) return Number(digits) === 0;
  }
  const state = RUN_STATE.exec(out)?.[1];
  if (state === 'succeeded') return true;
  if (state === 'failed') return false;
  return undefined;
}

/** Recipe arguments come as an object or as a JSON string. */
function argsOf(input: unknown): Record<string, unknown> {
  let args = fieldOf(input, 'args');
  if (typeof args === 'string' && args.length < 200_000) {
    try {
      args = JSON.parse(args);
    } catch {
      args = undefined;
    }
  }
  return typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {};
}

/**
 * An mcp-recipes call that runs or waits for a My Simple Shell run, as the run tool it stands for:
 * `my-simple-shell/run` is `start_run` with its command, `my-simple-shell/wait` (or a raw `get_run`) is `get_run`.
 */
export function recipeAsRun(tool: string, input: unknown): { tool: string; input: Record<string, unknown> } | undefined {
  if (tool !== 'mcp__mcp-recipes__run') return undefined;
  const recipe = fieldOf(input, 'recipe');
  const server = fieldOf(input, 'server');
  const raw = fieldOf(input, 'tool');
  const args = argsOf(input);
  if (recipe === 'my-simple-shell/run' || (server === 'my-simple-shell' && raw === 'start_run')) {
    return { tool: 'mcp__my-simple-shell__start_run', input: { command: args.command } };
  }
  if (recipe === 'my-simple-shell/wait' || (server === 'my-simple-shell' && raw === 'get_run')) {
    return { tool: 'mcp__my-simple-shell__get_run', input: {} };
  }
  return undefined;
}

/** Whether an MCP call (not a run) can back a claim: a successful call of a server that shows real state. */
function isEvidenceMcp(tool: string, input: unknown): boolean {
  if (!tool.startsWith('mcp__') || NO_EVIDENCE.test(tool) || LOOK_SERVER.test(tool)) return false;
  if (tool === 'mcp__mcp-recipes__run') {
    const recipe = fieldOf(input, 'recipe');
    const server = fieldOf(input, 'server');
    const name = typeof recipe === 'string' ? recipe : typeof server === 'string' ? `${server}/` : '';
    return !NO_EVIDENCE_RECIPE.test(name);
  }
  return true;
}

/** What a finished call means for a claim; `failed` is the engine's error flag for the call. */
export function callKind(tool: string, input: Record<string, unknown>, result: string, failed = false): CallKind {
  if (typeof tool !== 'string') return undefined;
  if (EDIT_TOOLS.has(tool)) {
    if (failed) return undefined;
    const path = fieldOf(input, 'file_path') ?? fieldOf(input, 'notebook_path');
    return isDocPath(path) ? undefined : 'edit';
  }
  if (isLookCall(tool, input)) return failed ? undefined : 'look';
  if (tool === 'Read') return !failed && IMAGE.test(String(fieldOf(input, 'file_path') ?? '')) ? 'look' : undefined;
  const run = recipeAsRun(tool, input) ?? { tool, input };
  const command = fieldOf(run.input, 'command');
  if (run.tool === 'Bash') {
    if (typeof command !== 'string') return undefined;
    const ok = !failed && checkOutcome('Bash', result) === true;
    if (isCheckCommand(command)) return ok ? 'ok' : 'fail';
    if (isShellEdit(command)) return ok ? 'edit' : undefined;
    return ok && isProbeCommand(command) ? 'probe' : undefined;
  }
  if (isRunTool(run.tool)) {
    // A call the engine marks failed with no run record (bad arguments, a time-out) ran nothing.
    const outcome = checkOutcome(run.tool, result);
    const isCheck = run.tool.endsWith('get_run') || (typeof command === 'string' && isCheckCommand(command));
    if (isCheck) return outcome === true ? 'ok' : outcome === false ? 'fail' : undefined;
    return outcome === true && !failed && run.tool.startsWith('mcp__') ? 'probe' : undefined;
  }
  return !failed && isEvidenceMcp(tool, input) ? 'probe' : undefined;
}
