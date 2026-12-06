import { describe, expect, it } from 'vitest';

import { usageCost } from '../hooks/lib/savings.ts';
import { spendRow, type SpendRow } from '../hooks/lib/spend.ts';
import { freshSpendState, syncSpend, type SpendEntry, type SpendIo } from '../hooks/lib/spendsync.ts';

const DAY = '2026-11-21';
const A = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const B = '1b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e';
const T0 = Date.parse(`${DAY}T10:00:00.000Z`);
const ts = (min: number): string => new Date(T0 + min * 60_000).toISOString();
const line = (min: number, entry: Record<string, unknown>): string => JSON.stringify({ ts: ts(min), session: 's1', project: 'app', v: '0.3.32', ...entry });
const tok = (model: string, input = 100, output = 2_000, cacheRead = 300_000, cacheWrite = 10_000) => ({ model, input, output, cacheRead, cacheWrite });
const row = (lines: string[]): SpendRow => {
  const r = spendRow(lines.join('\n'), DAY, 's1');
  if (!r) throw new Error('no row');
  return r;
};
const without = (lines: string[]): string[] =>
  lines.map((l) => {
    const { req: _req, ...rest } = JSON.parse(l) as Record<string, unknown>;
    const memory = rest.memory as Record<string, unknown> | undefined;
    if (memory) delete memory.requestId;
    return JSON.stringify(rest);
  });
const totals = (r: SpendRow): Omit<SpendRow, 'requests'> => {
  const { requests: _requests, ...rest } = r;
  return rest;
};
const sum = (r: SpendRow, k: 'mainUsd' | 'subUsd' | 'packetUsd' | 'modUsd' | 'turns' | 'subagents'): number => r.requests.reduce((n, s) => n + s[k], 0);

const opus = tok('claude-opus-5-5');
const sonnet = tok('claude-sonnet-5-5', 5, 300, 20_000, 2_000);
const haiku = tok('claude-haiku-5-5', 50, 800, 90_000, 4_000);
const call = { purpose: 'route', model: 'claude-haiku-5-5', input: 1_000, output: 50, cacheRead: 0, cacheWrite: 0 };

/** Request A, then B; a subagent spawned under A reports after B's consult; some spend has no request. */
const LEDGER = [
  line(0, { kind: 'turn', scope: 'main', text: 'before any consult' }),
  line(0, { kind: 'usage', scope: 'main', usage: haiku }),
  line(1, { kind: 'memory', memory: { action: 'corp', for: 'prompt', ok: true, chars: 700, requestId: A } }),
  line(2, { kind: 'turn', scope: 'main', req: A }),
  line(2, { kind: 'mod-call', call, req: A }),
  line(3, { kind: 'subagent', scope: 'subagent', agentId: 'ag-1', req: A }),
  line(4, { kind: 'usage', scope: 'main', usage: opus, req: A }),
  line(10, { kind: 'memory', memory: { action: 'corp', for: 'prompt', ok: true, chars: 900, requestId: B } }),
  line(11, { kind: 'turn', scope: 'main', req: B }),
  line(12, { kind: 'subagent', scope: 'subagent', agentId: 'ag-2', agent: 'packet-runner', req: B }),
  line(13, { kind: 'usage', scope: 'subagent', agentId: 'ag-2', agent: 'packet-runner', usage: sonnet, req: B }),
  line(14, { kind: 'usage', scope: 'main', usage: opus, req: B }),
  // The subagent spawned under A ends after B was asked: its usage carries A.
  line(15, { kind: 'usage', scope: 'subagent', agentId: 'ag-1', usage: haiku, req: A }),
  line(16, { kind: 'mod-call', call }),
];

