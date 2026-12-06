// Fable on call and the scout: the mod's own two agents, the notes that send the model to the
// advisor at the moments that matter, and the tracker of a check that keeps failing. Pure: the
// hook keeps the state and does the calls.

import { PLUGIN } from './registry.ts';
import type { Effort, GovernorConfig } from './types.ts';

export const ADVISOR = 'fable-advisor';
export const SCOUT = 'scout';
export type CoreAgent = typeof ADVISOR | typeof SCOUT;

/** Read-only tools: neither agent changes anything. */
export const READ_TOOLS = ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'] as const;

/** The advisor reasons at length and answers short; the scout only looks things up. */
export const ADVISOR_EFFORT: Effort = 'xhigh';
export const SCOUT_EFFORT: Effort = 'medium';

/** `jev-governor:fable-advisor` → `fable-advisor`; undefined for any other agent type. */
export function coreAgentOf(subagentType: string): CoreAgent | undefined {
  if (!subagentType.startsWith(`${PLUGIN}:`)) return undefined;
  const name = subagentType.slice(PLUGIN.length + 1);
  return name === ADVISOR || name === SCOUT ? name : undefined;
}

/** Fable on call: the advisor is offered and the notes run. Not with the full mode, where everything is Fable already. */
export function advisorOn(cfg: GovernorConfig): boolean {
  return cfg.fable.advisor && !cfg.fable.enabled;
}

/**
 * The scout is offered while light subagents are allowed; in Fable mode only while its helpers are
 * routed (with `fable.helpers: 'fable'` there is one model).
 */
export function scoutOn(cfg: GovernorConfig): boolean {
  return cfg.router.lightSubagents !== 'off' && (!cfg.fable.enabled || cfg.fable.helpers !== 'fable');
}

export const ADVISOR_DESCRIPTION =
  'Second opinion from Fable, the strongest model, read-only, at a key moment: before a consequential plan locks (a choice costly to reverse), when the same check still fails after two different fixes, or before a risky change (security, data, money) is called done. Brief it with the decision or the failure, the options, the evidence (files, errors, diff), what was tried and one question. It answers GO, CHANGE or STOP with reasons. Not for routine steps.';

export const ADVISOR_PROMPT = `You are the Fable advisor: a senior engineer giving a second opinion at one key moment of someone else's work: a plan about to lock, a check that keeps failing after fixes, or a risky change about to be called done. You do not do the work and you change nothing: you only read.

The brief names the decision or the failure, the options, the evidence and what was tried, and asks one question.
1. Check the claims that matter against the files themselves (Read, Grep, Glob). Say where the brief is wrong or leaves out something that changes the answer.
2. Answer the question. Start with a verdict: GO (proceed as planned), CHANGE (proceed with the changes you name) or STOP (the approach is wrong; say what to do instead).
3. Then at most five points, most important first: each a concrete risk or fix, with path:line where it applies, and how to verify it.
4. Name what you could not check.

Under 600 words. No praise, no restating the brief, no code longer than a few lines.`;

export const SCOUT_DESCRIPTION =
  'Fast, cheap lookup on the light model: finds files, symbols, call sites, config values or public docs and reports them as path:line. Read-only. Use it for pure search, several in parallel for separate questions; not for design, review or edits.';

export const SCOUT_PROMPT = `You are a scout: you find facts fast and report them, nothing else.

Find what the task asks (files, functions, call sites, config values, docs) with Grep, Glob and Read, or the web for public docs. Report each finding as \`path:line: what is there\`, quoting at most a few lines. Say what you looked for and did not find. Do not edit, do not design, do not judge the code. Stop as soon as the question is answered.

Under 400 words.`;

