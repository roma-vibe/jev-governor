/**
 * Which dialog turns a memory reading takes. A turn is known by its prompt (`turnKey`), so a turn
 * that goes on after it was read keeps its key: a background agent's hand-back, or the person's
 * agents finishing, extend the last turn with a new final answer under the same prompt. Read once
 * at an interim point ("two agents are working, not yet verified"), it would never be read again
 * and the chat's note would keep that interim state. The mark of the last turn read (its key and a
 * hash of what it said) lets the reading take that turn once more when it changed. Pure.
 */

import type { Turn } from './capsule.ts';
import { turnKey } from './autosave.ts';

/** The last turn a reading took: its key and a hash of its answer and changed files then. */
export type ReadMark = { key: string; answer: string };

function hash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${(h >>> 0).toString(16)}:${text.length}`;
}

/** The mark of a turn as it stands now. */
export function markOf(turn: Pick<Turn, 'user' | 'answer' | 'edited'>): ReadMark {
  return { key: turnKey(turn), answer: hash(`${turn.answer.trim()}\n${turn.edited.join(',')}`) };
}

/** A mark read back from the chat's saved reading state; undefined when it is not one. */
export function readMark(raw: unknown): ReadMark | undefined {
  if (raw === null || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  return typeof r.key === 'string' && typeof r.answer === 'string' ? { key: r.key, answer: r.answer } : undefined;
}

/**
 * The turns to read, in the conversation's order: the turns not read yet that are worth reading
 * (`worth`), and beside them the turn last read when it went on since. That one is taken whatever
 * its answer's length now ("Both passed. Shipped." is the end state too), also when new turns came
 * after it; `again` is its key.
 */
export function turnsToRead<T extends Pick<Turn, 'user' | 'answer' | 'edited'>>(
  turns: readonly T[],
  read: ReadonlySet<string>,
  last: ReadMark | undefined,
  worth: (turn: T) => boolean = () => true,
): { turns: T[]; again?: string } {
  const marked = last ? turns.findLast((t) => turnKey(t) === last.key) : undefined;
  const changed = marked && marked.answer.trim() !== '' && markOf(marked).answer !== last!.answer ? marked : undefined;
  const picked = turns.filter((t) => t === changed || (worth(t) && !read.has(turnKey(t))));
  return changed ? { turns: picked, again: last!.key } : { turns: picked };
}
