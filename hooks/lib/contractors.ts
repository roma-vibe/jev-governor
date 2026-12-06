// Contractor pipeline (`contractors.pipeline`, off by default): code is written by the paid-for
// contractors of other providers (Mistral Vibe, Grok) behind a test gate, so Claude and Codex
// spend tokens only on the tests and the gate. The Agent tool's description carries the recipe;
// the main chat that starts writing code itself is reminded once per turn. Pure: the hook keeps
// the per-turn state.
//
// Measured 2026-11-25 on two hard specs with hidden tests (cron with L/W/#, 211 cases; a
// spreadsheet evaluator with cycles and error order, 396 cases), prices at API list rates:
// - Opus alone: 100% at $0.38 and $0.77 per spec.
// - Vibe on its default model, spec only: 95.7%, 48.8%, 100%, 42.8%; the broken ones passed
//   every public example.
// - Vibe on DeepSeek V4.1 Flash: 8 of 8 runs finished, $0.05-0.16 each (~$0.10, 3.3 min); 7 of 8
//   at 100%, two at 99.6% and 99.8%. The test gate caught one, a review the other (Haiku for
//   $0.04 and Codex Sol in read mode both named the exact rule). Fed back to the same run.
//   GLM 5.3: 4 of 4 at 100% but $0.23-0.87. Grok: 100% on cron in 11 min, hung on the other.
// - Tests by Codex Sol in read mode or by Haiku (~$0.07) had every expected value right and
//   caught every planted bug; tests by Vibe had 2 of 40 expected values wrong.
// - So a spec costs ~$0.2-0.3 instead of $0.77, Claude's share ~$0.11 (Haiku tests and review),
//   or none with Sol for both; contractors' total tokens are 10-30 times Opus's, mostly cache reads.
//
// 0.3.34: a contractor out of limit (read from Corpags results) is skipped until it resets, and with
// all of them out the pipeline runs on Claude alone (our limits are about ten times theirs): Sonnet
// tests, Haiku code, Sonnet review. Vibe starts every new module on DeepSeek and moves to GLM after
// two DeepSeek rounds on the same module.

import { ladderRungs, rungLabel } from './ladder.ts';
import type { GovernorConfig } from './types.ts';

/** Mistral Vibe's model for code: 8 of 8 runs finished, ~$0.10 each, a fifth of GLM 5.3's price at the same results. */
export const VIBE_CODER_MODEL = 'deepseek-v4-1-flash-1017';
/** Vibe's second model for a module DeepSeek failed twice: 4 of 4 runs at 100%, at $0.23-0.87. */
export const VIBE_FALLBACK_MODEL = 'zai-glm-5-3';
/** DeepSeek rounds on one module (first try and fix rounds) before the mod moves it to GLM. */
export const DEEPSEEK_ROUNDS = 2;
/** Vibe rounds on one module before the note sends it down the order (Grok, Sol, Claude). */
export const VIBE_ROUNDS = 4;

export function pipelineOn(cfg: GovernorConfig): boolean {
  return cfg.contractors.pipeline;
}

/** The recipe, as the owner switched it on: who writes what, and what to use when a contractor's limit is used up. */
export const PIPELINE_RECIPE = `Contractor pipeline (on in the jev-governor settings): code with a clear spec is written by the contractors of other providers, not by you or a Claude coder subagent, behind a test gate. Use those with limit left: Corpags \`limits\` once per task, and the mod tells you when a contractor hits its limit and what to use instead. Our Claude limits are about ten times theirs, so with every contractor out the pipeline runs on Claude alone.
1. Tests first, from the spec: a Haiku subagent, or Codex Sol in mode \`read\` returning the whole test file in its reply; with no contractor left, a Sonnet subagent. Never Vibe or Grok: their expected values were wrong. Cases print \`FAIL <label> — expected … got …\` and the file exits non-zero on any failure.
2. Code, in this order for each module, skipping a contractor at its limit: Vibe (Corpags \`delegate\` to \`vibe\` in mode \`write\`, model \`${VIBE_CODER_MODEL}\`) for the first try and one fix round; then Vibe on \`${VIBE_FALLBACK_MODEL}\` (the mod switches the third round itself); then Grok (slow, 10+ min, one module); then Codex Sol; with every contractor out, a Haiku subagent, its failures back to the same agent once (SendMessage), then a Sonnet subagent. The spec and the test file are committed in its folder, and the code must pass those tests without special-casing their inputs. Every new module starts again at the top. Vibe runs no commands and Grok's own "tests pass" is no evidence: you run the tests and the project's check yourself.
3. A failure goes back to the same coder (\`previous\` = its run id) with the failing lines, then down the order of step 2.
4. Code that passes gets one review against the spec before you call it done: Codex Sol in mode \`read\` or a Haiku subagent; without Codex, a Sonnet subagent. Money, sign-in, data or security code: Sol, or an Opus subagent without Codex. Tell it the tests pass and ask only for spec rules the code breaks, each with an input and the expected value. Real findings go back as in step 3; the tests missed one bug in eight runs and both reviewers found it.
Keep for yourself: small edits, glue across many files, and work that needs the project's wider context or has no testable spec.`;

