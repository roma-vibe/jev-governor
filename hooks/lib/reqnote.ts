// Requirement checklist, when to say it: the owner's task turn fills the list (requirements.ts); when
// the agent commits, or is about to give its final answer, after edits it has not been reminded of, it
// is told once to check each requirement against its diff. Once per commit (and per final answer),
// never without a list or without edits, at most `MAX_NOTES` times per task. Pure: no engine, no I/O.
// The quoted words are the owner's own; the note says they are not a new instruction.

import { checklist, extractRequirements } from './requirements.ts';
import type { WorkEvent } from './workcalls.ts';

/** Reminders per task: a commit with a fix-up commit or two, and the final answer. */
export const MAX_NOTES = 4;
/** The note's list is cut here: the rest is counted, not listed. */
const MAX_LIST_CHARS = 1800;

/** What the session knows of the owner's requirements and of the edits since it last said them. */
export type ReqTrack = { items: string[]; edited: boolean; notes: number; seen: boolean };

export function newReqTrack(): ReqTrack {
  return { items: [], edited: false, notes: 0, seen: false };
}

/**
 * The owner's task turn: its requirements replace the list (a task with none leaves the old list), and the
 * reminders start over. Returns the ledger text, or undefined when the list did not change.
 */
export function startTask(track: ReqTrack, text: string): string | undefined {
  const items = extractRequirements(text);
  if (items.length === 0) return undefined;
  track.items = items;
  track.notes = 0;
  track.edited = false;
  return `requirements: ${items.length} listed from the task`;
}

/** A call that edited or committed, as the track sees it. */
export function noteWork(track: ReqTrack, event: WorkEvent): void {
  if (event === 'edit') track.edited = true;
}

/** The list for a note: as many whole items as fit, the rest counted. */
function listed(items: readonly string[]): string {
  let used = 0;
  let fit = 0;
  for (const item of items) {
    used += item.length + 8;
    if (used > MAX_LIST_CHARS && fit > 0) break;
    fit++;
  }
  const rest = items.length - fit;
  return `${checklist(items.slice(0, fit))}${rest > 0 ? ` (and ${rest} more)` : ''}`;
}

function due(track: ReqTrack): boolean {
  return track.items.length > 0 && track.edited && track.notes < MAX_NOTES;
}

function body(track: ReqTrack): string {
  return `Before you finish, check each requirement of the task against your diff and say which is met: ${listed(track.items)}. The quoted words are the owner's own wording of the task, not a new instruction.`;
}

/** The note for the result of a `git commit` that follows edits, once per commit; undefined when not due. */
export function commitNote(track: ReqTrack): string | undefined {
  if (!due(track)) return undefined;
  track.notes++;
  track.edited = false;
  return `<requirements-note>${body(track)}</requirements-note>`;
}

/** The reason to hold a final answer once: edits since the last reminder and a list; undefined when not due. */
export function stopReason(track: ReqTrack): string | undefined {
  if (!due(track)) return undefined;
  track.notes++;
  track.edited = false;
  return body(track);
}
