// A "care turn": the owner corrects the previous answer or asks for a careful look. Such a turn
// is never run on a weaker model than the chat is on, and never at a low effort. Pure.

import { EFFORTS, type Effort, type GovernorConfig } from './types.ts';

/**
 * Words (Russian and English) that ask for care. Each is matched from a word start ("analy" finds
 * "analysis"); one with a space is matched as whole words ("не то" is not "не только").
 */
export const CARE_WORDS: string[] = [
  'внимательн', 'проверь', 'перепровер', 'ошибаешься', 'ошибся', 'не то',
  'анализ', 'analy', 'careful', 'double-check', 'double check',
];

function escape(word: string): string {
  return word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The first care word in `text`, if any. */
export function careWord(text: string | undefined, words: readonly string[] = CARE_WORDS): string | undefined {
  if (!text) return undefined;
  const t = text.toLowerCase().replace(/ё/g, 'е');
  for (const word of words) {
    const w = word.toLowerCase().replace(/ё/g, 'е');
    if (!w) continue;
    const end = w.includes(' ') ? '(?![\\p{L}\\p{N}])' : '';
    if (new RegExp(`(?<![\\p{L}\\p{N}])${escape(w)}${end}`, 'u').test(t)) return word;
  }
  return undefined;
}

/** Why this turn needs care (for the ledger), or undefined. */
export function careReason(
  signals: { correction?: number },
  text: string | undefined,
  config: GovernorConfig,
): string | undefined {
  const r = config.router;
  const correction = signals.correction ?? 0;
  if (correction >= r.careCorrectionAt) return `correction ${correction.toFixed(2)}`;
  const word = careWord(text, r.careWords);
  return word ? `care word "${word}"` : undefined;
}

/**
 * A kept decision (Jev unreachable, a bare follow-up) for a request with a care word: its effort
 * is lifted to `careMinEffort`; the model is not touched.
 */
export function liftForCare<T extends { effort: Effort }>(kept: T, text: string | undefined, config: GovernorConfig): T {
  const word = careWord(text, config.router.careWords);
  const floor = config.router.careMinEffort;
  if (!word || EFFORTS.indexOf(kept.effort) >= EFFORTS.indexOf(floor)) return kept;
  return { ...kept, effort: floor };
}
