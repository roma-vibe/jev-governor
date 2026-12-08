// Claim check: "tests pass" at the end of an answer is only worth the run
// behind it. The mod sees every finished tool call, so it keeps one ClaimTrack
// per agent (main chat, each subagent): an edit moves lastEdit, a check call
// moves lastOk or lastFail, a probe lastProbe, a page read lastLook, and
// claimNote decides at the end of the turn whether a pass claim in the answer
// is backed by a check that ran after the last edit. Three notes: no check ran,
// the last check failed, or files were edited after the last successful check.
// Pure: no engine, no I/O, no clock; the track is plain JSON data and is
// mutated in place, one entry per call. What a call means lives in
// claimevidence.ts (shell commands in claimcmd.ts); the "verified / проверено /
// работает" claims in claimverify.ts. Every function also runs on whatever a
// hook is handed, so arguments are type-checked and text is cut before any regex sees it.

import { callKind } from './claimevidence.ts';
import { isHedged, isRelayed, opensWithReport, sentenceAt } from './claimrelay.ts';
import { verifyClaim, verifyNote } from './claimverify.ts';

export { isCheckCommand } from './claimcmd.ts';
export { checkOutcome } from './claimevidence.ts';

/**
 * `lastLook`: the last page read, screenshot or image read; `lastProbe`: the last successful read-only
 * probe (curl, ffprobe, a My Simple Shell call, another MCP tool), which backs a plain "verified" claim.
 */
export type ClaimTrack = { step: number; lastEdit?: number; lastOk?: number; lastFail?: number; lastLook?: number; lastProbe?: number };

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

type StepKey = 'lastEdit' | 'lastOk' | 'lastFail' | 'lastLook' | 'lastProbe';

/** A step recorded on a track; a malformed track has none. */
function stepOf(track: unknown, key: StepKey): number | undefined {
  const value = isRecord(track) ? (track as Record<string, unknown>)[key] : undefined;
  return typeof value === 'number' ? value : undefined;
}

const KIND_KEY: Record<string, StepKey> = { edit: 'lastEdit', look: 'lastLook', ok: 'lastOk', fail: 'lastFail', probe: 'lastProbe' };

/**
 * Records one finished call on the agent's track. Every call advances the step; an edit of code moves
 * lastEdit (a doc or scratch edit does not), a check moves lastOk or lastFail when its outcome is known,
 * a page or image read lastLook, a successful probe lastProbe. `failed` is the engine's error flag: a
 * failed call is no evidence. A `get_run` call is always a check result of an earlier `start_run`.
 */
export function noteToolCall(track: ClaimTrack, tool: string, input: Record<string, unknown>, result: string, failed = false): void {
  if (!isRecord(track)) return;
  const step = (typeof track.step === 'number' ? track.step : 0) + 1;
  track.step = step;
  const kind = callKind(tool, input, textOf(result), failed === true);
  if (kind !== undefined) track[KIND_KEY[kind] as StepKey] = step;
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
  // "зелёный" alone is a colour ("зелёное свечение мониторов"): only next to tests, checks or "всё".
  /(?:тест\S*|проверк\S*|сборк\S*|\bCI\b|вс[её])\s+(?:\S+\s+)?зел[её]н/gi,
  /зел[её]н\S*\s+(?:тест|проверк|сборк|CI\b)/gi,
];

/** The characters checked in front of a match, and the words that cancel it. */
const NEGATION_WINDOW = 12;
const NEGATIONS: readonly RegExp[] = [/not\s/i, /n't\s/i, /не\s/i, /never\s/i];

function isNegated(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - NEGATION_WINDOW), index);
  return NEGATIONS.some((negation) => negation.test(before));
}

/** A pass claim relayed from an agent's report ("Агент целей закрыл замечания, проверка прошла") is not the agent's own. */
function isRelayedPass(body: string, index: number, length: number): boolean {
  const { sentence, at } = sentenceAt(body, index);
  return isRelayed(sentence, at, length);
}

/** Whether the text claims tests, checks, a type check, lint or a build pass (itself, not relayed). */
export function claimsPass(text: string): boolean {
  const body = textOf(text);
  if (body === '') return false;
  for (const claim of PASS_CLAIMS) {
    for (const match of body.matchAll(claim)) {
      if (!isNegated(body, match.index) && !isRelayedPass(body, match.index, match[0].length)) return true;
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
 * check the "edited after" form wins over a later failure. An answer that opens by handing on another
 * agent's report repeats that agent's run, so its pass claim gets no note.
 */
function passNote(track: ClaimTrack, answer: string): string | undefined {
  if (!claimsPass(answer) || opensWithReport(answer)) return undefined;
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

/**
 * The note for an answer whose claim is not backed: a pass claim without a check run after the last
 * edit (`passNote`), else, unless `verify` is off, a "verified / works" claim without a check run, a
 * probe or a page read after it (claimverify.ts), a firmer note that names the claim. An answer that
 * already says it relays a report or did not run or check something gets no note.
 */
export function claimNote(track: ClaimTrack, answer: string, verify = true): string | undefined {
  if (isHedged(answer)) return undefined;
  const pass = passNote(track, answer);
  if (pass !== undefined || !verify) return pass;
  const claim = verifyClaim(answer);
  if (claim === undefined) return undefined;
  const steps = { lastEdit: stepOf(track, 'lastEdit'), lastOk: stepOf(track, 'lastOk'), lastLook: stepOf(track, 'lastLook'), lastProbe: stepOf(track, 'lastProbe') };
  return verifyNote(steps, claim);
}
