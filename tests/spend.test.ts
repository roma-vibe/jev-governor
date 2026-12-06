import { describe, expect, it } from 'vitest';

import { usageCost } from '../hooks/lib/savings.ts';
import { isSpendDay, projectOf, spendRow, type SpendRow } from '../hooks/lib/spend.ts';
import { firstCwd, freshSpendState, spendState, syncSpend, type SpendEntry, type SpendIo } from '../hooks/lib/spendsync.ts';

const DAY = '2026-11-21';
const T0 = Date.parse(`${DAY}T10:00:00.000Z`);
const ts = (min: number): string => new Date(T0 + min * 60_000).toISOString();
const line = (min: number, entry: Record<string, unknown>): string => JSON.stringify({ ts: ts(min), session: 's1', project: 'app', v: '0.3.30', ...entry });
const tok = (model: string, input = 100, output = 2_000, cacheRead = 300_000, cacheWrite = 10_000) => ({ model, input, output, cacheRead, cacheWrite });
const row = (lines: string[]): SpendRow => {
  const r = spendRow(lines.join('\n'), DAY, 's1');
  if (!r) throw new Error('no row');
  return r;
};

describe('spendRow', () => {
  it('prices main and subagent usage per family, packets apart, sums the tokens', () => {
    const opus = tok('claude-opus-5-5');
    const fable = tok('claude-fable-5-2', 10, 500, 50_000, 1_000);
    const haiku = tok('claude-haiku-5-5', 50, 800, 90_000, 4_000);
    const packet = tok('claude-sonnet-5-5', 5, 300, 20_000, 2_000);
    const r = row([
      line(0, { kind: 'usage', scope: 'main', usage: opus, steps: 3 }),
      line(1, { kind: 'usage', scope: 'main', usage: fable }),
      line(2, { kind: 'usage', scope: 'subagent', agent: 'explorer', usage: haiku }),
      line(3, { kind: 'usage', scope: 'subagent', agent: 'packet-brief-submitter', usage: packet }),
    ]);
    expect(r.mainUsd).toBeCloseTo(usageCost(opus, 'opus', true) + usageCost(fable, 'fable', true), 10);
    expect(r.subUsd).toBeCloseTo(usageCost(haiku, 'haiku', false) + usageCost(packet, 'sonnet', false), 10);
    expect(r.packetUsd).toBeCloseTo(usageCost(packet, 'sonnet', false), 10);
    expect(r.subUsd).toBeLessThan(usageCost(haiku, 'haiku', true) + usageCost(packet, 'sonnet', true));
    expect([r.tokensIn, r.tokensOut, r.cacheRead, r.cacheWrite]).toEqual([165, 3_600, 460_000, 17_000]);
    expect([r.mainUsd > 0, r.modUsd, r.briefs, r.briefTaxUsd, r.turns]).toEqual([true, 0, 0, 0, 0]);
  });

  it("prices the mod's own calls: a handoff on the 1-hour write, the rest on the 5-minute one", () => {
    const call = { model: 'claude-sonnet-5-5', input: 1_000, output: 500, cacheRead: 100_000, cacheWrite: 20_000 };
    const r = row([line(0, { kind: 'mod-call', call: { purpose: 'handoff', ...call } }), line(1, { kind: 'mod-call', call: { purpose: 'autosave', ...call } })]);
    expect(r.modUsd).toBeCloseTo(usageCost(call, 'sonnet', true) + usageCost(call, 'sonnet', false), 10);
    expect([r.mainUsd, r.subUsd, r.tokensIn]).toEqual([0, 0, 0]);
  });

  it('counts briefs and estimates their tax: one write each, a re-read per later main step', () => {
    const r = row([
      line(0, { kind: 'usage', scope: 'main', usage: tok('claude-opus-5-5'), steps: 2 }),
      line(1, { kind: 'memory', memory: { action: 'corp', ok: true, chars: 3_500 } }),
      line(2, { kind: 'memory', memory: { action: 'corp', ok: false, chars: 9_000 } }),
      line(3, { kind: 'memory', memory: { action: 'recall', ok: true, chars: 9_000 } }),
      line(4, { kind: 'usage', scope: 'main', usage: tok('claude-opus-5-5'), steps: 4 }),
      line(5, { kind: 'usage', scope: 'subagent', usage: tok('claude-sonnet-5-5'), steps: 10 }),
      line(6, { kind: 'usage', scope: 'main', usage: tok('claude-sonnet-5-5') }),
      line(7, { kind: 'memory', memory: { action: 'corp', ok: true, chars: 7_000 } }),
    ]);
    expect([r.briefs, r.briefChars]).toEqual([2, 10_500]);
    // 1000 brief tokens: written once on opus, read 4 steps on opus, 1 step on sonnet; the last
    // brief (2000 tokens) has no main request after it: written once on the chat's model (sonnet).
    const expected = (1_000 * 8 + 1_000 * 4 * 0.2 + 1_000 * 1 * 0.1 + 2_000 * 4) / 1e6;
    expect(r.briefTaxUsd).toBeCloseTo(expected, 12);
  });

  it('flags scheduled turns, the corpags loop and a chat with Corpags off; counts main turns and subagents', () => {
    const loop = '<scheduled-task name="corpags-loop" file="/x/SKILL.md"> This is an automated run';
    const plain = row([line(0, { kind: 'turn', scope: 'main', origin: 'composer', text: 'fix it' })]);
    expect([plain.turns, plain.scheduled, plain.loop, plain.corpOff]).toEqual([1, false, false, false]);
    const other = row([line(0, { kind: 'turn', scope: 'main', origin: 'scheduled-trigger', text: '<scheduled-task name="daily-report">' })]);
    expect([other.scheduled, other.loop]).toEqual([true, false]);
    const r = row([
      line(0, { kind: 'turn', scope: 'main', origin: 'scheduled-trigger', text: loop }),
      line(1, { kind: 'turn', scope: 'subagent', text: 'not a main turn' }),
      line(2, { kind: 'subagent', scope: 'subagent', text: 'a task' }),
      line(3, { kind: 'subagent', scope: 'subagent', text: 'another' }),
      line(4, { kind: 'chat', text: '/jevg corp off', reasons: ['corpags off'] }),
    ]);
    expect([r.turns, r.subagents, r.scheduled, r.loop, r.corpOff]).toEqual([1, 2, true, true, true]);
    // A loop text that was not a scheduled turn is not the loop.
    expect(row([line(0, { kind: 'turn', scope: 'main', origin: 'composer', text: loop })]).loop).toBe(false);
    expect(row([line(0, { kind: 'turn', scope: 'main' }), line(1, { kind: 'chat', reasons: ['corpags on'] })]).corpOff).toBe(false);
  });

  it('labels the project with the last non-spare name, else ""', () => {
    expect(row([line(0, { kind: 'turn', scope: 'main', project: 'spare-abc' }), line(1, { kind: 'turn', scope: 'main', project: 'shop' }), line(2, { kind: 'turn', scope: 'main', project: 'spare-x' })]).project).toBe('shop');
    expect(row([line(0, { kind: 'turn', scope: 'main', project: 'spare-abc' })]).project).toBe('');
    expect(projectOf('/Users/r/Documents/shop/')).toBe('shop');
    expect(projectOf('/Users/r/.claude/spares/spare-1BNAdW')).toBe('');
  });

  it('skips bad lines, needs a usage, turn or mod-call, takes times and the version from the entries', () => {
    const text = ['{not json', '', line(5, { kind: 'turn', scope: 'main', v: '0.3.29' }), '[1,2]', '{"kind":', line(1, { kind: 'hint', v: '0.3.30' }), line(9, { kind: 'error', v: '0.3.30' })].join('\n');
    const r = spendRow(text, DAY, 's1');
    expect(r).toMatchObject({ session: 's1', day: DAY, firstAt: T0 + 60_000, lastAt: T0 + 9 * 60_000, modVersion: '0.3.30', turns: 1, cwd: '' });
    expect(spendRow([line(0, { kind: 'hint' }), line(1, { kind: 'subagent' }), 'garbage'].join('\n'), DAY, 's1')).toBeUndefined();
    expect(spendRow('', DAY, 's1')).toBeUndefined();
    expect([isSpendDay('2026-11-21'), isSpendDay('2026-02-30'), isSpendDay('RESET')]).toEqual([true, false, false]);
  });
});

