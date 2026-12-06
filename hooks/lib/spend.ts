// One spend row per ledger file (`ledger/<day>/<session>.jsonl`) for Corpags' spend page
// (`POST /api/corp/spend`): what the chat cost in API-equivalent dollars at list prices, split by
// main chat, subagents and the mod's own calls, plus what the Corporation's briefs added to it.
// Pure: the mod (hooks/register.ts) and scripts/spend-sync.ts read the files and send the rows
// (hooks/lib/spendsync.ts). The field list is the service's contract; docs/DATA.md, "Spend sync".

import { familyOf, PRICES, usageCost, type Family } from './savings.ts';
import { noteUsage, sliceList, sliceOf, type RequestSlice, type Slices, type UsageTimes } from './spendreq.ts';
import type { LedgerEntry } from './types.ts';

export type SpendRow = {
  session: string;
  day: string;
  /** Folder basename: the last ledger `project` that is not `spare-*`, else the cwd's, else "". */
  project: string;
  /** The full folder when known (the current session, or the transcript's first `cwd`), else "". */
  cwd: string;
  /** First and last entry `ts`, Unix ms. */
  firstAt: number;
  lastAt: number;
  modVersion: string;
  turns: number;
  subagents: number;
  mainUsd: number;
  subUsd: number;
  /** The part of `subUsd` spent by Corpags packet subagents (`agent` matches /packet/i). */
  packetUsd: number;
  modUsd: number;
  tokensIn: number;
  tokensOut: number;
  cacheRead: number;
  cacheWrite: number;
  /** Corpags briefs added to the chat (`memory.action: "corp"`, ok). */
  briefs: number;
  briefChars: number;
  /** ESTIMATE, upper bound: the briefs' tokens re-read by every later main request, plus one write each. */
  briefTaxUsd: number;
  scheduled: boolean;
  loop: boolean;
  corpOff: boolean;
  /**
   * The row's spend per Corpags request (entries' `req`, 0.3.32), in the order the requests began;
   * empty for a file written before it or with no request. Never sums above the row's totals.
   */
  requests: RequestSlice[];
};

/** Session ids the service takes; a file named otherwise is never sent (it would fail its batch). */
export const SESSION_RE = /^[A-Za-z0-9_-]{1,80}$/;
/** The desktop app's spare folders: not a project. */
export const SPARE_RE = /^spare-/;
const CHARS_PER_TOKEN = 3.5;
const LOOP_MARK = 'name="corpags-loop"';
const MAX_PROJECT = 120;
const MAX_CWD = 500;
const MAX_VERSION = 20;

