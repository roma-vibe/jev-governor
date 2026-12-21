// Corpags (`corp.*`) later in a chat: whether a new task of the owner is put to the corporations
// again, and what is not repeated when it is. Pure; register.ts makes the call and keeps the store.
//
// Why: on 2026-12-04..06 (two long chats) the brief came once, at the chat's start. A day later the
// owner gave a new task in the same chat, nothing was consulted, and rules from the old brief were
// broken. Nobody calls `consult` by hand (none of 12 sessions in an A/B did), so the mod does it on
// a new task, once per task, naming the facts the chat already has so they are not given twice.

import { isLightMessage, ownerPart, taskReason } from './taskturn.ts';
import type { GovernorConfig } from './types.ts';

/** What the mod knows of the corporations in one chat. Kept in the store (`corp-state:<session>`). */
export type CorpMemory = {
  /** The chat it belongs to. */
  session: string;
  /** A degraded or unanswered consult was already reported to the owner. */
  warned?: true;
  /** Fact ids the chat already has (the memory's notes, earlier briefs); forgotten after a compaction. */
  given: string[];
  /** Consults made, when the last one was, and the owner's text it answered (cut). */
  consults: number;
  lastAt: number;
  lastTask: string;
  /** `S.mainTurns` at the last consult in this process (not kept: a resumed process counts anew). */
  lastTurn: number;
  /** When the owner last wrote. */
  ownerAt: number;
  /** What the chat was shown (the memory's notes, earlier briefs), to spot a rule given twice when ids are missing; not kept. */
  shownText: string;
};

export const newCorpMemory = (session = ''): CorpMemory => ({ session, given: [], consults: 0, lastAt: 0, lastTask: '', lastTurn: -Infinity, ownerAt: 0, shownText: '' });

/** What one owner turn decided. */
export type CorpDecision = { consult: boolean; why: 'new-task' | `skipped:${string}`; detail?: string };

/** A text this short after a pause is still a new task (the task tracker wants 400 chars or two requirements). */
const PAUSE_MIN_CHARS = 80;
/** Share of the shorter text's words found in the other below which the topic has changed. */
export const TOPIC_OVERLAP = 0.25;

/** The words of a text, lower case, cut to five letters (Russian endings, English plurals), no short ones. */
function stems(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().replace(/<[^>]*>/g, ' ').split(/[^\p{L}\p{N}_]+/u)) if (w.length >= 4) out.add(w.slice(0, 5));
  return out;
}

/** The share of the shorter text's words that the other has too (1: one holds the other). */
export function textOverlap(a: string, b: string): number {
  const x = stems(a);
  const y = stems(b);
  const small = x.size <= y.size ? x : y;
  const big = small === x ? y : x;
  if (small.size === 0) return 0;
  let same = 0;
  for (const w of small) if (big.has(w)) same++;
  return same / small.size;
}

const hours = (ms: number): string => `${Math.round((ms / 3_600_000) * 10) / 10}h`;

/**
 * Whether the owner's message later in a chat is a new task for the corporations. `origin`: the
 * prompt's kind (undefined, composer, bridge, sdk: the owner typed it). Order: switches, who wrote,
 * light chatter, the chat's limits, then the task test and the continuation test.
 */
export function decideLater(
  mem: CorpMemory,
  turn: { origin?: string; text: string; now: number; mainTurns: number },
  config: GovernorConfig,
): CorpDecision {
  const c = config.corp;
  const skip = (reason: string, detail?: string): CorpDecision => ({ consult: false, why: `skipped:${reason}`, ...(detail ? { detail } : {}) });
  if (!c.enabled || !c.laterTasks) return skip('off');
  const k = turn.origin ?? '';
  if (/notification/.test(k) || /^\s*<task-notification/.test(turn.text)) return skip('notification');
  if (/agent|subagent|teammate/.test(k)) return skip('subagent');
  if (!['', 'composer', 'bridge', 'sdk'].includes(k)) return skip('not-owner', k);
  const words = ownerPart(turn.text);
  if (!words) return skip('notification');
  if (isLightMessage(words)) return skip('light');
  if (mem.consults >= c.maxPerSession) return skip('cap', `${mem.consults} consults`);
  if (turn.mainTurns - mem.lastTurn < c.minTurns) return skip('rate', `${turn.mainTurns - mem.lastTurn} of ${c.minTurns} turns`);
  const since = mem.ownerAt || mem.lastAt;
  const paused = since === 0 || turn.now - since >= c.gapMinutes * 60_000;
  const task = taskReason(words, false, config);
  if (!task && !(paused && words.length >= PAUSE_MIN_CHARS)) return skip('not-task');
  if (paused) return { consult: true, why: 'new-task', detail: since === 0 ? 'pause unknown' : `pause ${hours(turn.now - since)}` };
  const overlap = mem.lastTask ? textOverlap(words, mem.lastTask) : 0;
  if (overlap < TOPIC_OVERLAP) return { consult: true, why: 'new-task', detail: `topic ${Math.round(overlap * 100) / 100}` };
  return skip('same-task', `overlap ${Math.round(overlap * 100) / 100}`);
}

