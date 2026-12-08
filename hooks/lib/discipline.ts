// Discipline guards, the one place register.ts calls: the requirement checklist (reqnote.ts) and the
// pending check run (pendingrun.ts). `afterCall` sees every finished tool call of a loop and answers with
// notes for its result and ledger lines; `onStop` answers a Stop of the main chat with a reason to hold
// it, or nothing; `onOwnerMessage` is the owner's task turn. State is plain data kept per session (the
// requirements) and per loop (the runs). Pure: no engine, no I/O, no clock.

import { ownerPart, taskReason } from './taskturn.ts';
import type { GovernorConfig } from './types.ts';
import { commitNote, newReqTrack, noteWork, startTask, stopReason, type ReqTrack } from './reqnote.ts';
import { commitRunNote, newRunTrack, noteRunCall, stopHold, type RunTrack } from './pendingrun.ts';
import { workEvent } from './workcalls.ts';

export type Discipline = { reqs: ReqTrack; runs: Map<string, RunTrack> };

/** `discipline` in the config: each guard has its own switch. */
export type DisciplineConfig = { requirements: boolean; pendingRun: boolean };

export type DisciplineOutcome = { notes: string[]; log: string[] };

/** What a Stop of the main chat carries that matters here. */
export type StopView = { agentId?: string; background?: readonly { id: string; status: string }[]; crons?: number };

export function newDiscipline(): Discipline {
  return { reqs: newReqTrack(), runs: new Map() };
}

/** A new chat (clear, resume): nothing of the old one is waited for or listed. */
export function resetDiscipline(d: Discipline): void {
  d.reqs = newReqTrack();
  d.runs.clear();
}

/** Loops tracked at once; the oldest is forgotten past this. */
const MAX_LOOPS = 100;

function runsOf(d: Discipline, loop: string): RunTrack {
  let track = d.runs.get(loop);
  if (!track) {
    track = newRunTrack();
    d.runs.set(loop, track);
    if (d.runs.size > MAX_LOOPS) d.runs.delete(d.runs.keys().next().value as string);
  }
  return track;
}

/**
 * An owner's message (not a notification or a hand-back). When it sets new work (lib/taskturn.ts: the
 * session's first request, a long one, or one with several requirements) its requirements fill the list.
 * `seenBefore`: the router already saw an owner message in this chat. Returns the ledger text when the list changed.
 */
export function onOwnerMessage(d: Discipline, cfg: DisciplineConfig, text: string, seenBefore: boolean, config: GovernorConfig): string | undefined {
  if (!cfg.requirements || ownerPart(text) === '') return undefined;
  const first = !seenBefore && !d.reqs.seen;
  d.reqs.seen = true;
  return taskReason(text, first, config) === undefined ? undefined : startTask(d.reqs, text);
}

/**
 * One finished call of `loop` (`main` or a subagent's id). A `git commit` while a check run is pending
 * gets the run note; the main chat's commit after edits gets the requirement checklist.
 */
export function afterCall(
  d: Discipline,
  cfg: DisciplineConfig,
  loop: string,
  call: { tool: string; input: Record<string, unknown>; output: string; failed: boolean },
): DisciplineOutcome {
  const out: DisciplineOutcome = { notes: [], log: [] };
  if (!cfg.requirements && !cfg.pendingRun) return out;
  const event = workEvent(call.tool, call.input, call.output, call.failed);
  const main = loop === 'main';
  if (cfg.requirements && main) noteWork(d.reqs, event);
  if (cfg.pendingRun) {
    const runs = runsOf(d, loop);
    noteRunCall(runs, call.tool, call.input, call.output, call.failed, event);
    const note = event === 'commit' ? commitRunNote(runs) : undefined;
    if (note) {
      out.notes.push(note);
      out.log.push(`pending-run: commit while ${runs.pending.length} check run(s) pending`);
    }
  }
  if (cfg.requirements && main && event === 'commit') {
    const note = commitNote(d.reqs);
    if (note) {
      out.notes.push(note);
      out.log.push(`requirements: checklist of ${d.reqs.items.length} at commit`);
    }
  }
  return out;
}

/**
 * A Stop of the main chat. A check run still going with edits since the last commit holds it, once per
 * run; else, when the chat is not merely paused for background work, edits the checklist has not been
 * said after hold it once. A subagent's stop is left alone.
 */
export function onStop(d: Discipline, cfg: DisciplineConfig, stop: StopView): { reason: string; log: string } | undefined {
  if (stop.agentId !== undefined) return undefined;
  if (cfg.pendingRun) {
    const live = stop.background ? stop.background.filter((t) => /run|pend/i.test(t.status)).map((t) => t.id) : undefined;
    const hold = stopHold(runsOf(d, 'main'), live);
    if (hold) return { reason: hold.reason, log: `pending-run: stop held for check run ${hold.runs.join(', ')}` };
  }
  const paused = (stop.background?.some((t) => /run|pend/i.test(t.status)) ?? false) || (stop.crons ?? 0) > 0;
  if (cfg.requirements && !paused) {
    const reason = stopReason(d.reqs);
    if (reason) return { reason: `<requirements-note>${reason}</requirements-note>`, log: `requirements: checklist of ${d.reqs.items.length} at the final answer` };
  }
  return undefined;
}
