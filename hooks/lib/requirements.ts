// Requirement checklist, extraction: the explicit requirements of an owner's task message, kept short
// so they can be listed back to the agent before it commits or finishes ("check each requirement of the
// task against your diff"). Sources, best first: numbered and bulleted items, the items of an
// "Add tests: a, b, c" list, every sentence of a `Task:` paragraph, sentences with must / keep / only /
// never / do not / still / without (and нужно, должно, только, никогда, сохрани, оставь, без), then a
// bare "не" or an ask about something code-like. A sentence of several imperatives is split into them.
// Deduped, at most `MAX_REQUIREMENTS`, each cut to `MAX_ITEM` characters. Pure: no engine, no I/O, no model.
// Why: on 2026-12-07 an A/B run lost an explicit requirement of its task ("keep every requirement the
// rule has now": it dropped the "bug fixes" exclusion) and others kept wording the task asked to change.

import { codeIsh, DIRECTIVE_EN, DIRECTIVE_RU, LIST_ITEM, ownerPart } from './taskturn.ts';

export const MAX_REQUIREMENTS = 10;
const MAX_ITEM = 220;
const MAX_INPUT = 20_000;
const MIN_ITEM = 10;

const MARKER = /^\s*(?:\d{1,2}[.)]|[-*•]|[a-z][)])\s+/u;
const TASK_LINE = /^\s*(?:task|goal|задач[аи]|цель)\s*:\s*/iu;
const STRONG_EN = /\b(?:must|keep|only|never|do not|don't|still|without|always|exactly|shall)\b/i;
const STRONG_RU = /(?<![\p{L}\p{N}])(?:нужно|надо|долж\p{L}*|только|никогда|сохрани\p{L}*|оставь\p{L}*|без|обязательно)(?![\p{L}\p{N}])/iu;
const WEAK_RU = /(?<![\p{L}\p{N}])не(?![\p{L}\p{N}])/iu;
/** Where a sentence of several asks is cut: ", and add ...", ", keep ...", ", не трогай ...". */
const CLAUSE_START = new RegExp(
  ',\\s+(?:and\\s+|then\\s+|и\\s+|а\\s+также\\s+)?(?=(?:keep|add|extend|document|make|write|remove|rename|replace|update|ensure|align|fix|implement|support|handle|return|leave|use|follow|run|cover|include|exclude|never|do not|don\'t|сохрани|оставь|добавь|сделай|убери|удали|замени|обнови|допиши|напиши|перепиши|расширь|верни|не)(?![\\p{L}]))',
  'giu',
);
/** "Add tests: a, b, c": a head that names tests, a colon, a list. */
const TEST_LIST = /^(?<head>[^:`]{0,60}(?:\btests?\b|тест\p{L}*)[^:`]{0,40}):\s*(?<tail>.+)$/iu;
const LIST_SPLIT = /,\s+(?:and\s+|и\s+)?|\s+;\s*/;
/** A sentence ends at . ! ? and a space, when the next one starts like a sentence. */
const SENTENCE_END = /(?<=[.!?])\s+(?=[\p{Lu}\p{N}`"'(*•-])/u;

type Item = { text: string; score: number; at: number };

/** `text` cut to `max` characters at a word end, with an ellipsis. */
function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${space > max * 0.6 ? cut.slice(0, space) : cut}…`;
}

function clean(text: string): string {
  return text.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
}

/** Depth of backticks and parentheses at `index`: a comma inside either is not a clause break. */
function nested(text: string, index: number): boolean {
  let ticks = 0;
  let depth = 0;
  for (let i = 0; i < index; i++) {
    const c = text[i];
    if (c === '`') ticks++;
    else if (c === '(') depth++;
    else if (c === ')' && depth > 0) depth--;
  }
  return ticks % 2 === 1 || depth > 0;
}

/** A sentence cut at the commas that start another ask; whole when a part would be a stub. */
function clauses(sentence: string): string[] {
  const parts: string[] = [];
  let from = 0;
  for (const m of sentence.matchAll(CLAUSE_START)) {
    if (nested(sentence, m.index)) continue;
    parts.push(sentence.slice(from, m.index));
    from = m.index + m[0].length;
  }
  parts.push(sentence.slice(from));
  const trimmed = parts.map((p) => p.trim().replace(/[,;]$/, ''));
  return trimmed.length > 1 && trimmed.every((p) => p.length >= MIN_ITEM) ? trimmed : [sentence];
}

/** A clause cut at its top-level semicolons ("...; standards with source x still never travel"). */
function semicolons(clause: string): string[] {
  const parts: string[] = [];
  let from = 0;
  for (let i = 0; i < clause.length; i++) {
    if (clause[i] === ';' && !nested(clause, i)) {
      parts.push(clause.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(clause.slice(from));
  const trimmed = parts.map((p) => p.trim());
  return trimmed.length > 1 && trimmed.every((p) => p.length >= MIN_ITEM) ? trimmed : [clause];
}

/** How firmly a sentence asks for something: 2 for a strong word, 1 for a bare "не" or an ask about code. */
function askScore(sentence: string): number {
  if (STRONG_EN.test(sentence) || STRONG_RU.test(sentence)) return 2;
  if (WEAK_RU.test(sentence)) return 1;
  return (DIRECTIVE_EN.test(sentence) || DIRECTIVE_RU.test(sentence)) && codeIsh(sentence) ? 1 : 0;
}

/** A long text cut at its top-level commas into pieces of at most `MAX_ITEM` characters, nothing dropped. */
function chunks(text: string): string[] {
  if (text.length <= MAX_ITEM) return [text];
  const pieces: string[] = [];
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === ',' && !nested(text, i)) {
      pieces.push(text.slice(from, i));
      from = i + 1;
    }
  }
  pieces.push(text.slice(from));
  const out: string[] = [];
  for (const piece of pieces.map((p) => p.trim()).filter((p) => p !== '')) {
    const last = out.length - 1;
    if (last >= 0 && out[last]!.length + piece.length + 2 <= MAX_ITEM) out[last] = `${out[last]}, ${piece}`;
    else out.push(piece);
  }
  return out;
}

function add(items: Item[], text: string, score: number, at: number): void {
  const t = clean(text);
  if (t.length < MIN_ITEM || score <= 0) return;
  for (const chunk of chunks(t)) items.push({ text: clipText(chunk, MAX_ITEM), score, at });
}

/** One sentence of a task paragraph or a free line: the "Add tests: a, b" list, else its clauses. */
function addSentence(items: Item[], sentence: string, inTask: boolean, line: number): void {
  const tests = TEST_LIST.exec(sentence);
  const tail = tests?.groups?.tail?.replace(/[.!]$/, '') ?? '';
  const parts = tail ? tail.split(LIST_SPLIT) : [];
  if (parts.length >= 2 && parts.every((p) => p.trim().length >= 4)) {
    for (const part of parts) add(items, `test: ${part.trim()}`, 3, line);
    return;
  }
  for (const clause of clauses(sentence).flatMap(semicolons)) add(items, clause, inTask ? 3 : askScore(clause), line);
}

function dedupe(items: Item[]): Item[] {
  const kept: { item: Item; key: string }[] = [];
  for (const item of items) {
    const key = item.text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const same = kept.findIndex((k) => k.key === key || (key.length >= 24 && k.key.length >= 24 && (k.key.includes(key) || key.includes(k.key))));
    if (same < 0) kept.push({ item, key });
    else if (item.score > kept[same]!.item.score) kept[same] = { item, key };
  }
  return kept.map((k) => k.item);
}

/**
 * The explicit requirements of an owner's message, in the order they were written, at most `max`.
 * List items and the sentences of a `Task:` paragraph rank above sentences that merely contain a
 * keyword, so a long message with preamble keeps the task itself when the list is cut.
 */
export function extractRequirements(text: string, max = MAX_REQUIREMENTS): string[] {
  if (typeof text !== 'string' || text === '') return [];
  const body = ownerPart(text.length > MAX_INPUT ? text.slice(0, MAX_INPUT) : text);
  const items: Item[] = [];
  let inTask = false;
  body.split('\n').forEach((raw, line) => {
    if (raw.trim() === '') return;
    if (TASK_LINE.test(raw)) inTask = true;
    if (LIST_ITEM.test(raw)) {
      const item = raw.replace(MARKER, '');
      const before = items.length;
      addSentence(items, item, true, line);
      if (items.length === before) add(items, item, 3, line);
      return;
    }
    for (const sentence of raw.replace(TASK_LINE, '').split(SENTENCE_END)) addSentence(items, sentence, inTask, line);
  });
  const kept = dedupe(items);
  const top = kept.map((item, order) => ({ item, order })).sort((a, b) => b.item.score - a.item.score || a.order - b.order).slice(0, Math.max(0, max));
  return top.sort((a, b) => a.order - b.order).map((t) => t.item.text);
}

/** The checklist as one line: "1) … 2) …". */
export function checklist(items: readonly string[]): string {
  return items.map((item, i) => `${i + 1}) "${item.replace(/"/g, "'")}"`).join(' ');
}