/**
 * The model ladder (`contractors.ladder`): the same order Corpags puts in every brief (its
 * EXECUTOR_LADDER), cut to what the main chat does with the mod's tools.
 */
export const LADDER_RECIPE = `Model ladder (on in the jev-governor settings): code with a testable spec goes from the cheapest coder up, behind tests the strong model wrote. Corpags \`limits\` once per task; the mod tells you when a contractor hits its limit.
1. Architecture first, only for a choice that is costly to reverse (new module or service, data schema, public API, sign-in, money): ask both the \`fable-advisor\` and Codex \`gpt-6.2-astra\` (Corpags \`delegate\`, \`kind: discuss\`); they advise, you decide. An Opus subagent (Agent with \`model: "opus"\`) writes the spec from your decision.
2. Tests by the strong model: an Opus subagent writes them from the spec; for money, sign-in, data or input-parsing modules the \`fable-advisor\` reviews them before any code. Cases print \`FAIL <label> — expected … got …\` and the file exits non-zero on any failure. Commit spec and tests first.
3. Code from the cheapest coder up, skipping a contractor at its limit: Vibe (\`delegate\` to \`vibe\`, mode \`write\`, model \`${VIBE_CODER_MODEL}\`), then Vibe on \`${VIBE_FALLBACK_MODEL}\` (the mod switches it on the third round; Grok stands in at Vibe's limit), then Codex \`gpt-6.2-sol\`, then an Opus subagent. The failing lines go back to the same coder once (\`previous\` = its run id) before the next rung. When two coders fail the same cases the mod says so: have the test author recheck those cases before a third coder.
4. Passing code gets one review against the spec: Codex Sol in mode \`read\`; an Opus subagent for money, sign-in, data or security code, or when Codex is out. Ask only for spec rules the code breaks, each with an input and the expected value.
You run every test and check yourself: a contractor's "tests pass" is no evidence. Keep for yourself: small edits, glue across many files, work with no testable spec.`;

/** Added to the Agent tool's description while the pipeline is on (static: the current route comes as a note). */
export function pipelineGuide(ladder = false): string {
  return `\n\n${ladder ? LADDER_RECIPE : PIPELINE_RECIPE}`;
}

// --- Limits -------------------------------------------------------------------------------------

export type Provider = 'codex' | 'vibe' | 'grok';
const PROVIDERS: Provider[] = ['vibe', 'grok', 'codex'];
const NAMES: Record<Provider, string> = { codex: 'Codex', vibe: 'Mistral Vibe', grok: 'Grok' };
/** Corpags shows a provider whose run hit its limit as `limit` for 5 hours. */
const RUN_LIMIT_MS = 5 * 3_600_000;
/** A `[limit]` with no full window to wait for: read `limits` again after an hour. */
const UNKNOWN_RESET_MS = 3_600_000;

/** Until when each contractor is out of limit (ms); a missing provider has limit left. */
export type LimitTrack = Partial<Record<Provider, number>>;

function providerOf(name: string): Provider | undefined {
  const n = name.toLowerCase();
  if (n.includes('codex')) return 'codex';
  if (n.includes('vibe') || n.includes('mistral')) return 'vibe';
  if (n.includes('grok')) return 'grok';
  return undefined;
}

/** Contractors with limit left at `now`. */
export function available(track: LimitTrack, now: number): Record<Provider, boolean> {
  return { codex: !((track.codex ?? 0) > now), vibe: !((track.vibe ?? 0) > now), grok: !((track.grok ?? 0) > now) };
}

