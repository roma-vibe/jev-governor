// Sends the spend rows (hooks/lib/spend.ts) to Corpags as an idempotent sync with a cursor: the
// ledger files' mtimes already sent. Only a file whose mtime moved is read; rows go in batches,
// and a file enters the cursor only once its batch got a 2xx (the first failed batch stops the
// run, the rest is retried next time). A batch the service refuses as invalid (HTTP 400,
// `error.code` "bad_request") is sent again row by row, and only the rows refused alone are passed over. The I/O is injected: the mod passes closures over `$`, the
// backfill script Node's fs and fetch. docs/DATA.md, "Spend sync".

import { cwdField, isSpendDay, projectOf, SESSION_RE, spendRow, type SpendRow } from './spend.ts';

/** `files`: `<day>/<session>` → the mtime sent; `cwds`: session → the transcript's first cwd ("" when none). */
export type SpendState = { v: 1; files: Record<string, number>; cwds: Record<string, string> };

export type SpendEntry = { name: string; kind: string; size: number; mtimeMs: number };

export type SpendIo = {
  /** A directory's entries (`kind` `file` | `dir` | other); a missing one may reject. */
  list(dir: string): Promise<readonly SpendEntry[]>;
  /** A byte range of a file as text. */
  read(path: string, range: { offset: number; length: number }): Promise<string>;
  /**
   * One batch to the service: true or `pushAnswer(body)` on a 2xx, `{ refused }` when the service
   * refused it as invalid (`refusedAsInvalid`); false or a rejection for anything else (retried next run).
   */
  post(rows: readonly SpendRow[]): Promise<PostAnswer>;
};

/** A stored batch whose request slices Corpags dropped (bad, repeated or past its cap), with the first reasons. */
export type Dropped = { droppedSlices: number; dropped: readonly string[] };

export type PostAnswer = boolean | { refused: string } | Dropped;

export type SpendOptions = {
  ledgerDir: string;
  /** Claude Code's transcripts (`~/.claude/projects`): `<dir>/<session>.jsonl`. */
  projectsDir: string;
  /** The session this process runs: its folder is known without a transcript. */
  current?: { session: string; cwd: string };
  /** First day to send (`YYYY-MM-DD`), all when absent. */
  from?: string;
  batch?: number;
};

export type SpendResult = {
  /** Ledger files read (their mtime had moved). */
  read: number;
  /** Rows built, sent or not. */
  rows: SpendRow[];
  sent: number;
  /** Rows the service refused as invalid on their own: passed over for good (the cursor moved). */
  refused: number;
  /** Why they were refused, one line each. */
  refusals: string[];
  /** Request slices Corpags dropped from rows it stored (its `droppedSlices`, summed over the posts). */
  droppedSlices: number;
  /** Its first reasons (`DROP_REASONS` at most). */
  dropped: string[];
  /** The state changed and should be written back. */
  changed: boolean;
  /** Why the run stopped early (a failed batch), absent when everything went. */
  error?: string;
};

export const SPEND_BATCH = 200;
/** Ledger files are read by ranges this size ($.fs.read rejects an answer over 4 MiB). */
const READ_CHUNK = 2 * 1024 * 1024;
/** Only the head of a transcript is read for its cwd. */
const TRANSCRIPT_HEAD = 64 * 1024;
const JSONL = '.jsonl';
/** Drop reasons kept from Corpags' answers. */
export const DROP_REASONS = 3;

/**
 * A refusal that will not change by sending the same rows again: Corpags' validation error, HTTP 400
 * with `{"error":{"code":"bad_request","message":…}}`. Its line for the ledger, or undefined
 * (network errors, 5xx, auth, any other body: retried).
 */
export function refusedAsInvalid(status: number, text: string): string | undefined {
  if (status !== 400) return undefined;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return undefined;
  }
  const error = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined;
  if (typeof error !== 'object' || error === null) return undefined;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (code !== 'bad_request') return undefined;
  return `HTTP 400 bad_request: ${typeof message === 'string' ? message.replace(/\s+/g, ' ').slice(0, 200) : ''}`.trimEnd();
}

export function freshSpendState(): SpendState {
  return { v: 1, files: {}, cwds: {} };
}

