// Per-request slices of a spend row (`requests`, 0.3.32): the part of one ledger file's spend that
// belongs to each Corpags request, from the entries' `req` (lib/request.ts). spend.ts prices every
// entry once and adds the same figure to the row and to the entry's slice, so the slices never sum
// above the row; an entry without `req` goes into no slice. Field names are the service's contract
// (`POST /api/corp/spend`, each row's optional `requests`); docs/DATA.md, "Spend sync".

import { requestId } from './request.ts';

export type RequestSlice = {
  requestId: string;
  /** First and last entry `ts` of the request in this file, Unix ms. */
  firstAt: number;
  lastAt: number;
  turns: number;
  subagents: number;
  mainUsd: number;
  subUsd: number;
  packetUsd: number;
  modUsd: number;
  /**
   * Active time: the sum of the gaps between the request's consecutive `usage` entries in this row
   * (one session, one day), each gap counted only up to ACTIVE_GAP_MS inclusive; 0 with one entry.
   */
  activeMs: number;
};

export type Slices = Map<string, RequestSlice>;
/** Request id → the `ts` of its `usage` entries in the row, main and subagent alike. */
export type UsageTimes = Map<string, number[]>;

/** The longest gap between two usage entries that still counts as active work: 5 minutes. */
export const ACTIVE_GAP_MS = 300_000;

/** The sum of the gaps of at most ACTIVE_GAP_MS between consecutive times, in whole ms. */
export function activeMs(times: readonly number[]): number {
  const sorted = times.filter(Number.isFinite).sort((a, b) => a - b);
  let sum = 0;
  for (let i = 1; i < sorted.length; i++) {
    const gap = (sorted[i] ?? 0) - (sorted[i - 1] ?? 0);
    if (gap <= ACTIVE_GAP_MS) sum += gap;
  }
  return Math.max(0, Math.round(sum));
}

/** Notes a `usage` entry's time under its slice's request. */
export function noteUsage(times: UsageTimes, slice: RequestSlice | undefined, ts: number): void {
  if (!slice || !Number.isFinite(ts)) return;
  const list = times.get(slice.requestId);
  if (list) list.push(ts);
  else times.set(slice.requestId, [ts]);
}

/**
 * The slice an entry belongs to (made on first sight), its times moved to `ts`; undefined when the
 * entry names no valid request.
 */
export function sliceOf(slices: Slices, req: unknown, ts: number): RequestSlice | undefined {
  const id = requestId(req);
  if (!id) return undefined;
  let slice = slices.get(id);
  if (!slice) {
    slice = { requestId: id, firstAt: Infinity, lastAt: -Infinity, turns: 0, subagents: 0, mainUsd: 0, subUsd: 0, packetUsd: 0, modUsd: 0, activeMs: 0 };
    slices.set(id, slice);
  }
  if (Number.isFinite(ts)) {
    slice.firstAt = Math.min(slice.firstAt, ts);
    slice.lastAt = Math.max(slice.lastAt, ts);
  }
  return slice;
}

/** The slices in the order their requests began; a slice with no time takes the row's. */
export function sliceList(slices: Slices, rowFirst: number, rowLast: number, times: UsageTimes = new Map()): RequestSlice[] {
  const out = [...slices.values()].map((s) => ({
    ...s,
    activeMs: activeMs(times.get(s.requestId) ?? []),
    firstAt: Number.isFinite(s.firstAt) ? s.firstAt : rowFirst,
    lastAt: Number.isFinite(s.lastAt) ? s.lastAt : rowLast,
  }));
  return out.sort((a, b) => a.firstAt - b.firstAt);
}
