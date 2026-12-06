import { describe, expect, it } from 'vitest';

import type { SpendRow } from '../hooks/lib/spend.ts';
import { freshSpendState, pushAnswer, refusedAsInvalid, syncSpend, type PostAnswer, type SpendEntry, type SpendIo } from '../hooks/lib/spendsync.ts';

const L = '/data/ledger';
const DAY = '2026-11-21';
const turn = JSON.stringify({ ts: `${DAY}T10:00:00.000Z`, kind: 'turn', scope: 'main', project: 'app' });

/** A ledger day with one file per session; `answer` decides each post from its sessions. */
function io(sessions: string[], answer: (names: string[]) => PostAnswer | Error): SpendIo & { posts: string[][] } {
  const posts: string[][] = [];
  return {
    posts,
    list: async (dir): Promise<SpendEntry[]> => {
      if (dir === L) return [{ name: DAY, kind: 'dir', size: 0, mtimeMs: 0 }];
      if (dir === `${L}/${DAY}`) return sessions.map((s, i) => ({ name: `${s}.jsonl`, kind: 'file', size: turn.length, mtimeMs: i + 1 }));
      throw new Error(`ENOENT ${dir}`);
    },
    read: async (_path, range) => turn.slice(range.offset, range.offset + range.length),
    post: async (rows: readonly SpendRow[]) => {
      const names = rows.map((r) => r.session);
      posts.push(names);
      const a = answer(names);
      if (a instanceof Error) throw a;
      return a;
    },
  };
}

const OPTS = { ledgerDir: L, projectsDir: '/none', batch: 2 };
/** Corpags' validation refusal (crates/core/src/error.rs), as the body of an HTTP 400. */
const BAD_REQUEST = '{"error":{"code":"bad_request","message":"items[3].requests[0].requestId: not a uuid"}}';

describe('spend sync: a batch the service refuses as invalid', () => {
  it("reads only Corpags' validation error as a refusal: HTTP 400 with error.code bad_request", () => {
    expect(refusedAsInvalid(400, BAD_REQUEST)).toBe('HTTP 400 bad_request: items[3].requests[0].requestId: not a uuid');
    expect(refusedAsInvalid(400, '{"error":{"code":"bad_request"}}')).toBe('HTTP 400 bad_request:');
    expect(refusedAsInvalid(422, BAD_REQUEST)).toBeUndefined();
    expect(refusedAsInvalid(500, BAD_REQUEST)).toBeUndefined();
    expect(refusedAsInvalid(400, '{"error":{"code":"unauthorized","message":"invalid token"}}')).toBeUndefined();
    expect(refusedAsInvalid(400, '{"error":"validation failed"}')).toBeUndefined();
    expect(refusedAsInvalid(400, 'invalid requestId')).toBeUndefined();
    expect(refusedAsInvalid(400, '')).toBeUndefined();
  });

  it('is sent again row by row: only the bad row is passed over, the cursor moves past all, the run goes on', async () => {
    const fake = io(['a', 'bad', 'c'], (names) => (names.includes('bad') ? { refused: refusedAsInvalid(400, BAD_REQUEST) ?? '' } : true));
    const state = freshSpendState();
    const result = await syncSpend(fake, state, OPTS);
    expect(fake.posts).toEqual([['a', 'bad'], ['a'], ['bad'], ['c']]);
    expect([result.sent, result.refused, result.refusals, result.error]).toEqual([2, 1, ['HTTP 400 bad_request: items[3].requests[0].requestId: not a uuid'], undefined]);
    expect(Object.keys(state.files).sort()).toEqual([`${DAY}/a`, `${DAY}/bad`, `${DAY}/c`]);
    // Nothing is sent again next time.
    const again = io(['a', 'bad', 'c'], () => true);
    expect((await syncSpend(again, state, OPTS)).sent).toBe(0);
    expect(again.posts).toEqual([]);
  });

  it('never moves the cursor on a network error, a 5xx or a refusal that is not a validation error', async () => {
    for (const answer of [new Error('fetch failed'), new Error('HTTP 503'), false] as const) {
      const fake = io(['a', 'b'], () => answer);
      const state = freshSpendState();
      const result = await syncSpend(fake, state, OPTS);
      expect([result.sent, result.refused, state.files]).toEqual([0, 0, {}]);
      expect(result.error).toBeDefined();
    }
    // The service goes away while the rows are sent one by one: those sent stay, the rest waits.
    let calls = 0;
    const fake = io(['a', 'bad', 'c'], (names) => (++calls === 1 ? { refused: refusedAsInvalid(400, BAD_REQUEST) ?? '' } : names[0] === 'a' ? true : new Error('fetch failed')));
    const state = freshSpendState();
    const result = await syncSpend(fake, state, OPTS);
    expect(Object.keys(state.files)).toEqual([`${DAY}/a`]);
    expect(result.error).toBe('fetch failed');
  });

  it("reads Corpags' droppedSlices from a stored batch's answer and sums them over the posts", async () => {
    // routes/spend.rs: `{ok, stored, droppedSlices, dropped}`.
    expect(pushAnswer('{"ok":true,"stored":2,"droppedSlices":0,"dropped":[]}')).toBe(true);
    expect(pushAnswer('{"ok":true,"stored":1}')).toBe(true);
    expect(pushAnswer('not json')).toBe(true);
    expect(pushAnswer('{"ok":true,"stored":2,"droppedSlices":4,"dropped":["items[0].requests[0]: a","items[1].requests[0]: b","x","y"]}')).toEqual({
      droppedSlices: 4,
      dropped: ['items[0].requests[0]: a', 'items[1].requests[0]: b', 'x'],
    });
    const fake = io(['a', 'b', 'c'], (names) =>
      names.includes('a') ? { droppedSlices: 2, dropped: ['items[0].requests[1]: repeated requestId', 'items[1].requests[0]: bad'] } : { droppedSlices: 1, dropped: ['items[0].requests[3]: past the cap'] },
    );
    const state = freshSpendState();
    const result = await syncSpend(fake, state, OPTS);
    expect([result.sent, result.droppedSlices, result.dropped, result.error]).toEqual([
      3,
      3,
      ['items[0].requests[1]: repeated requestId', 'items[1].requests[0]: bad', 'items[0].requests[3]: past the cap'],
      undefined,
    ]);
    expect(Object.keys(state.files).sort()).toEqual([`${DAY}/a`, `${DAY}/b`, `${DAY}/c`]);
  });

  it('reports a row passed over even when a later row of the same batch fails and stops the run', async () => {
    const fake = io(['bad', 'c', 'd'], (names) =>
      names.length > 1 || names[0] === 'bad' ? { refused: refusedAsInvalid(400, BAD_REQUEST) ?? '' } : new Error('fetch failed'),
    );
    const state = freshSpendState();
    const result = await syncSpend(fake, state, OPTS);
    expect(fake.posts).toEqual([['bad', 'c'], ['bad'], ['c']]);
    // `bad` left the cursor's queue for good, so it is said now, not lost with the early stop.
    expect(Object.keys(state.files)).toEqual([`${DAY}/bad`]);
    expect([result.refused, result.refusals, result.error]).toEqual([1, ['HTTP 400 bad_request: items[3].requests[0].requestId: not a uuid'], 'fetch failed']);
  });
});
