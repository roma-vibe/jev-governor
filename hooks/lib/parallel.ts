// Parallel work: how to prepare parts that can run at once, and the two notes that catch work
// growing in one place — a subagent past `agents.splitAt` tool calls, and the main chat editing
// files itself past `agents.soloEditsAt` with no subagent in the turn.
//
// Measured 9–23 November 2026: 22% of 676 subagents made over 200 tool calls and 56 over 400 (up to
// 5000 over 15 hours), against the guide's ~100; 13 main turns changed files 30+ times themselves
// with no subagent at all. Spawning in parallel was already the norm (11 of 259 large agents ran alone).

/** How to cut work into parts that run at the same time (the Agent tool's description, the notes). */
export const PARALLEL_RECIPE = `Running parts in parallel (big work: a new project, a large feature, several modules, services or pages):
1. Fix the contract first, yourself: the types, API, schema or file layout the parts share, written into the briefs (or one file every brief names).
2. Give each part files it alone changes. Shared files (route lists, mod.rs/index files, package manifests, migrations order) are changed only by you when you integrate.
3. Writers in one repository get \`isolation: "worktree"\` or folders of their own, so they never overwrite each other.
4. Start every independent part in one message; a part that needs another's result goes into the next wave.
5. Each part has a check of its own that runs without the others (its own crate, package or test file), and reports what it changed.
6. You merge, run the full check and fix the seams. Up to 5–6 agents at once is normal; one agent alone only for work that does not divide.`;

/** Once a subagent has made this many times `splitAt` tool calls, it is told again (once). */
const SPLIT_AGAIN = 3;

export type SplitTrack = { calls?: number; splitNotes?: number };

/** Count a subagent's tool call; true when this call crosses a point where the split note is due. */
export function noteSubCall(sub: SplitTrack, splitAt: number): boolean {
  sub.calls = (sub.calls ?? 0) + 1;
  if (splitAt <= 0) return false;
  const notes = sub.splitNotes ?? 0;
  const due = notes === 0 ? splitAt : notes === 1 ? splitAt * SPLIT_AGAIN : Infinity;
  if (sub.calls < due) return false;
  sub.splitNotes = notes + 1;
  return true;
}

/** Read by a subagent that has grown past the size one worker should have. */
export function splitNote(calls: number): string {
  return `<parallel-note>You have made ${calls} tool calls on this task: far more than one worker should take (about 100), and the rest likely runs faster in parallel. If the remaining work divides into independent parts, stop at the next clean point: leave the code building (commit if you work in a branch or worktree) and end with a report that lists what is done and the remaining work as separate parts, each with its goal, the files it alone would change, and how to check it — your lead will run them at the same time. If you are close to done, or what remains is one indivisible change, carry on.</parallel-note>`;
}

export type SoloTrack = { ownEdits?: number; spawns?: number; soloNoted?: boolean };

/** Count a main-chat tool call of the turn; true when the solo note is due (once per turn). */
export function noteMainCall(turn: SoloTrack, kind: 'edit' | 'spawn' | 'other', soloEditsAt: number): boolean {
  if (kind === 'spawn') turn.spawns = (turn.spawns ?? 0) + 1;
  if (kind !== 'edit') return false;
  turn.ownEdits = (turn.ownEdits ?? 0) + 1;
  if (soloEditsAt <= 0 || turn.soloNoted || (turn.spawns ?? 0) > 0 || turn.ownEdits < soloEditsAt) return false;
  turn.soloNoted = true;
  return true;
}

/** Read by the main chat when it keeps building alone. */
export function soloNote(edits: number): string {
  return `<parallel-note>You have changed files ${edits} times in this task yourself, with no subagent. If what is left is big and divides (several modules, services, pages, or code and tests apart), split it now into parallel subagents and keep the integration and the checks yourself; the owner prefers speed to the extra cost of more agents. If it is one coherent change near its end, carry on.

${PARALLEL_RECIPE}</parallel-note>`;
}
