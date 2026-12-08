// Claim check, whose claim it is. A lead often relays what a subagent, an advisor or a contractor
// reported ("Fable проверил план", "Агент целей закрыл замечания, проверка прошла с кодом 0"): that is
// no claim of its own, and a note asking it to rerun the check is noise (12 of 103 firm notes and about
// a third of the "tests pass" notes in the 3-7 Dec 2026 replay). An answer that already says it relays a
// report or did not check something ("со слов агентов", "сам не проверял") needs no note either.
// Pure: no engine, no I/O; text is cut before any regex sees it.

const MAX_TEXT = 200_000;

/** Someone else who may have done the check: agents, advisors, contractors, reviewers. */
const OTHERS =
  '(?:(?<![а-яё])(?:fable|codex|vibe|grok|mistral|opus|sonnet|haiku|советник|агент|субагент|подагент|ревьюер|рецензент|проверяющ|кодер|помощник|подрядчик)[а-яё]*|\\b(?:advisor|reviewer|subagents?|agents?|contractors?|fable|codex|vibe|grok)\\b)';
const OTHER_BEFORE = new RegExp(OTHERS, 'gi');
/** Right after the claim only a subject form counts ("проверил агент", "проверено советником"), not "проверил агентов". */
const OTHER_AFTER =
  /^[\s:,]*(?:by\s+(?:the\s+|an?\s+|its\s+)?(?:advisor|reviewer|subagents?|agents?|contractors?|fable|codex)\b|(?:fable|codex|советник(?:ом|и)?|агент(?:ом|ы)?|субагент(?:ом|ы)?|ревьюер(?:ом)?|подрядчик(?:ом|и)?|кодер(?:ом|ы)?|помощник(?:ом|и)?)(?![а-яё]))/i;
const SELF = /(?<![а-яё])(?:я|мы|сам|сама|сами)(?![а-яё])|\b(?:I|we|myself)\b/i;

/**
 * Whether the claim at `index` (of `length` characters) in `sentence` relays someone else's check: the
 * sentence names an agent, advisor or contractor before it with no "я / сам / I" in between, or right after it.
 */
export function isRelayed(sentence: string, index: number, length: number): boolean {
  if (typeof sentence !== 'string') return false;
  if (OTHER_AFTER.test(sentence.slice(index + length, index + length + 40))) return true;
  const before = sentence.slice(Math.max(0, index - 400), index);
  let last = -1;
  for (const m of before.matchAll(OTHER_BEFORE)) last = m.index + m[0].length;
  return last >= 0 && !SELF.test(before.slice(last));
}

/** The sentence of `text` around `index`: from the last `.!?` + space or line break before it to the next. */
export function sentenceAt(text: string, index: number): { sentence: string; at: number } {
  let start = index;
  while (start > 0 && index - start < 600) {
    const c = text[start - 1];
    if (c === '\n' || (/\s/.test(c ?? '') && /[.!?]/.test(text[start - 2] ?? ''))) break;
    start--;
  }
  const rest = text.slice(index, index + 600);
  const end = rest.search(/[.!?](?:\s|$)|\n/);
  return { sentence: text.slice(start, end < 0 ? index + rest.length : index + end + 1), at: index - start };
}

/**
 * Words with which the answer already says what it did not check itself, or that its check came before
 * a merge: such an answer gets no note (it names the gap, which is what the note asks for).
 */
const HEDGES =
  /по\s+(?:отч[её]ту|словам)\s+(?:агент|советник|подрядчик|помощник)|со\s+слов\s+(?:агент|советник|подрядчик|помощник)|не\s+проверял|не\s+запускал|без\s+запуска|проверен\S*\s+до\s+слияни|\b(?:did\s+not|didn't|have\s+not|haven't)\s+(?:run|check|verif)|\bwithout\s+running\b|\bper\s+the\s+(?:agent|subagent)'?s?\s+report\b/i;

/** An opening that hands on another agent's result: "Агент экзамена закончил", "Первый отчёт агента", "W3 готов", "D готов:". */
const REPORT_OPENERS: readonly RegExp[] = [
  new RegExp(`${OTHERS}[^.!?\\n]{0,80}?(?:закончил|завершил|вернул|сдал|доделал|отчитал|прислал|\\bfinished\\b|\\bis\\s+done\\b|\\breturned\\b|\\breported\\b)`, 'i'),
  new RegExp(`отч[её]т\\S*\\s+(?:от\\s+)?${OTHERS}`, 'i'),
  /^\W*[A-Z]\d{0,2}(?![\wа-яё])[^.!?\n]{0,30}?\s(?:готов|закоммичен|закончил|is\s+done|finished)/,
];

/**
 * Whether the answer opens by handing on another agent's report (its first sentence): its "tests pass"
 * then repeats that agent's run, which the lead's track never sees (22 of 110 remaining "tests pass"
 * notes in the 3-7 Dec 2026 replay).
 */
export function opensWithReport(answer: string): boolean {
  if (typeof answer !== 'string') return false;
  const first = answer.trim().slice(0, 600).split(/(?<=[.!?])\s+|\n/)[0] ?? '';
  return REPORT_OPENERS.some((opener) => opener.test(first));
}

/** Whether the answer says itself that it relays a report or did not run or check something. */
export function isHedged(answer: string): boolean {
  if (typeof answer !== 'string' || answer === '') return false;
  return HEDGES.test(answer.length > MAX_TEXT ? answer.slice(0, MAX_TEXT) : answer);
}