/** The state file as read, or a fresh state when it is missing or not this shape. */
export function spendState(raw: unknown): SpendState {
  if (typeof raw !== 'object' || raw === null) return freshSpendState();
  const r = raw as { v?: unknown; files?: unknown; cwds?: unknown };
  if (r.v !== 1) return freshSpendState();
  const state = freshSpendState();
  if (typeof r.files === 'object' && r.files !== null) {
    for (const [k, v] of Object.entries(r.files)) if (typeof v === 'number' && Number.isFinite(v)) state.files[k] = v;
  }
  if (typeof r.cwds === 'object' && r.cwds !== null) {
    for (const [k, v] of Object.entries(r.cwds)) if (typeof v === 'string') state.cwds[k] = v;
  }
  return state;
}

/** The first `"cwd":"…"` of a transcript's text, JSON-unescaped. */
export function firstCwd(text: string): string | undefined {
  const m = /"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text);
  if (!m) return undefined;
  try {
    const cwd: unknown = JSON.parse(`"${m[1] ?? ''}"`);
    return typeof cwd === 'string' ? cwd : undefined;
  } catch {
    return undefined;
  }
}

async function list(io: SpendIo, dir: string): Promise<readonly SpendEntry[]> {
  try {
    return await io.list(dir);
  } catch {
    return [];
  }
}

const byName = (a: SpendEntry, b: SpendEntry): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

async function readAll(io: SpendIo, path: string, size: number): Promise<string> {
  let text = '';
  for (let offset = 0; ; offset += READ_CHUNK) {
    const part = await io.read(path, { offset, length: READ_CHUNK });
    text += part;
    if (part === '' || offset + READ_CHUNK >= size) return text;
  }
}

/**
 * The first cwd of each session's transcript, found under `projectsDir/<dir>/<session>.jsonl`:
 * the folders are listed once, and each until every session is found. A session not found is absent.
 */
export async function transcriptCwds(io: SpendIo, projectsDir: string, sessions: ReadonlySet<string>): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const left = new Set(sessions);
  const dirs = (await list(io, projectsDir)).filter((e) => e.kind === 'dir');
  for (const dir of dirs) {
    if (left.size === 0) break;
    for (const f of await list(io, `${projectsDir}/${dir.name}`)) {
      const session = f.name.endsWith(JSONL) ? f.name.slice(0, -JSONL.length) : '';
      if (f.kind !== 'file' || !left.has(session)) continue;
      left.delete(session);
      try {
        const cwd = firstCwd(await io.read(`${projectsDir}/${dir.name}/${f.name}`, { offset: 0, length: TRANSCRIPT_HEAD }));
        if (cwd !== undefined) found.set(session, cwd);
      } catch {
        // unreadable: a miss
      }
    }
  }
  return found;
}

/**
 * Folders of the rows: the current session's is known; a row whose ledger named no project gets its
 * transcript's first cwd (cached in the state, a miss as ""), and then its project from that folder.
 */
async function fillCwds(io: SpendIo, state: SpendState, rows: readonly SpendRow[], opts: SpendOptions): Promise<boolean> {
  let changed = false;
  const need: SpendRow[] = [];
  for (const row of rows) {
    const cached = state.cwds[row.session];
    if (opts.current && opts.current.cwd && row.session === opts.current.session) row.cwd = cwdField(opts.current.cwd);
    else if (cached !== undefined) row.cwd = cwdField(cached);
    else if (!row.project) need.push(row);
  }
  if (need.length > 0) {
    const found = await transcriptCwds(io, opts.projectsDir, new Set(need.map((r) => r.session)));
    for (const row of need) {
      const cwd = found.get(row.session) ?? '';
      state.cwds[row.session] = cwd;
      row.cwd = cwdField(cwd);
      changed = true;
    }
  }
  for (const row of rows) if (!row.project && row.cwd) row.project = projectOf(row.cwd);
  return changed;
}

/**
 * The answer to a stored batch, `{ok, stored, droppedSlices, dropped}`: the slices Corpags dropped
 * when there are any, else true (also for a body that is not that JSON: the rows were stored).
 */
