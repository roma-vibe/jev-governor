#!/usr/bin/env node
// Manual backfill of the spend rows to Corpags (docs/DATA.md, "Spend sync"): every ledger file
// from --from on (default: all), whatever the mod's own cursor (spend-sync.json) says, which it
// neither reads nor writes. The service upserts by (session, day), so sending again is harmless.
//
//   node scripts/spend-sync.ts [--url http://127.0.0.1:8784] [--from YYYY-MM-DD] [--dry] [--data DIR] [--projects DIR]
//
// --dry prints counts and totals and sends nothing. Node runs the TypeScript modules directly.

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isSpendDay, type SpendRow } from '../hooks/lib/spend.ts';
import { freshSpendState, pushAnswer, refusedAsInvalid, syncSpend, type SpendEntry, type SpendIo } from '../hooks/lib/spendsync.ts';

const USAGE = 'node scripts/spend-sync.ts [--url http://127.0.0.1:8784] [--from YYYY-MM-DD] [--dry] [--data DIR] [--projects DIR]';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  const value = i > 0 ? process.argv[i + 1] : undefined;
  return value && !value.startsWith('--') ? value : undefined;
}

async function entries(dir: string): Promise<SpendEntry[]> {
  const items = await fs.readdir(dir, { withFileTypes: true });
  return Promise.all(
    items.map(async (d): Promise<SpendEntry> => {
      if (!d.isFile()) return { name: d.name, kind: d.isDirectory() ? 'dir' : 'other', size: 0, mtimeMs: 0 };
      const st = await fs.stat(path.join(dir, d.name));
      return { name: d.name, kind: 'file', size: st.size, mtimeMs: st.mtimeMs };
    }),
  );
}

async function readRange(file: string, range: { offset: number; length: number }): Promise<string> {
  const fh = await fs.open(file, 'r');
  try {
    const size = (await fh.stat()).size;
    const length = Math.max(0, Math.min(range.length, size - range.offset));
    const buf = Buffer.alloc(length);
    const { bytesRead } = await fh.read(buf, 0, length, range.offset);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await fh.close();
  }
}

const sum = (rows: readonly SpendRow[], k: 'mainUsd' | 'subUsd' | 'modUsd' | 'packetUsd' | 'briefTaxUsd' | 'briefs'): number => rows.reduce((a, r) => a + r[k], 0);
const usd = (x: number): string => `$${x.toFixed(2)}`;

async function main(): Promise<number> {
  if (process.argv.includes('--help')) {
    console.log(USAGE);
    return 0;
  }
  const dry = process.argv.includes('--dry');
  const from = arg('from');
  if (from !== undefined && !isSpendDay(from)) {
    console.error(`--from takes a date YYYY-MM-DD\n${USAGE}`);
    return 2;
  }
  const base = (arg('url') ?? 'http://127.0.0.1:8784').replace(/\/+$/, '');
  const data = arg('data') ?? (process.env.JEV_GOVERNOR_HOME || path.join(os.homedir(), '.claude', 'jev-governor'));
  const projects = arg('projects') ?? path.join(os.homedir(), '.claude', 'projects');
  let batches = 0;
  const io: SpendIo = {
    list: entries,
    read: readRange,
    post: async (rows) => {
      if (dry) return true;
      batches++;
      const res = await fetch(`${base}/api/corp/spend`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ items: rows }),
        signal: AbortSignal.timeout(15_000),
      });
      const text = await res.text();
      if (res.ok) return pushAnswer(text);
      const refused = refusedAsInvalid(res.status, text);
      if (refused) return { refused };
      throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
    },
  };
  const result = await syncSpend(io, freshSpendState(), { ledgerDir: path.join(data, 'ledger'), projectsDir: projects, ...(from ? { from } : {}) });
  const rows = result.rows;
  const days = rows.map((r) => r.day).sort();
  const main = sum(rows, 'mainUsd');
  const sub = sum(rows, 'subUsd');
  const mod = sum(rows, 'modUsd');
  console.log(
    [
      `${dry ? 'dry run, nothing sent' : `sent to ${base}/api/corp/spend: ${result.sent} of ${rows.length} rows in ${batches} batch(es)`}`,
      `ledger files read: ${result.read}, days ${days[0] ?? '-'} … ${days[days.length - 1] ?? '-'}`,
      `rows: ${rows.length}, sessions: ${new Set(rows.map((r) => r.session)).size}${result.refused > 0 ? `, refused as invalid: ${result.refused} (${result.refusals[0] ?? ''})` : ''}${result.droppedSlices > 0 ? `, request slices dropped by Corpags: ${result.droppedSlices} (${result.dropped.join('; ')})` : ''}`,
      `mainUsd ${usd(main)}, subUsd ${usd(sub)} (packets ${usd(sum(rows, 'packetUsd'))}), modUsd ${usd(mod)}, total ${usd(main + sub + mod)}`,
      `briefs: ${sum(rows, 'briefs')} in ${rows.filter((r) => r.briefs > 0).length} rows, briefTaxUsd ${usd(sum(rows, 'briefTaxUsd'))} (estimate, upper bound)`,
      `requests: ${rows.reduce((n, r) => n + r.requests.length, 0)} slices in ${rows.filter((r) => r.requests.length > 0).length} rows, their spend ${usd(rows.reduce((n, r) => n + r.requests.reduce((m, q) => m + q.mainUsd + q.subUsd + q.modUsd, 0), 0))}`,
      `loop rows: ${rows.filter((r) => r.loop).length}, scheduled rows: ${rows.filter((r) => r.scheduled).length}, corp-off rows: ${rows.filter((r) => r.corpOff).length}, no project: ${rows.filter((r) => !r.project).length}`,
    ].join('\n'),
  );
  if (result.error) {
    console.error(`stopped: ${result.error}`);
    return 1;
  }
  return 0;
}

process.exitCode = await main();
