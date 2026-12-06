// Claim check: "tests pass" at the end of an answer is only worth the run
// behind it. The mod sees every finished tool call, so it keeps one ClaimTrack
// per agent (main chat, each subagent): an edit moves lastEdit, a check call
// moves lastOk or lastFail, and claimNote decides at the end of the turn
// whether a pass claim in the answer is backed by a check that ran after the
// last edit. Three notes: no check ran, the last check failed, or files were
// edited after the last successful check. Pure: no engine, no I/O, no clock;
// the track is plain JSON data and is mutated in place, one entry per call.
// Every function also runs on whatever a hook is handed, so arguments are
// type-checked and text is cut before any regex sees it.

export type ClaimTrack = { step: number; lastEdit?: number; lastOk?: number; lastFail?: number };

export function newClaimTrack(): ClaimTrack {
  return { step: 0 };
}

/** Text longer than this is cut: a shell command or an answer never needs more, a hook must not stall. */
const MAX_TEXT = 200_000;

/** A string argument, cut to `MAX_TEXT`; anything that is not a string reads as empty. */
function textOf(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) : value;
}

/** Whether a value is a plain object, as a hook's input or track should be. */
function isRecord(value: unknown): boolean {
  return typeof value === 'object' && value !== null;
}

/** A field of a tool input; a missing or non-object input has none. */
function fieldOf(input: unknown, key: string): unknown {
  if (!isRecord(input)) return undefined;
  return (input as Record<string, unknown>)[key];
}

/** A step recorded on a track; a malformed track has none. */
function stepOf(track: unknown, key: 'lastEdit' | 'lastOk' | 'lastFail'): number | undefined {
  const value = fieldOf(track, key);
  return typeof value === 'number' ? value : undefined;
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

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

function isCheckScript(script: string): boolean {
  return CHECK_SCRIPTS.has(script) || script.startsWith('test:') || script.startsWith('check:');
}

/** `scripts/check.sh` as a command of its own or after `sh`/`bash`. */
function isCheckScriptPath(word: string): boolean {
  return word === 'scripts/check.sh' || word === './scripts/check.sh';
}

/** `vitest`, `cargo test`, `go vet`, `make lint`, `sh scripts/check.sh`, `walls check`. */
function isCheckWord(tokens: readonly string[], at: number): boolean {
  const head = tokens[at] ?? '';
  if (BARE_CHECKS.has(head)) return true;
  const sub = tokens[at + 1] ?? '';
  const subs = SUB_CHECKS.get(head);
  if (subs !== undefined && subs.includes(sub)) return true;
  if (head === 'sh' || head === 'bash') return isCheckScriptPath(sub);
  return isCheckScriptPath(head);
}

/** `npm test`, `npm run <s>`, `pnpm [run] <s>`, `yarn [run] <s>`, `bun run <s>` with a check script. */
function isPackageCheck(tokens: readonly string[], at: number): boolean {
  const head = tokens[at] ?? '';
  const sub = tokens[at + 1] ?? '';
  const script = tokens[at + 2] ?? '';
  if (head === 'npm') return sub === 'test' || sub === 't' || (sub === 'run' && isCheckScript(script));
  if (head === 'bun') return sub === 'run' && isCheckScript(script);
  if (head === 'pnpm' || head === 'yarn') return sub === 'run' ? isCheckScript(script) : isCheckScript(sub);
  return false;
}

/**
 * One command segment: any number of leading env assignments and one runner
 * word with its flags are dropped, then what is left has to start with a check
 * (`rg vitest` and `cat tests/a.test.ts` only mention one).
 */
function isCheckSegment(segment: string): boolean {
  const tokens = segment.split(/\s+/).filter((token) => token !== '');
  let at = 0;
  while (at < tokens.length && ENV_ASSIGN.test(tokens[at] ?? '')) at++;
  const runner = tokens[at] ?? '';
  if (EXEC_RUNNERS.has(runner) && tokens[at + 1] === 'exec') at += 2;
  else if (RUNNERS.has(runner)) at++;
  while (at < tokens.length && (tokens[at] ?? '').startsWith('-')) at++;
  return isCheckWord(tokens, at) || isPackageCheck(tokens, at);
}

/** Whether a shell command runs tests, a type check, a linter, a build or a project check. */
export function isCheckCommand(command: string): boolean {
  return textOf(command)
    .split(/&&|\|\||;|\|/)
    .some((segment) => isCheckSegment(segment));
}

/** My Simple Shell: `mcp__my-simple-shell__start_run`, `..._get_run`, or a bare `start_run`. */
function isRunTool(tool: string): boolean {
  return tool.endsWith('start_run') || tool.endsWith('get_run');
}

const EXIT_CODE_LINE = /^Exit code [1-9]\d*/m;
const EXIT_CODE_ANY = /exit code [1-9]\d*/i;
const RUN_EXIT_CODE = /"exitCode"\s*:\s*(-?\d+)/;
const RUN_STATE = /"state"\s*:\s*"([^"]+)"/;

