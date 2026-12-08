// Claim check, the second half: not only "tests pass" but "проверено", "работает", "verified". In
// two long sessions of one project (5-6 December 2026) agents wrote "проверено в живом приложении" after looking at one
// screen, or none, and the owner got something else than he asked for. This module finds such a claim
// in an answer, knows which tool calls are a look at a running page or screen, and words the firm
// note for a claim that nothing backs after the agent's last edit. Pure: no engine, no I/O.
// A replay over 22 owner sessions (3-7 Dec 2026) shaped what counts: of 103 firm notes, 44 read the
// verb "работает" ("is busy / runs on"), 12 relayed another agent's review, 42 were backed by calls
// the tracker did not count (claimevidence.ts), 2 followed a doc edit; about 3 were right.

import { isRelayed } from './claimrelay.ts';

const MAX_TEXT = 200_000;

/** A browser or screen read: what a person would look at to say "it works in the app". */
const LOOK_SERVER = /claude_browser|claude-in-chrome|playwright|puppeteer|chrome-devtools|computer-use/i;
const LOOK_ACTION = /(?:^|__)(?:read_page|get_page_text|find|screenshot|take_screenshot|zoom|snapshot|browser_snapshot|browser_take_screenshot|read_console_messages|read_network_requests|javascript_tool|evaluate|browser_evaluate)$/;

/** Whether a finished tool call read a page or took a screenshot (a click or a navigation alone sees nothing). */
export function isLookCall(tool: string, input: Record<string, unknown>): boolean {
  if (typeof tool !== 'string' || !tool.startsWith('mcp__') || !LOOK_SERVER.test(tool)) return false;
  if (tool.endsWith('__computer')) {
    const action = typeof input === 'object' && input !== null ? input.action : undefined;
    return action === 'screenshot' || action === 'zoom';
  }
  return LOOK_ACTION.test(tool);
}

/**
 * Claims that something was verified or works. Cyrillic words are fenced by hand (JS `\b` ignores them).
 * A bare "работает / работают" is mostly the verb "is busy / runs on" ("сейчас работают пять агентов",
 * "чат работает на старой версии"), so only its claim forms count: "всё работает", "работает корректно /
 * как нужно / в приложении", "теперь работает.", "заработало", and "Кнопка работает." at the end of a
 * sentence (not after "ещё / сейчас / это / который": "Сессия ещё работает.", "Как это работает.").
 */