/** A `YYYY-MM-DD` that is a real date. */
export function isSpendDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const t = Date.parse(`${day}T00:00:00.000Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === day;
}

/** The project label of a folder: its basename, "" for a spare folder. */
export function projectOf(cwd: string): string {
  const name = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
  return SPARE_RE.test(name) ? '' : name.slice(0, MAX_PROJECT);
}

/** The cwd as the service takes it (at most 500 characters). */
export function cwdField(cwd: string): string {
  return cwd.slice(0, MAX_CWD);
}

type Obj = Record<string, unknown>;
type Usage = NonNullable<LedgerEntry['usage']>;
type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number };

const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
/** A token or character count: finite and ≥ 0, else 0. */
const count = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0);
const str = (x: unknown): string => (typeof x === 'string' ? x : '');

function tokens(x: unknown): Tokens | undefined {
  if (!isObj(x)) return undefined;
  return { input: count(x.input), output: count(x.output), cacheRead: count(x.cacheRead), cacheWrite: count(x.cacheWrite) };
}

function usageOf(x: unknown): Usage | undefined {
  const t = tokens(x);
  if (!t || !isObj(x)) return undefined;
  const long = isObj(x.long) ? tokens(x.long) : undefined;
  return { model: str(x.model), ...t, ...(long && isObj(x.long) ? { long: { ...long, steps: count(x.long.steps) } } : {}) };
}

function parse(line: string): Obj | undefined {
  if (!line.trim()) return undefined;
  try {
    const e: unknown = JSON.parse(line);
    return isObj(e) && typeof e.kind === 'string' ? e : undefined;
  } catch {
    return undefined;
  }
}

function emptyRow(session: string, day: string): SpendRow {
  return {
    session,
    day,
    project: '',
    cwd: '',
    firstAt: 0,
    lastAt: 0,
    modVersion: '',
    turns: 0,
    subagents: 0,
    mainUsd: 0,
    subUsd: 0,
    packetUsd: 0,
    modUsd: 0,
    tokensIn: 0,
    tokensOut: 0,
    cacheRead: 0,
    cacheWrite: 0,
    briefs: 0,
    briefChars: 0,
    briefTaxUsd: 0,
    scheduled: false,
    loop: false,
    corpOff: false,
    requests: [],
  };
}

/**
 * The row of one ledger file, undefined when it has no `usage`, `turn` or `mod-call` entry (nothing
 * was spent or asked there). Lines that are not JSON are skipped. `cwd` is left "" (the caller knows
 * it), and so is `project` when the ledger names only spare folders.
 */
export function spendRow(text: string, day: string, session: string): SpendRow | undefined {
  const row = emptyRow(session, day);
  let spent = false;
  let first = Infinity;
  let last = -Infinity;
  // Brief tax: the briefs' tokens so far, those not yet written to the cache, the main chat's model.
  let briefTokens = 0;
  let unwritten = 0;
  let family: Family | undefined;
  const slices: Slices = new Map();
  const usageTimes: UsageTimes = new Map();
  for (const line of text.split('\n')) {
    const e = parse(line);
    if (!e) continue;
    const ts = Date.parse(str(e.ts));
    if (Number.isFinite(ts)) {
      first = Math.min(first, ts);
      last = Math.max(last, ts);
    }
    // The request this entry's spend belongs to (none without `req`); a consult entry opens its slice.
    const consult = e.kind === 'memory' && isObj(e.memory) && e.memory.action === 'corp' ? e.memory.requestId : undefined;
    const slice = sliceOf(slices, e.req ?? consult, ts);
    if (typeof e.v === 'string') row.modVersion = e.v.slice(0, MAX_VERSION);
    const project = str(e.project);
    if (project && !SPARE_RE.test(project)) row.project = project.slice(0, MAX_PROJECT);

    if (e.kind === 'usage') {
      spent = true;
      noteUsage(usageTimes, slice, ts);
      const u = usageOf(e.usage);
      if (!u) continue;
      row.tokensIn += u.input;
      row.tokensOut += u.output;
      row.cacheRead += u.cacheRead;
      row.cacheWrite += u.cacheWrite;
      const ran = familyOf(u.model);
      if (e.scope === 'subagent') {
        const cost = ran ? usageCost(u, ran, false) : 0;
        row.subUsd += cost;
        if (slice) slice.subUsd += cost;
        if (/packet/i.test(str(e.agent))) {
          row.packetUsd += cost;
          if (slice) slice.packetUsd += cost;
        }
        continue;
      }
      if (ran) {
        const cost = usageCost(u, ran, true);
        row.mainUsd += cost;
        if (slice) slice.mainUsd += cost;
        family = ran;
      }
      const price = PRICES[family ?? 'opus'];
      row.briefTaxUsd += (unwritten * price.write1h + briefTokens * (count(e.steps) || 1) * price.cacheRead) / 1e6;
      unwritten = 0;
    } else if (e.kind === 'turn') {
      spent = true;
      if (e.scope !== 'main') continue;
      row.turns++;
      if (slice) slice.turns++;
      if (e.origin === 'scheduled-trigger') {
        row.scheduled = true;
        if (str(e.text).includes(LOOP_MARK)) row.loop = true;
      }
    } else if (e.kind === 'mod-call') {
      spent = true;
      const t = tokens(e.call);
      const call = isObj(e.call) ? e.call : {};
      const ran = familyOf(str(call.model));
      if (t && ran) {
        const cost = usageCost({ model: str(call.model), ...t }, ran, call.purpose === 'handoff');
        row.modUsd += cost;
        if (slice) slice.modUsd += cost;
      }
    } else if (e.kind === 'subagent') {
      row.subagents++;
      if (slice) slice.subagents++;
    } else if (e.kind === 'memory' && isObj(e.memory) && e.memory.action === 'corp' && e.memory.ok === true) {
      const chars = Math.round(count(e.memory.chars));
      row.briefs++;
      row.briefChars += chars;
      briefTokens += chars / CHARS_PER_TOKEN;
      unwritten += chars / CHARS_PER_TOKEN;
    } else if (e.kind === 'chat' && Array.isArray(e.reasons) && e.reasons.some((r) => typeof r === 'string' && r.includes('corpags off'))) {
      row.corpOff = true;
    }
  }
  if (!spent) return undefined;
  // A brief no main request followed is still written once.
  if (unwritten > 0) row.briefTaxUsd += (unwritten * PRICES[family ?? 'opus'].write1h) / 1e6;
  const midnight = Date.parse(`${day}T00:00:00.000Z`);
  row.firstAt = Number.isFinite(first) ? first : Number.isFinite(midnight) ? midnight : 0;
  row.lastAt = Number.isFinite(last) ? last : row.firstAt;
  for (const k of ['tokensIn', 'tokensOut', 'cacheRead', 'cacheWrite'] as const) row[k] = Math.round(row[k]);
  row.requests = sliceList(slices, row.firstAt, row.lastAt, usageTimes);
  return row;
}