// ------------------------------------------------------------ the driver --

type FakeFile = { text: string; mtimeMs: number; size?: number };

function fakeIo(files: Map<string, FakeFile>, answer: (rows: readonly SpendRow[], call: number) => boolean | Error = () => true) {
  const posts: SpendRow[][] = [];
  const reads: string[] = [];
  const lists: string[] = [];
  const io: SpendIo = {
    list: async (dir) => {
      lists.push(dir);
      const out = new Map<string, SpendEntry>();
      for (const [p, f] of files) {
        if (!p.startsWith(`${dir}/`)) continue;
        const [name = '', ...rest] = p.slice(dir.length + 1).split('/');
        out.set(name, rest.length > 0 ? { name, kind: 'dir', size: 0, mtimeMs: 0 } : { name, kind: 'file', size: f.size ?? f.text.length, mtimeMs: f.mtimeMs });
      }
      if (out.size === 0) throw new Error(`ENOENT ${dir}`);
      return [...out.values()];
    },
    read: async (p, range) => {
      reads.push(`${p}@${range.offset}`);
      const f = files.get(p);
      if (!f) throw new Error(`ENOENT ${p}`);
      // A big file (`size`) answers a blank line for each later range.
      return range.offset === 0 ? f.text : range.offset < (f.size ?? 0) ? '\n' : '';
    },
    post: async (rows) => {
      posts.push([...rows]);
      const a = answer(rows, posts.length);
      if (a instanceof Error) throw a;
      return a;
    },
  };
  return { io, posts, reads, lists };
}