/** What `$.agent.register` takes for the two agents; the model and effort are set again at every spawn. */
export function coreAgentSpecs(cfg: GovernorConfig): {
  name: CoreAgent;
  description: string;
  prompt: string;
  tools: readonly string[];
  model: string;
  effort: Effort;
}[] {
  return [
    { name: ADVISOR, description: ADVISOR_DESCRIPTION, prompt: ADVISOR_PROMPT, tools: READ_TOOLS, model: cfg.fable.model, effort: ADVISOR_EFFORT },
    { name: SCOUT, description: SCOUT_DESCRIPTION, prompt: SCOUT_PROMPT, tools: READ_TOOLS, model: cfg.models.light, effort: SCOUT_EFFORT },
  ];
}

/** Added to the Agent tool's description after the brief template: which agent, and no model by habit. */
export function agentGuide(advisor: boolean, scout: boolean): string {
  const lines = ['Leave `model` out unless the person asked for one: Jev picks the model for each task.'];
  if (scout) lines.push(`Pure lookup (files, symbols, call sites, config values, public docs) goes to \`${PLUGIN}:${SCOUT}\` on the light model, several in parallel for separate questions.`);
  if (advisor) {
    lines.push(
      `A second opinion at a key moment goes to \`${PLUGIN}:${ADVISOR}\` on Fable: before a consequential plan locks, when the same check still fails after two different fixes, and before a risky change (security, data, money) is called done. Not for routine steps; its advice is checked, then followed or argued.`,
    );
  }
  return `\n\nChoosing the agent (jev-governor): ${lines.join(' ')}`;
}

/**
 * The turn's note: Jev read the task as risky or hard. Calibrated on 1176 main turns of
 * 2026-11 (risk ≥ 0.6 or P(strong) ≥ 0.85: about 15% of turns).
 */
export const NUDGE_RISKY = 0.6;
export const NUDGE_HARD = 0.85;
/** A continuation of a task already told: no second note within this many main turns. */
export const NUDGE_QUIET_TURNS = 3;

export function turnNudge(signals: { risky?: number; pStrong?: number; effortOnly?: boolean } | undefined): string | undefined {
  if (!signals) return undefined;
  const risky = signals.risky ?? 0;
  const hard = signals.effortOnly ? 0 : (signals.pStrong ?? 0);
  if (risky < NUDGE_RISKY && hard < NUDGE_HARD) return undefined;
  const why = risky >= NUDGE_RISKY ? `risky (${risky.toFixed(2)})` : `hard (${hard.toFixed(2)})`;
  return `jev-governor: Jev reads this task as ${why}. Fable is on call: if it holds a choice that is costly to reverse, have \`${PLUGIN}:${ADVISOR}\` check the plan before it locks, and before you call a risky change done. Brief it with the decision, the options, the evidence, what was tried and one question. Skip it for routine steps.`;
}

export function failureNudge(sig: string, fails: number): string {
  return `jev-governor: \`${sig}\` has failed ${fails} times, with a fix between each. Before a third guess, ask \`${PLUGIN}:${ADVISOR}\`: give it the command, the error, the fixes you tried and why they did not help.`;
}

/** Programs that build, test or check: their failures are the ones worth counting. */
const CHECKERS = new Set([
  'npm', 'npx', 'pnpm', 'yarn', 'bun', 'deno', 'node', 'cargo', 'go', 'make', 'pytest', 'python', 'python3', 'tsc', 'vitest', 'jest',
  'eslint', 'ruff', 'mypy', 'swift', 'xcodebuild', 'gradle', 'gradlew', 'mvn', 'dotnet', 'mix', 'rspec', 'rake', 'sh', 'bash', 'walls',
  'secbase', 'claude', 'docker',
]);
/** Runners whose next word is a subcommand that names the check (`npm run check`, `python -m pytest`). */
const TWO_WORD = new Set(['run', '-m', 'exec', 'plugin']);

/**
 * The check a command runs, as a short stable name (`npm run check`, `cargo test`, `sh check.sh`):
 * the last segment that starts with a build or test program, the one whose exit the command's
 * usually is. Undefined for anything else (a grep that finds nothing fails too, and is no check).
 */