/** Facts a text names: the memory's `(id X)` and the corporations' `[f:X]`. */
export function idsIn(text: string | undefined): string[] {
  const t = text ?? '';
  const ids = [...t.matchAll(/\(id ([0-9A-Za-z][0-9A-Za-z._-]{2,80})\)/g), ...t.matchAll(/\[f:([0-9A-Za-z][0-9A-Za-z._-]{2,80})\]/g)].map((m) => m[1]!);
  return [...new Set(ids)];
}

const GIVEN_MAX = 300;

/** Adds ids to what the chat has (newest kept past the cap). */
export function noteGiven(mem: CorpMemory, ids: readonly string[], text?: string): void {
  mem.given = [...new Set([...mem.given, ...ids])].slice(-GIVEN_MAX);
  if (text) mem.shownText = `${mem.shownText}\n${text}`.slice(-40_000);
}

/** The chat's context was compacted: what was shown may be gone, so it is given again if it matters. */
export function forgetGiven(mem: CorpMemory): void {
  mem.given = [];
  mem.shownText = '';
}

/** A consult was made: the counters, the task it answered, and the ids it showed. */
export function recordConsult(mem: CorpMemory, at: { now: number; mainTurns: number; task: string; ids: readonly string[]; text: string }): void {
  mem.consults++;
  mem.lastAt = at.now;
  mem.lastTurn = at.mainTurns;
  mem.lastTask = at.task.slice(0, 1_500);
  noteGiven(mem, at.ids, at.text);
}

const ALSO = 'Also in force, given to you earlier in this session:';
const RULE = /^\s*[-*]\s*\[f:([0-9A-Za-z][0-9A-Za-z._-]{2,80})\]\s*(.*)$/;
const flat = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * The brief without the owner's rules the chat already has: a rule line (`- [f:id] text`) whose id
 * is in `given`, or whose words stand in the memory block of the same turn, becomes an id in one
 * "Also in force" line (the service writes the same line for ids it was told; an old one is merged
 * into, never doubled). Headings left with nothing under them go.
 */
export function dropGiven(text: string, given: readonly string[], memoryBlock?: string): { text: string; dropped: number } {
  const have = new Set(given);
  const memory = flat(memoryBlock ?? '');
  const lines = text.split('\n');
  const out: string[] = [];
  const dropped: string[] = [];
  let at = -1;
  let also = -1;
  for (const line of lines) {
    const rule = RULE.exec(line);
    if (rule) {
      const body = flat(rule[2]!.replace(/^\(?(?:replaces [^)]*\)|owner-correction)\s*/, ''));
      if (have.has(rule[1]!) || (body.length >= 20 && memory.includes(body))) {
        if (at < 0) at = out.length;
        dropped.push(rule[1]!);
        continue;
      }
    }
    if (line.startsWith(ALSO)) also = out.length;
    out.push(line);
  }
  if (dropped.length === 0) return { text, dropped: 0 };
  const merged = [...new Set([...(also >= 0 ? idsIn(out[also]) : []), ...dropped])].map((id) => `[f:${id}]`);
  let list = '';
  for (const m of merged) if ((list + m).length <= 500) list += (list ? ', ' : '') + m;
  const line = `${ALSO} ${list}.`;
  if (also >= 0) out[also] = line;
  else out.splice(Math.min(at, out.length), 0, line);
  const clean = out.filter((l, i) => !(l.startsWith('### ') && (out[i + 1] === undefined || out[i + 1]!.startsWith('#') || out[i + 1]!.startsWith(ALSO))));
  return { text: clean.join('\n'), dropped: dropped.length };
}

/** Reads what the store kept for a chat. */
export function readCorpMemory(raw: unknown, session: string): CorpMemory {
  const mem = newCorpMemory(session);
  if (!raw || typeof raw !== 'object') return mem;
  const r = raw as Record<string, unknown>;
  if (r.warned === true) mem.warned = true;
  if (Array.isArray(r.given)) mem.given = r.given.filter((x): x is string => typeof x === 'string').slice(-GIVEN_MAX);
  if (typeof r.consults === 'number' && Number.isFinite(r.consults)) mem.consults = Math.max(0, Math.floor(r.consults));
  if (typeof r.lastAt === 'number' && Number.isFinite(r.lastAt)) mem.lastAt = r.lastAt;
  if (typeof r.ownerAt === 'number' && Number.isFinite(r.ownerAt)) mem.ownerAt = r.ownerAt;
  if (typeof r.lastTask === 'string') mem.lastTask = r.lastTask.slice(0, 1_500);
  return mem;
}

/** What goes to the store (the turn counter stays out: it means nothing in another process). */
export function corpMemoryRecord(mem: CorpMemory): Omit<CorpMemory, 'lastTurn' | 'session' | 'shownText'> {
  return { ...(mem.warned ? { warned: true } : {}), given: mem.given, consults: mem.consults, lastAt: mem.lastAt, lastTask: mem.lastTask, ownerAt: mem.ownerAt };
}