export function pushAnswer(text: string): true | Dropped {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return true;
  }
  if (typeof body !== 'object' || body === null) return true;
  const { droppedSlices, dropped } = body as { droppedSlices?: unknown; dropped?: unknown };
  if (typeof droppedSlices !== 'number' || !Number.isInteger(droppedSlices) || droppedSlices <= 0) return true;
  const reasons = Array.isArray(dropped) ? dropped.filter((d): d is string => typeof d === 'string') : [];
  return { droppedSlices, dropped: reasons.slice(0, DROP_REASONS).map((d) => d.replace(/\s+/g, ' ').slice(0, 200)) };
}

/** One sync run: reads what changed, sends it in batches, moves the cursor in `state` (mutated). */
export async function syncSpend(io: SpendIo, state: SpendState, opts: SpendOptions): Promise<SpendResult> {
  const batch = Math.max(1, opts.batch ?? SPEND_BATCH);
  const result: SpendResult = { read: 0, rows: [], sent: 0, refused: 0, refusals: [], droppedSlices: 0, dropped: [], changed: false };
  const pending: Pending[] = [];
  const days = (await list(io, opts.ledgerDir)).filter((e) => e.kind === 'dir' && isSpendDay(e.name) && (!opts.from || e.name >= opts.from));
  for (const day of [...days].sort(byName)) {
    const files = (await list(io, `${opts.ledgerDir}/${day.name}`)).filter((e) => e.kind === 'file' && e.name.endsWith(JSONL));
    for (const f of [...files].sort(byName)) {
      const session = f.name.slice(0, -JSONL.length);
      const key = `${day.name}/${session}`;
      if (!SESSION_RE.test(session) || state.files[key] === f.mtimeMs) continue;
      let text: string;
      try {
        text = await readAll(io, `${opts.ledgerDir}/${day.name}/${f.name}`, f.size);
      } catch {
        continue; // retried next time
      }
      result.read++;
      const row = spendRow(text, day.name, session);
      if (row) {
        pending.push({ key, mtimeMs: f.mtimeMs, row });
      } else {
        state.files[key] = f.mtimeMs;
        result.changed = true;
      }
    }
  }
  result.rows = pending.map((p) => p.row);
  if (await fillCwds(io, state, result.rows, opts)) result.changed = true;
  for (let i = 0; i < pending.length; i += batch) {
    const part = pending.slice(i, i + batch);
    const answer = await post(io, part, result);
    if (stored(answer, result)) {
      done(state, part, result);
      result.sent += part.length;
      continue;
    }
    if (answer === false) break;
    // Refused as invalid: row by row, so only the bad rows are passed over. Each one is counted as it
    // leaves the queue, so a later failure that stops the run cannot hide it.
    if (part.length === 1) {
      passOver(state, part, answer.refused, result);
      continue;
    }
    for (const p of part) {
      const one = await post(io, [p], result);
      if (one === false) return result;
      if (stored(one, result)) {
        done(state, [p], result);
        result.sent++;
      } else passOver(state, [p], one.refused, result);
    }
  }
  return result;
}

/** A row refused alone: its file enters the cursor for good and the refusal goes into the result. */
function passOver(state: SpendState, part: readonly Pending[], why: string, result: SpendResult): void {
  done(state, part, result);
  result.refused += part.length;
  result.refusals.push(why);
}

type Pending = { key: string; mtimeMs: number; row: SpendRow };

/** One post; false (with `result.error` set) when the run should stop and retry next time. */
async function post(io: SpendIo, part: readonly Pending[], result: SpendResult): Promise<true | false | { refused: string } | Dropped> {
  try {
    const answer = await io.post(part.map((p) => p.row));
    if (answer === true || (typeof answer === 'object' && ('refused' in answer || 'droppedSlices' in answer))) return answer;
    result.error = 'the service refused the batch';
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  }
  return false;
}

/** The batch was stored (2xx); the slices Corpags dropped from it go into the result. */
function stored(answer: true | false | { refused: string } | Dropped, result: SpendResult): answer is true | Dropped {
  if (answer === true) return true;
  if (answer === false || !('droppedSlices' in answer)) return false;
  result.droppedSlices += answer.droppedSlices;
  result.dropped.push(...answer.dropped.slice(0, DROP_REASONS - result.dropped.length));
  return true;
}

/** The files of these rows enter the cursor. */
function done(state: SpendState, part: readonly Pending[], result: SpendResult): void {
  for (const p of part) state.files[p.key] = p.mtimeMs;
  result.changed = true;
}