describe('spend per Corpags request (requests)', () => {
  it('slices the row per request, priced as the totals, in the order the requests began', () => {
    const r = row(LEDGER);
    expect(r.requests).toEqual([
      {
        requestId: A,
        firstAt: T0 + 60_000,
        lastAt: T0 + 15 * 60_000,
        turns: 1,
        subagents: 1,
        mainUsd: usageCost(opus, 'opus', true),
        subUsd: usageCost(haiku, 'haiku', false),
        packetUsd: 0,
        modUsd: usageCost(call, 'haiku', false),
        // Its usage at 4 and 15 min: one 11-minute gap, longer than 5 minutes, adds nothing.
        activeMs: 0,
      },
      {
        requestId: B,
        firstAt: T0 + 10 * 60_000,
        lastAt: T0 + 14 * 60_000,
        turns: 1,
        subagents: 1,
        mainUsd: usageCost(opus, 'opus', true),
        subUsd: usageCost(sonnet, 'sonnet', false),
        packetUsd: usageCost(sonnet, 'sonnet', false),
        modUsd: 0,
        // Subagent usage at 13 min, main at 14: one minute.
        activeMs: 60_000,
      },
    ]);
  });

  it('active time sums the gaps between usage entries up to exactly 5 minutes; 5 min + 1 ms adds nothing', () => {
    const at = (ms: number, entry: Record<string, unknown>): string => JSON.stringify({ ts: new Date(T0 + ms).toISOString(), session: 's1', v: '0.3.32', ...entry });
    const r = row([
      at(0, { kind: 'usage', scope: 'main', usage: opus, req: A }),
      // Out of file order: the subagent's entry is written late but counts by its time, under A.
      at(600_001 + 1_000, { kind: 'usage', scope: 'subagent', agentId: 'ag-1', usage: haiku, req: A }),
      at(300_000, { kind: 'usage', scope: 'main', usage: opus, req: A }), // gap 300 000: counts
      at(600_001, { kind: 'usage', scope: 'main', usage: opus, req: A }), // gap 300 001: nothing
      at(700_000, { kind: 'usage', scope: 'main', usage: opus, req: B }), // one entry: 0
      at(700_000, { kind: 'turn', scope: 'main', req: B }),
      at(700_500, { kind: 'usage', scope: 'main', usage: opus }), // no request: in no slice
    ]);
    expect(r.requests.map((s) => [s.requestId, s.activeMs])).toEqual([
      [A, 300_000 + 1_000],
      [B, 0],
    ]);
  });

  it('a subagent spawned under A whose usage comes after B was asked counts for A', () => {
    const r = row(LEDGER);
    const [a, b] = r.requests;
    expect(a?.subUsd).toBe(usageCost(haiku, 'haiku', false));
    expect(b?.subUsd).toBe(usageCost(sonnet, 'sonnet', false));
    expect(a?.lastAt).toBeGreaterThan(b?.lastAt ?? Infinity);
  });

  it('spend without a request goes into no slice; the slices never sum above the totals', () => {
    const r = row(LEDGER);
    expect(r.turns - sum(r, 'turns')).toBe(1);
    expect(r.mainUsd - sum(r, 'mainUsd')).toBeCloseTo(usageCost(haiku, 'haiku', true), 12);
    expect(r.modUsd - sum(r, 'modUsd')).toBeCloseTo(usageCost(call, 'haiku', false), 12);
    for (const k of ['mainUsd', 'subUsd', 'packetUsd', 'modUsd', 'turns', 'subagents'] as const) expect(sum(r, k)).toBeLessThanOrEqual(r[k]);
    // An id that is not one is no request.
    expect(row([line(0, { kind: 'turn', scope: 'main', req: 'req-a' }), line(1, { kind: 'turn', scope: 'main', req: A.toUpperCase() })]).requests).toEqual([]);
  });

  it('leaves the totals as they were: a file without requests has no slices and the same row', () => {
    const r = row(LEDGER);
    const old = row(without(LEDGER));
    expect(old.requests).toEqual([]);
    expect(totals(r)).toEqual(totals(old));
  });

  it('the synced row carries its slices to the service', async () => {
    const L = '/data/ledger';
    const text = LEDGER.join('\n');
    const io: SpendIo & { posts: SpendRow[][] } = {
      posts: [],
      list: async (dir) => {
        const entries: Record<string, SpendEntry[]> = {
          [L]: [{ name: DAY, kind: 'dir', size: 0, mtimeMs: 0 }],
          [`${L}/${DAY}`]: [{ name: 's1.jsonl', kind: 'file', size: text.length, mtimeMs: 5 }],
        };
        const out = entries[dir];
        if (!out) throw new Error(`ENOENT ${dir}`);
        return out;
      },
      read: async (_path, range) => text.slice(range.offset, range.offset + range.length),
      post: async (rows) => {
        io.posts.push([...rows]);
        return true;
      },
    };
    const result = await syncSpend(io, freshSpendState(), { ledgerDir: L, projectsDir: '/none' });
    expect(result.sent).toBe(1);
    const sent = JSON.parse(JSON.stringify({ items: io.posts[0] })) as { items: SpendRow[] };
    expect(sent.items[0]?.requests.map((s) => s.requestId)).toEqual([A, B]);
    expect(Object.keys(sent.items[0]?.requests[0] ?? {})).toEqual(['requestId', 'firstAt', 'lastAt', 'turns', 'subagents', 'mainUsd', 'subUsd', 'packetUsd', 'modUsd', 'activeMs']);
  });
});
