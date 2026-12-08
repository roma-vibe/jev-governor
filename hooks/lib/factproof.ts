/**
 * What backs an autosaved fact (lib/autosave.ts reads the candidates, register.ts saves them). Pure.
 *
 * The reading model writes facts in its own words, and on 2026-12-04 it saved the assistant's own
 * claims as knowledge: a cost the assistant asserted and later refuted ("idle goal loop runs still
 * cost tokens", while 282 runs had made 0 turns), and two facts that contradicted each other. Later
 * chats read such notes as the owner's rules. So a fact that speaks for the owner (a preference, a
 * personal fact, a firm rule) is kept as one only when the owner's own words back it: a verbatim run
 * of at least QUOTE_WORDS words from a message the owner typed in this chat, as in Corpags' `quote`
 * rule. Otherwise it is filed as unconfirmed context, or left out where that would mislead.
 */

import type { Candidate } from './autosave.ts';

/** Fewest consecutive words of the owner's that count as backing. */
export const QUOTE_WORDS = 4;

/** Where a fact comes from, as the reading model says. */
export type FactSource = 'developer' | 'tool' | 'assistant';

/** Appended to the reading model's system prompt: the fields the checks below read. */
export const PROOF_RULES = `Each fact also carries two fields that are checked against the conversation:
- "quote": the developer's own words that back the fact, copied EXACTLY from a DEVELOPER line (in the language they wrote it, at least ${QUOTE_WORDS} consecutive words, not translated, not reworded), or "" when the developer did not say it. The assistant's words are never a quote.
- "source": "developer" when the developer said or decided it, "tool" when a command or test output in the conversation proved it, "assistant" when only the assistant said it.
A preference, a personal fact or a firm rule without a real quote is not saved as the developer's. Never give a number, a measurement, a cost, a token count or a "this costs / saves / is slower" claim that only the assistant asserted: leave it out.`;

/** Words, any script, lower case: what a verbatim run is compared on. */
function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Text the harness or a hook put into a user message (notes, memory, hand-backs): not the owner's words. */
const INSERTED = /<([a-z][\w-]*)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi;

/** The owner's own words in a user message: tagged insertions and quoted lines (`> …`) left out. */
export function ownerWords(text: string): string {
  return text
    .replace(INSERTED, ' ')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('>'))
    .join('\n');
}

/** Whether `needle` has a run of `min` consecutive words that appears, in order, in one of `messages`. */
export function hasVerbatimRun(needle: string, messages: readonly string[], min = QUOTE_WORDS): boolean {
  const n = words(needle);
  if (n.length < min) return false;
  const runs = new Set<string>();
  for (let i = 0; i + min <= n.length; i++) runs.add(n.slice(i, i + min).join(' '));
  for (const message of messages) {
    const m = words(ownerWords(message));
    for (let i = 0; i + min <= m.length; i++) if (runs.has(m.slice(i, i + min).join(' '))) return true;
  }
  return false;
}

/**
 * Whether the owner's words back a candidate: its quote is a whole run of their words (every word
 * of the quote, in order, in one message), or the fact text itself repeats QUOTE_WORDS of them.
 */
export function ownerBacked(c: Pick<Candidate, 'text' | 'quote'>, owner: readonly string[]): boolean {
  const quote = c.quote?.trim() ?? '';
  if (quote && words(quote).length >= QUOTE_WORDS) {
    const q = words(quote).join(' ');
    if (owner.some((message) => ` ${words(ownerWords(message)).join(' ')} `.includes(` ${q} `))) return true;
  }
  return hasVerbatimRun(c.text, owner);
}

/** A measurement, a count or a cost: what the assistant asserts most often and checks least. */
const MEASURE =
  /\b(costs?|costing|cheaper|pricier|expensive|tokens|savings|faster|slower|latency|throughput|percent|times (more|less|faster|slower))\b|[$€£]\s?\d|\d\s?%|\d\s?(ms|sec|seconds|min|minutes|hours|kb|mb|gb)\b|\d(s|h|k|x)\b/i;

/** Whether a fact states a measurement or a cost. */
export function isMeasurement(text: string): boolean {
  return MEASURE.test(text);
}

export type ProofContext = {
  /** What the owner typed in this chat (user messages, harness text included; ownerWords strips it). */
  owner: readonly string[];
  /** Whether the conversation part read had any tool call (a measurement may come from one). */
  toolRan: boolean;
};

/**
 * The candidate as it may be saved, or undefined to leave it out:
 * - backed by the owner's words: kept as it is;
 * - a measurement or a cost the owner did not state: left out unless a tool ran in the part read
 *   and the model names a tool as its source, and then only as unconfirmed context;
 * - a personal fact: left out (that layer is read as the owner's own, in every chat);
 * - a preference: filed as unconfirmed context;
 * - anything else: kept, but never as a firm rule, and an unconfirmed one when it would retire a
 *   stored fact; it retires nothing (two facts on a topic beat a true one lost to a guess).
 */
export function proven(c: Candidate, ctx: ProofContext): Candidate | undefined {
  const { quote: _q, source, ...base } = c;
  if (ownerBacked(c, ctx.owner)) return base;
  if (isMeasurement(c.text)) {
    if (source !== 'tool' || !ctx.toolRan) return undefined;
    return unconfirmed(base);
  }
  if (c.scope === 'personal') return undefined;
  if (c.type === 'preference' || c.replaces) return unconfirmed(base);
  return { ...base, importance: 'normal' };
}

function unconfirmed(c: Candidate): Candidate {
  const { replaces: _r, ...rest } = c;
  return { ...rest, type: 'context', importance: 'normal', unconfirmed: true };
}