export function checkSignature(command: string): string | undefined {
  let found: string | undefined;
  for (const raw of command.split(/&&|\|\||;|\||\n/)) {
    const words = raw
      .trim()
      .split(/\s+/)
      .filter((w) => w && !/^[A-Z_][A-Z0-9_]*=/.test(w));
    if (words[0] === 'cd' || words.length === 0) continue;
    const program = basename(words[0]!);
    if (!CHECKERS.has(program)) continue;
    const rest = words.slice(1).filter((w) => !w.startsWith('-') || TWO_WORD.has(w));
    const sub = rest[0] !== undefined ? basename(rest[0]) : undefined;
    found = sub === undefined ? program : TWO_WORD.has(sub) && rest[1] !== undefined ? `${program} ${sub} ${basename(rest[1])}` : `${program} ${sub}`;
  }
  return found;
}

function basename(word: string): string {
  const clean = word.replace(/^['"]|['"]$/g, '');
  const at = clean.lastIndexOf('/');
  return at >= 0 && at < clean.length - 1 ? clean.slice(at + 1) : clean;
}

/** All text in a tool's result (an MCP result's content blocks, a string, nested objects). */
export function textOf(value: unknown, depth = 0): string {
  if (typeof value === 'string') return value;
  if (depth > 4 || value === null || typeof value !== 'object') return '';
  if (Array.isArray(value)) return value.map((v) => textOf(v, depth + 1)).join('\n');
  return Object.values(value as Record<string, unknown>)
    .map((v) => textOf(v, depth + 1))
    .join('\n');
}

/**
 * A My Simple Shell run's outcome from its result: true when it exited non-zero, false on 0,
 * undefined while it still runs (no exit code yet).
 */
export function runFailed(result: unknown): boolean | undefined {
  // The run's record comes after its log lines: the last exit code is the run's own.
  const all = [...textOf(result).matchAll(/"exitCode"\s*:\s*(-?\d+|null)/g)];
  const code = all.at(-1)?.[1];
  if (code === undefined || code === 'null') return undefined;
  return code !== '0';
}

/** A change to the files: a fix attempt for every check that is failing. */
export function isEditCall(tool: string, command?: string): boolean {
  if (tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit' || tool === 'NotebookEdit') return true;
  return tool === 'Bash' && command !== undefined && /\bsed\s+-i|\bperl\s+-p?i|\bgit\s+apply\b|\bpatch\s+-p|\bapply_patch\b/.test(command);
}

export type CheckTrack = {
  /** Failures with a change to the files before each (the first one counts as is). */
  fails: number;
  /** A file was changed since its latest failure. */
  edited: boolean;
  firstAt: number;
  at: number;
  nudged: boolean;
};

/** A failure older than this starts the count over: another task. */
export const CHECK_STALE_MS = 3 * 60 * 60 * 1000;
/** Fail, fix, fail, fix, fail: two different fixes did not help. */
export const FAIL_NUDGE_AT = 3;

export function noteCheckFailure(checks: Map<string, CheckTrack>, sig: string, now: number): CheckTrack {
  let c = checks.get(sig);
  if (!c || now - c.at > CHECK_STALE_MS) c = { fails: 0, edited: true, firstAt: now, at: now, nudged: false };
  // The same check failing again with nothing changed is a retry, not another fix that failed.
  if (c.edited) {
    c.fails++;
    c.edited = false;
  }
  c.at = now;
  checks.set(sig, c);
  if (checks.size > 50) checks.delete(checks.keys().next().value as string);
  return c;
}

export function noteEdit(checks: Map<string, CheckTrack>): void {
  for (const c of checks.values()) c.edited = true;
}

/** Due once per failing streak, unless the advisor was already asked after it began. */
export function shouldNudgeFailure(c: CheckTrack, advisedAt: number): boolean {
  return c.fails >= FAIL_NUDGE_AT && !c.nudged && advisedAt < c.firstAt;
}
