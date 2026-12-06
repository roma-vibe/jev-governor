/**
 * What saving does with one checked candidate fact against the facts stored already (lib/autosave.ts
 * reads the candidates, register.ts writes them). Pure.
 *
 * A candidate may retire a stored fact (`replaces`) only when the reading model was shown that fact,
 * it lives in the memory the candidate goes to, and it is neither pinned nor of core importance:
 * a project fact never retires a preference the person pinned, nor one memory's fact another's.
 * Otherwise the candidate is saved as new and nothing is retired.
 *
 * A candidate whose copy the destination already holds is not added again, also when it replaces
 * one (a reading run twice after a failed save): only the retirement is done, which the earlier
 * save may have left undone.
 */

import { sameFact } from './mnema.ts';

/** A stored fact the reading model was shown, with the memory it lives in. */
export type ShownFact = { id?: string; memory: string; pinned?: boolean; importance?: string };

/** A fact the destination memory holds. */
export type HeldFact = { id: string; text: string };

export type SavePlan = { add: boolean; retire?: string };

/** The id `replaces` may retire, or undefined when it names no fact the candidate is allowed to retire. */
export function retirable(replaces: string | undefined, target: string, shown: readonly ShownFact[]): string | undefined {
  if (!replaces) return undefined;
  const old = shown.find((f) => f.id === replaces);
  if (!old || old.memory !== target || old.pinned === true || old.importance === 'core') return undefined;
  return replaces;
}

/** Whether to add the candidate to `target`, and which stored fact it retires. */
export function planSave(candidate: { text: string; replaces?: string }, target: string, shown: readonly ShownFact[], held: readonly HeldFact[]): SavePlan {
  const retire = retirable(candidate.replaces, target, shown);
  // The fact being retired is no copy: the candidate is its newer version.
  const copy = held.some((f) => f.id !== retire && sameFact(f.text, candidate.text));
  return { add: !copy, ...(retire ? { retire } : {}) };
}