/**
 * What a Corpags result says about the contractors' limits: its `limits` list (`- Mistral Vibe [limit]:
 * this month 100% …, resets in 3 h 5 min`) and a run's outcome (`Delegation \`…\` to Grok: limit in 2 min`,
 * or the delegation recipe's `"contractor":"Grok","state":"limit"`). A provider shown `ok`, or a run of it
 * that ended otherwise, has its limit back. Returns the providers whose state changed.
 */
export function noteLimits(track: LimitTrack, text: string, now: number): Provider[] {
  const before = available(track, now);
  const set = (p: Provider, until: number | undefined): void => {
    if (until === undefined) delete track[p];
    else track[p] = until;
  };
  for (const m of text.matchAll(/^- (.+?) \[(\w+)\]: (.*)$/gm)) {
    const p = providerOf(m[1] ?? '');
    if (!p) continue;
    if (m[2] === 'ok') set(p, undefined);
    else if (m[2] === 'limit') {
      const windows = (m[3] ?? '').split(';').map((w) => {
        const pct = /(\d+(?:\.\d+)?)%/.exec(w);
        const reset = /resets in (\d+) h (\d+) min/.exec(w);
        return { full: pct ? Number(pct[1]) >= 100 : false, at: reset ? now + (Number(reset[1]) * 60 + Number(reset[2])) * 60_000 : undefined };
      });
      const full = windows.filter((w) => w.full && w.at !== undefined).map((w) => w.at as number);
      set(p, full.length > 0 ? Math.max(...full) : now + UNKNOWN_RESET_MS);
    }
  }
  const runs = [
    ...[...text.matchAll(/Delegation `[^`]+` to (Codex|Mistral Vibe|Grok): (\w+) in /g)].map((m) => [m[1], m[2]]),
    ...[...text.matchAll(/"contractor"\s*:\s*"(Codex|Mistral Vibe|Grok)"\s*,\s*"state"\s*:\s*"(\w+)"/g)].map((m) => [m[1], m[2]]),
  ];
  for (const [name, status] of runs) {
    const p = providerOf(name ?? '');
    if (!p) continue;
    set(p, status === 'limit' ? now + RUN_LIMIT_MS : undefined);
  }
  const after = available(track, now);
  return PROVIDERS.filter((p) => before[p] !== after[p]);
}

/** Who does what now, by the contractors with limit left. */
export function route(track: LimitTrack, now: number, ladder = false): { tests: string; code: string; review: string } {
  const a = available(track, now);
  if (ladder) {
    return {
      tests: 'an Opus subagent (the fable-advisor reviews them for money, sign-in, data or input-parsing modules)',
      code: ladderRungs(a).map(rungLabel).join(', then '),
      review: a.codex ? 'Codex Sol in mode `read` (an Opus subagent for money, sign-in, data or security code)' : 'an Opus subagent',
    };
  }
  const any = a.codex || a.vibe || a.grok;
  const code: string[] = [];
  if (a.vibe) code.push(`Vibe on ${VIBE_CODER_MODEL}, then on ${VIBE_FALLBACK_MODEL}`);
  if (a.grok) code.push('Grok');
  if (a.codex) code.push('Codex Sol');
  code.push(any ? 'a Sonnet subagent' : 'a Haiku subagent (failures back to it once), then a Sonnet subagent');
  return {
    tests: a.codex ? 'a Haiku subagent or Codex Sol in mode `read`' : any ? 'a Haiku subagent' : 'a Sonnet subagent',
    code: code.join(', then '),
    review: a.codex ? 'Codex Sol in mode `read` (or a Haiku subagent)' : 'a Sonnet subagent (an Opus subagent for money, sign-in, data or security code)',
  };
}

function wait(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  return min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`;
}

/** The note after a result that changed a contractor's limit state: what is out, what is back, the route now. */
export function limitNote(track: LimitTrack, changed: Provider[], now: number, ladder = false): string {
  const a = available(track, now);
  const said = changed.map((p) => (a[p] ? `${NAMES[p]} has limit again.` : `${NAMES[p]} is at its plan limit for about ${wait((track[p] ?? now) - now)}.`));
  const r = route(track, now, ladder);
  const all = !a.codex && !a.vibe && !a.grok ? ' Every contractor is out, so this runs on our Claude limits alone until one is back.' : '';
  return `<contractor-note>${said.join(' ')}${all} Until that changes: tests by ${r.tests}; code by ${r.code}; review by ${r.review}.</contractor-note>`;
}

// --- Vibe's model per module --------------------------------------------------------------------

/** Vibe runs by id: how many rounds the module has had, and how many of them on DeepSeek. */
export type VibeChains = Map<string, { rounds: number; deepseek: number }>;

/**
 * The model for a Vibe delegation. A new module starts on DeepSeek (also when the call names no
 * model: Vibe's own default wrote broken code); a round that follows (`previous`) `DEEPSEEK_ROUNDS`
 * DeepSeek rounds moves to GLM. A model the caller named other than DeepSeek is kept.
 */
export function vibeModel(chains: VibeChains, input: { model?: unknown; previous?: unknown }): { model: string; switched: boolean; rounds: number } {
  const prev = typeof input.previous === 'string' ? chains.get(input.previous) : undefined;
  const asked = typeof input.model === 'string' && input.model.trim() !== '' ? input.model.trim() : undefined;
  const rounds = (prev?.rounds ?? 0) + 1;
  if (asked !== undefined && asked !== VIBE_CODER_MODEL) return { model: asked, switched: false, rounds };
  if ((prev?.deepseek ?? 0) >= DEEPSEEK_ROUNDS) return { model: VIBE_FALLBACK_MODEL, switched: true, rounds };
  return { model: VIBE_CODER_MODEL, switched: false, rounds };
}

/** Keep a Vibe run (its id from the result text) for the rounds that follow it. */
export function noteVibeRun(chains: VibeChains, text: string, input: { previous?: unknown }, model: string): void {
  const id = /Delegation `([^`]+)` to Mistral Vibe/.exec(text)?.[1];
  if (!id) return;
  const prev = typeof input.previous === 'string' ? chains.get(input.previous) : undefined;
  chains.set(id, { rounds: (prev?.rounds ?? 0) + 1, deepseek: (prev?.deepseek ?? 0) + (model === VIBE_CODER_MODEL ? 1 : 0) });
  if (chains.size > 200) chains.delete(chains.keys().next().value as string);
}

/** The note on a Vibe round the mod moved to GLM, or on one past `VIBE_ROUNDS`. */
export function vibeNote(v: { model: string; switched: boolean; rounds: number }): string | undefined {
  if (v.switched && v.rounds === DEEPSEEK_ROUNDS + 1) return `<contractor-note>jev-governor ran this round on ${v.model}: DeepSeek had ${DEEPSEEK_ROUNDS} rounds on this module. The next new module starts on DeepSeek again.</contractor-note>`;
  if (v.rounds > VIBE_ROUNDS) return `<contractor-note>This module has had ${v.rounds} Vibe rounds. If it still fails, take the next coder in the order (Grok, Codex Sol, then a Claude subagent) instead of another Vibe round.</contractor-note>`;
  return undefined;
}

/** File endings that count as code for the note; docs, configs and data do not. */
const CODE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|rs|py|go|java|kt|swift|rb|php|cs|cpp|cc|c|h|hpp|scala|ex|exs|dart|lua|sh)$/i;

export type PipeTrack = { codeEdits?: number; delegated?: boolean; noted?: boolean };

/**
 * Count a main-chat tool call of the turn; true when the pipeline note is due: the chat's
 * `noteAtEdits`-th own edit of a code file, once per turn, and never once it has delegated to a
 * contractor in this turn. `filePath` is the edited file when the tool names one; a shell edit
 * (sed -i, git apply) counts without it.
 */
export function notePipelineCall(
  turn: PipeTrack,
  call: { tool: string; edit: boolean; filePath?: string },
  noteAtEdits: number,
): boolean {
  if (call.tool === 'mcp__corpags__delegate') turn.delegated = true;
  if (!call.edit) return false;
  if (call.filePath !== undefined && !CODE_FILE.test(call.filePath)) return false;
  turn.codeEdits = (turn.codeEdits ?? 0) + 1;
  if (noteAtEdits <= 0 || turn.noted || turn.delegated || turn.codeEdits < noteAtEdits) return false;
  turn.noted = true;
  return true;
}

/** Read by the main chat when it writes code itself while the pipeline is on; `now` names the current route. */
export function pipelineNote(edits: number, now?: string, ladder = false): string {
  return `<contractor-note>You have edited code ${edits} times in this task yourself. If what is left is a module or feature with a testable spec, hand it to the contractor pipeline now; if it is a small fix or glue that needs this conversation's context, carry on.${now ? `\n${now}` : ''}

${ladder ? LADDER_RECIPE : PIPELINE_RECIPE}</contractor-note>`;
}
