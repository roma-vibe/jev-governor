// Which sentences of an owner's message are constraints worth handing to a subagent (lib/ownerrules.ts).
// A replay of 22 owner sessions (0.3.37) kept 76 lines, 36% of them real constraints: a third came from
// pasted briefs and assistant text, a third were questions and filler ("Я только начал тест.",
// "Работа идет только для скелетона?"). These filters drop those. Pure.

/** Engine, hook and pasted text inside a typed message: never the owner's own words. */
const BLOCKS =
  /<(system-reminder|command-message|command-name|command-args|local-command-stdout|local-command-stderr|local-command-caveat|task-notification|user-prompt-submit-hook|pasted_content)\b[^>]*>[\s\S]*?<\/\1\b[^>]*>/gi;
/** A block left open (a cut message): everything after its start. */
const OPEN_BLOCK = /<(pasted_content|task-notification|system-reminder)\b[\s\S]*$/i;
const FENCE = /```[\s\S]*?(```|$)/g;
/** A message that is a notification or hook text, not something the owner typed. */
const NOT_TYPED = /^\s*(<task-notification\b|\[jev-governor:)/i;

/** The owner's own words read from one message; longer than this it is a spec or a brief, not rules. */
export const OWN_MAX = 1500;
/** A sentence longer than this is a spec, not a rule. */
export const LINE_MAX = 140;

/** Latin words need word edges; JS `\b` does not work for Cyrillic, so those letters are fenced by hand. */
const MARKERS: readonly RegExp[] = [
  /\bonly\b/i,
  /\bnever\b/i,
  /\bdo\s+not\b/i,
  /(?<![а-яёa-z])только(?![а-яё])/i,
  /(?<![а-яёa-z])не\s+нужно(?![а-яё])/i,
  /(?<![а-яёa-z])нельзя(?![а-яё])/i,
];

/**
 * Phrases that hold a marker word but say no constraint: "не только" (also), "только что" (just now),
 * "только начал" (just started), and "то, что не нужно" / "когда оно не нужно" (a relative clause:
 * "закрой то, что не нужно" names no rule to carry). They are cut before the markers are looked for.
 */
const NOT_RULE: readonly RegExp[] = [
  /(?<![а-яё])не\s+только(?![а-яё])/gi,
  /(?<![а-яё])только\s+что(?![а-яё])/gi,
  /(?<![а-яё])только\s+нач(ал|ин)[а-яё]*/gi,
  /(?<![а-яё])(что|когда)[\s,]+(?:[а-яё]+\s+){0,2}не\s+нужно(?![а-яё])/gi,
];

const CYRILLIC = /[а-яё]/i;

/** The owner's own words of a message: injected, pasted and code blocks cut out; undefined when none are left or too many. */
export function ownWords(text: string): string | undefined {
  if (typeof text !== 'string' || NOT_TYPED.test(text)) return undefined;
  const own = text.replace(BLOCKS, ' ').replace(OPEN_BLOCK, ' ').replace(FENCE, ' ').trim();
  if (!own || own.length > OWN_MAX) return undefined;
  return own;
}

/** Whether a text is written in Russian (holds Cyrillic letters). */
export function isRussian(text: string): boolean {
  return CYRILLIC.test(text);
}

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 8 && !s.startsWith('<'));
}

/** Whether one sentence is a rule to carry; `russian`: the owner writes Russian, so English text is not his. */
export function isRule(sentence: string, russian: boolean): boolean {
  if (sentence.length > LINE_MAX || /\?\s*$/.test(sentence)) return false;
  if (russian && !CYRILLIC.test(sentence)) return false;
  const rest = NOT_RULE.reduce((s, re) => s.replace(re, ' '), sentence);
  return MARKERS.some((m) => m.test(rest));
}

/** The constraint sentences of the owner's own words. */
export function ruleSentences(own: string, russian: boolean): string[] {
  return sentences(own).filter((s) => isRule(s, russian));
}