const L = '/d/ledger';
const P = '/h/.claude/projects';
const turn = (project = 'app'): string => line(0, { kind: 'turn', scope: 'main', project });
const opts = { ledgerDir: L, projectsDir: P };

describe('syncSpend', () => {
  it('moves the cursor only after a 2xx, skips unchanged files, marks files with nothing to send', async () => {
    const files = new Map<string, FakeFile>([
      [`${L}/2026-11-20/a.jsonl`, { text: turn(), mtimeMs: 10 }],
      [`${L}/2026-11-21/b.jsonl`, { text: turn(), mtimeMs: 20 }],
      [`${L}/2026-11-21/quiet.jsonl`, { text: line(0, { kind: 'hint' }), mtimeMs: 30 }],
      [`${L}/2026-11-21/bad name.jsonl`, { text: turn(), mtimeMs: 40 }],
      [`${L}/2026-11-21/notes.txt`, { text: turn(), mtimeMs: 40 }],
      [`${L}/RESET`, { text: '2026-11-01', mtimeMs: 1 }],
      [`${L}/not-a-day/c.jsonl`, { text: turn(), mtimeMs: 1 }],
    ]);
    let up = false;
    const fake = fakeIo(files, () => up);
    const state = freshSpendState();
    const down = await syncSpend(fake.io, state, opts);
    expect(down).toMatchObject({ read: 3, sent: 0, changed: true });
    expect(down.error).toBeTruthy();
    expect(down.rows.map((r) => `${r.day}/${r.session}`)).toEqual(['2026-11-20/a', '2026-11-21/b']);
    expect(state.files).toEqual({ '2026-11-21/quiet': 30 });

    up = true;
    fake.reads.length = 0;
    const ok = await syncSpend(fake.io, state, opts);
    expect(ok).toMatchObject({ read: 2, sent: 2, changed: true });
    expect(ok.error).toBeUndefined();
    expect(state.files).toEqual({ '2026-11-20/a': 10, '2026-11-21/b': 20, '2026-11-21/quiet': 30 });

    fake.reads.length = 0;
    const again = await syncSpend(fake.io, state, opts);
    expect(again).toMatchObject({ read: 0, sent: 0, changed: false, rows: [] });
    expect(fake.reads).toEqual([]);

    // A file written since is read and sent again (the service upserts it).
    files.set(`${L}/2026-11-21/b.jsonl`, { text: `${turn()}\n${turn()}`, mtimeMs: 21 });
    const moved = await syncSpend(fake.io, state, opts);
    expect(moved.rows.map((r) => [r.session, r.turns])).toEqual([['b', 2]]);
    expect(state.files['2026-11-21/b']).toBe(21);
  });

  it('sends batches of 200 and stops at the first failed one; a thrown error is a failure too', async () => {
    const files = new Map<string, FakeFile>();
    for (let i = 0; i < 450; i++) files.set(`${L}/2026-11-21/s${String(i).padStart(3, '0')}.jsonl`, { text: turn(), mtimeMs: i + 1 });
    const fake = fakeIo(files, (_rows, call) => (call === 2 ? new Error('fetch failed') : true));
    const state = freshSpendState();
    const result = await syncSpend(fake.io, state, opts);
    expect(fake.posts.map((p) => p.length)).toEqual([200, 200]);
    expect(result).toMatchObject({ sent: 200, error: 'fetch failed' });
    expect(Object.keys(state.files)).toHaveLength(200);
    expect(state.files['2026-11-21/s199']).toBe(200);
    expect(state.files['2026-11-21/s200']).toBeUndefined();

    const next = await syncSpend(fake.io, state, opts);
    expect(fake.posts.slice(2).map((p) => p.length)).toEqual([200, 50]);
    expect(next.sent).toBe(250);
    expect(Object.keys(state.files)).toHaveLength(450);
  });

  it('reads a ledger file by ranges and only the days from `from` on', async () => {
    const files = new Map<string, FakeFile>([
      [`${L}/2026-11-19/old.jsonl`, { text: turn(), mtimeMs: 1 }],
      [`${L}/2026-11-21/big.jsonl`, { text: turn(), mtimeMs: 1, size: 5 * 1024 * 1024 }],
    ]);
    const fake = fakeIo(files);
    const result = await syncSpend(fake.io, freshSpendState(), { ...opts, from: '2026-11-20' });
    expect(result.rows.map((r) => r.session)).toEqual(['big']);
    expect(fake.reads).toEqual([`${L}/2026-11-21/big.jsonl@0`, `${L}/2026-11-21/big.jsonl@2097152`, `${L}/2026-11-21/big.jsonl@4194304`]);
  });

  it("fills folders: the current session's, a transcript's first cwd for a row without a project (cached, a miss as \"\")", async () => {
    const files = new Map<string, FakeFile>([
      [`${L}/2026-11-21/cur.jsonl`, { text: turn('spare-q1'), mtimeMs: 1 }],
      [`${L}/2026-11-21/named.jsonl`, { text: turn('shop'), mtimeMs: 1 }],
      [`${L}/2026-11-21/spare.jsonl`, { text: turn('spare-a'), mtimeMs: 1 }],
      [`${L}/2026-11-21/sparecwd.jsonl`, { text: turn('spare-b'), mtimeMs: 1 }],
      [`${L}/2026-11-21/gone.jsonl`, { text: turn('spare-c'), mtimeMs: 1 }],
      [`${P}/-a/other.jsonl`, { text: '{"cwd":"/elsewhere"}', mtimeMs: 1 }],
      [`${P}/-Users-r-Documents-my-app/spare.jsonl`, { text: '{"type":"user","cwd":"/Users/r/Documents/my \\"app\\""}\n{"cwd":"/later"}', mtimeMs: 1 }],
      [`${P}/-spares/sparecwd.jsonl`, { text: '{"cwd":"/Users/r/.claude/spares/spare-b"}', mtimeMs: 1 }],
    ]);
    const fake = fakeIo(files);
    const state = freshSpendState();
    const current = { session: 'cur', cwd: '/Users/r/Documents/work' };
    const result = await syncSpend(fake.io, state, { ...opts, current });
    const by = Object.fromEntries(result.rows.map((r) => [r.session, [r.project, r.cwd]]));
    expect(by).toEqual({
      cur: ['work', '/Users/r/Documents/work'],
      named: ['shop', ''],
      spare: ['my "app"', '/Users/r/Documents/my "app"'],
      sparecwd: ['', '/Users/r/.claude/spares/spare-b'],
      gone: ['', ''],
    });
    expect(state.cwds).toEqual({ spare: '/Users/r/Documents/my "app"', sparecwd: '/Users/r/.claude/spares/spare-b', gone: '' });
    expect(fake.reads.filter((r) => r.startsWith(P))).toHaveLength(2);

    // Next time the cache answers: the transcripts are not looked for again.
    for (const k of [...files.keys()]) if (k.startsWith(L)) files.set(k, { ...(files.get(k) ?? { text: '' }), mtimeMs: 2 });
    fake.lists.length = 0;
    fake.reads.length = 0;
    const again = await syncSpend(fake.io, state, { ...opts, current });
    expect(again.rows).toHaveLength(5);
    expect(again.rows.find((r) => r.session === 'spare')).toMatchObject({ project: 'my "app"', cwd: '/Users/r/Documents/my "app"' });
    expect(fake.lists.some((d) => d.startsWith(P))).toBe(false);
    expect(fake.reads.some((r) => r.startsWith(P))).toBe(false);
  });

  it('lists no transcripts when every row has a project', async () => {
    const fake = fakeIo(new Map([[`${L}/2026-11-21/a.jsonl`, { text: turn('shop'), mtimeMs: 1 }]]));
    await syncSpend(fake.io, freshSpendState(), opts);
    expect(fake.lists).toEqual([L, `${L}/2026-11-21`]);
  });

  it('reads its state file defensively and a cwd JSON-unescaped', () => {
    expect(spendState(undefined)).toEqual(freshSpendState());
    expect(spendState({ v: 2, files: { a: 1 } })).toEqual(freshSpendState());
    expect(spendState({ v: 1, files: { 'd/a': 5, 'd/b': 'x' }, cwds: { a: '/x', b: 3 } })).toEqual({ v: 1, files: { 'd/a': 5 }, cwds: { a: '/x' } });
    expect(firstCwd('{"x":1,"cwd": "C:\\\\work\\\\app","y":"z"}')).toBe('C:\\work\\app');
    expect(firstCwd('{"x":1}')).toBeUndefined();
  });
});