/**
 * The outcome of a check call, from its result text; undefined when the call is
 * not a check or the run is still going. Bash reports failures as "Exit code N";
 * My Simple Shell as a JSON run record where a number wins over the state.
 */
export function checkOutcome(tool: string, result: string): boolean | undefined {
  if (typeof tool !== 'string') return undefined;
  const out = textOf(result);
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

/**
 * Records one finished call on the agent's track. Every call advances the step;
 * an edit-like call moves lastEdit, a check moves lastOk or lastFail when its
 * outcome is known. A `get_run` call is always a check result of an earlier
 * `start_run`, so it needs no command of its own.
 */
export function noteToolCall(track: ClaimTrack, tool: string, input: Record<string, unknown>, result: string): void {
  if (!isRecord(track)) return;
  const step = (typeof track.step === 'number' ? track.step : 0) + 1;
  track.step = step;
  if (typeof tool !== 'string') return;
  if (EDIT_TOOLS.has(tool)) {
    track.lastEdit = step;
    return;
  }
  const command = fieldOf(input, 'command');
  const isCheck =
    tool.endsWith('get_run') || (typeof command === 'string' && isCheckCommand(command) && (tool === 'Bash' || isRunTool(tool)));
  if (!isCheck) return;
  const outcome = checkOutcome(tool, result);
  if (outcome === true) track.lastOk = step;
  else if (outcome === false) track.lastFail = step;
}

/**
 * Pass claims, English and Russian. `green`, `pass` and `passed` only count as
 * whole words (`protests are green` is no claim). A word elsewhere in the
 * answer (`fail`, `падает`) does not cancel one: an answer may say "one failed
 * earlier, now all pass". Only a negation in front of a match does.
 */
const PASS_CLAIMS: readonly RegExp[] = [
  /\btests?\b\s+(?:are\s+)?pass(?:es|ed|ing)?\b/gi,
  /\ball\s+\d+\s+tests?\b/gi,
  /\b\d+\s+tests?\s+pass(?:es|ed)?\b/gi,
  /\b\d+\s*\/\s*\d+\s+(?:tests?\s+)?pass(?:es|ed)?\b/gi,
  /\b(?:typechecks?|type\s+checks?|tsc|lint|eslint|clippy|build|checks?)\b\s+(?:all\s+)?(?:pass(?:es|ed)?|are\s+clean|is\s+clean|clean)\b/gi,
  /\bexit(?:ed)?\s+(?:with\s+)?(?:code\s+)?0\b/gi,
  /\btests?\b\s+(?:are\s+)?green\b/gi,
  /\ball\s+green\b/gi,
  /тест\S*\s+проход/gi,
  /тест\S*\s+прош/gi,
  /проверк\S*\s+(?:все\s+)?прош/gi,
  /проходят/gi,
  /прошли/gi,
  /код\s+выхода\s+0/gi,
  /зелён/gi,
  /зелен/gi,
];

/** The characters checked in front of a match, and the words that cancel it. */
const NEGATION_WINDOW = 12;
const NEGATIONS: readonly RegExp[] = [/not\s/i, /n't\s/i, /не\s/i, /never\s/i];

function isNegated(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - NEGATION_WINDOW), index);
  return NEGATIONS.some((negation) => negation.test(before));
}

/** Whether the text claims tests, checks, a type check, lint or a build pass. */
export function claimsPass(text: string): boolean {
  const body = textOf(text);
  if (body === '') return false;
  for (const claim of PASS_CLAIMS) {
    for (const match of body.matchAll(claim)) {
      if (!isNegated(body, match.index)) return true;
    }
  }
  return false;
}

const NOTE_HEAD = 'This answer says the checks pass, but ';
const NOTE_TAIL = ' Treat the claim as unverified until a check run passes.';
const NO_CHECK = 'this agent ran no check that succeeded.';

function note(body: string): string {
  return `<claim-note>${NOTE_HEAD}${body}${NOTE_TAIL}</claim-note>`;
}

/**
 * The note to append to an answer whose pass claim is not backed by a run, or
 * undefined when the claim is fine. A successful check after the last edit is
 * enough, even if a later check failed; with an edit after the last successful
 * check the "edited after" form wins over a later failure.
 */
export function claimNote(track: ClaimTrack, answer: string): string | undefined {
  if (!claimsPass(answer)) return undefined;
  const lastEdit = stepOf(track, 'lastEdit');
  const lastOk = stepOf(track, 'lastOk');
  const lastFail = stepOf(track, 'lastFail');
  if (lastOk !== undefined && (lastEdit === undefined || lastOk > lastEdit)) return undefined;
  if (lastOk === undefined) {
    if (lastFail === undefined) return note(NO_CHECK);
    return note(`the last check run of this agent failed (step ${lastFail}) and none succeeded after it.`);
  }
  if (lastEdit === undefined) return undefined;
  return note(`files were edited (step ${lastEdit}) after the last successful check (step ${lastOk}).`);
}