const VERIFY_CLAIMS: readonly RegExp[] = [
  /\bverified\b/gi,
  /\bconfirmed\s+(?:working|that\s+it\s+works)\b/gi,
  /\bworks\s+(?:as\s+expected|correctly|end[- ]to[- ]end|fine|now)\b/gi,
  /\bworking\s+(?:as\s+expected|correctly|end[- ]to[- ]end|fine)\b/gi,
  /\b(?:it|everything|all|this)\s+(?:now\s+)?works\b/gi,
  /\b(?:tested|checked)\s+(?:in|on)\s+the\s+(?:live\s+)?(?:app|browser|ui|screen)\b/gi,
  /(?<![а-яё])проверен[оаы]?(?![а-яё])/gi,
  /(?<![а-яё])проверил[аи]?(?![а-яё])/gi,
  /(?<![а-яё])вс[её]\s+(?:теперь\s+|снова\s+)?работает(?![а-яё])/gi,
  /(?<![а-яё])работа(?:ет|ют)\s+(?:корректно|правильно|исправно|стабильно|без\s+ошибок|как\s+(?:нужно|надо|задумано|ожидалось|ожидается|положено|следует)|в\s+(?:живом\s+)?приложении(?!\s+[A-ZА-ЯЁ«"])|в\s+браузере|end[- ]to[- ]end)(?![а-яё])/gi,
  /(?<![а-яё])(?:теперь|снова|опять)\s+(?:тоже\s+)?работа(?:ет|ют)(?=\s*(?:[.!,;)]|$))/gi,
  /(?<![а-яё])заработал[аои]?(?![а-яё])/gi,
  /(?<!(?:^|[^а-яё])(?:ещё|еще|сейчас|пока|уже|тоже|так|это|он|она|оно|они|котор[а-яё]*)\s+)(?<![а-яё])работает(?=\s*(?:[.!]|$))/gi,
];

/** A heading ("**Что я проверил:**", "Что работает:", "**Что проверено мной**", "## Итог") introduces a list; it is no claim of its own. */
function isHeading(sentence: string): boolean {
  if (/^#{1,6}\s/.test(sentence) || /^\*\*[^*]+\*\*$/.test(sentence)) return true;
  return /:\s*$/.test(sentence.replace(/[*_`#]+/g, ''));
}

/** In the same sentence, these make the claim one about the running app: a test run does not back it. */
const LIVE_WORDS: readonly RegExp[] = [
  /в\s+живом\s+приложени/i,
  /в\s+браузере/i,
  /на\s+экране/i,
  /визуально/i,
  /\blive\s+app\b/i,
  /\bin\s+the\s+browser\b/i,
  /\bvisually\b/i,
  /\bon\s+screen\b/i,
];

const NEGATION_WINDOW = 12;
const NEGATIONS: readonly RegExp[] = [/not\s/i, /n't\s/i, /не\s/i, /never\s/i];

function isNegated(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - NEGATION_WINDOW), index);
  return NEGATIONS.some((negation) => negation.test(before));
}

export type VerifyClaim = { quote: string; live: boolean };

function clipQuote(sentence: string): string {
  return sentence.length > 140 ? `${sentence.slice(0, 139)}…` : sentence;
}

/** A claim the agent makes itself: not negated, not relayed from another agent. */
function isOwnClaim(sentence: string, match: RegExpMatchArray): boolean {
  const at = match.index ?? 0;
  return !isNegated(sentence, at) && !isRelayed(sentence, at, match[0].length);
}

/** The first sentence of the answer that claims something verified or working, or undefined. */
export function verifyClaim(answer: string): VerifyClaim | undefined {
  if (typeof answer !== 'string' || answer === '') return undefined;
  const body = answer.length > MAX_TEXT ? answer.slice(0, MAX_TEXT) : answer;
  for (const raw of body.split(/(?<=[.!?])\s+|\n+/)) {
    const sentence = raw.trim();
    if (sentence === '' || isHeading(sentence)) continue;
    const claimed = VERIFY_CLAIMS.some((claim) => [...sentence.matchAll(claim)].some((m) => isOwnClaim(sentence, m)));
    if (claimed) return { quote: clipQuote(sentence), live: LIVE_WORDS.some((word) => word.test(sentence)) };
  }
  return undefined;
}

/** `lastProbe`: a successful read-only probe (curl, ffprobe, a My Simple Shell call, another MCP tool). */
export type VerifyTrack = { lastEdit?: number; lastOk?: number; lastLook?: number; lastProbe?: number };

/** Whether something after the last edit backs the claim: a look at the app; for a plain claim a check run or a probe too. */
export function isBacked(track: VerifyTrack, claim: VerifyClaim): boolean {
  const after = (step: number | undefined): boolean => step !== undefined && (track.lastEdit === undefined || step > track.lastEdit);
  if (after(track.lastLook)) return true;
  return !claim.live && (after(track.lastOk) || after(track.lastProbe));
}

/**
 * The firm note for a claim nothing backs, or undefined. A plain claim of an agent that edited
 * nothing is left alone (it reports what it read); a claim about the live app needs a look whatever
 * the agent edited, since a lead that relays "checked in the app" has seen nothing itself.
 */
export function verifyNote(track: VerifyTrack, claim: VerifyClaim): string | undefined {
  if (isBacked(track, claim)) return undefined;
  if (!claim.live && track.lastEdit === undefined) return undefined;
  const since = track.lastEdit === undefined ? 'in this loop' : `after its last edit (step ${track.lastEdit})`;
  const what = claim.live
    ? 'this agent read no page and took no screenshot of the running app'
    : 'this agent ran no successful check, test run or browser read';
  return `<claim-note>Not verified: the answer claims "${claim.quote}", but ${what} ${since}. Before the owner relies on it, either run the check or open the app and look at every screen or page you claim (and say which ones you looked at), or rewrite the claim as unverified and say what was not checked. Do not repeat the claim as it stands.</claim-note>`;
}
