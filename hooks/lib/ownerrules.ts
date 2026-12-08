// The owner's explicit constraints ("только X", "не нужно Y", "never Z", "only W", "do not V"), kept
// from his messages of the session and appended to the prompt of a subagent the main chat starts.
// A brief written by the model drops them; the subagent then does what the owner forbade. Pure.
// Which sentences count: lib/ownerrulesfilter.ts. Only recent ones are carried (after 0.3.37): from the last
// `maxMessages` owner messages and the last `maxAgeHours`, whichever leaves fewer; a replay found 38%
// of carried lines older than 12 hours.

import { isRussian, ownWords, ruleSentences } from './ownerrulesfilter.ts';

export type OwnerRulesConfig = { enabled: boolean; maxLines: number; maxChars: number; maxAgeHours: number; maxMessages: number };

/** One kept sentence: when it was said and the number of the owner message it came in. */
export type OwnerRule = { text: string; at: number; msg: number };

/** The session's kept rules and its count of owner messages (all of them, Russian ones apart). */
export type OwnerRulesState = { rules: OwnerRule[]; messages: number; russian: number };

/** The marker of the owner's rules in a prompt: a prompt carrying it is not given them twice. */
export const RULES_MARK = 'Owner rules for this task';

/** Candidates kept per session; the newest win. */
const KEEP = 20;

export function newOwnerRules(): OwnerRulesState {
  return { rules: [], messages: 0, russian: 0 };
}

/** The constraint sentences of one message of the owner; `russian` as the session's language (default: the message's). */
export function extractRules(text: string, russian?: boolean): string[] {
  const own = ownWords(text);
  if (own === undefined) return [];
  return ruleSentences(own, russian ?? isRussian(own));
}

/**
 * Counts an owner message and adds its rules: no repeats (a repeat moves up as the newest), at most `KEEP`.
 * English lines are dropped once the owner writes Russian: in this message, or in most of the session's.
 */
export function addRules(state: OwnerRulesState, text: string, now: number): void {
  const own = ownWords(text);
  state.messages += 1;
  if (own === undefined) return;
  const ru = isRussian(own);
  if (ru) state.russian += 1;
  const list = state.rules;
  for (const rule of ruleSentences(own, ru || state.russian * 2 > state.messages)) {
    const at = list.findIndex((r) => r.text === rule);
    if (at >= 0) list.splice(at, 1);
    list.push({ text: rule, at: now, msg: state.messages });
  }
  if (list.length > KEEP) list.splice(0, list.length - KEEP);
}

/** Whether a rule is still fresh: among the last `maxMessages` owner messages and said within `maxAgeHours` (0: no limit). */
function fresh(rule: OwnerRule, state: OwnerRulesState, now: number, cfg: OwnerRulesConfig): boolean {
  if (cfg.maxMessages > 0 && state.messages - rule.msg >= cfg.maxMessages) return false;
  return cfg.maxAgeHours <= 0 || now - rule.at <= cfg.maxAgeHours * 3_600_000;
}

/** The lines to hand on: the newest fresh `maxLines` that fit `maxChars` together, in the order they were said. */
export function pickRules(state: OwnerRulesState, cfg: OwnerRulesConfig, now: number): string[] {
  const picked: string[] = [];
  let chars = 0;
  for (let i = state.rules.length - 1; i >= 0 && picked.length < cfg.maxLines; i--) {
    const rule = state.rules[i];
    if (!rule || !fresh(rule, state, now, cfg)) continue;
    if (chars + rule.text.length > cfg.maxChars) break;
    picked.unshift(rule.text);
    chars += rule.text.length;
  }
  return picked;
}

/** The prompt with the owner's rules after it; unchanged when there are none or it already has them. */
export function withOwnerRules(prompt: string, state: OwnerRulesState, cfg: OwnerRulesConfig, now: number): string {
  if (!cfg.enabled || cfg.maxLines <= 0 || prompt.includes(RULES_MARK)) return prompt;
  const picked = pickRules(state, cfg, now);
  if (picked.length === 0) return prompt;
  return `${prompt}\n\n${RULES_MARK} (the owner's own words from this session; they bind you too):\n${picked.map((r) => `- ${r}`).join('\n')}`;
}
