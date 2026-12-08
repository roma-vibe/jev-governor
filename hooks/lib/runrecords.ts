// My Simple Shell run records out of a tool result: `start_run` and `get_run` answer `{ "logs": [...],
// "run": { "id", "state", "command", ... } }`, `list_runs` an array of runs, the mcp-recipes
// `my-simple-shell/run` and `/wait` recipes one flat `{ "id", "state", ... }`. A result the mod's own trim
// cut mid-JSON still yields its first id and state. Pure: no engine, no I/O.

export type RunRecord = { id?: number; state: string; command?: string; label?: string; path?: string; port?: unknown };

/** What a parsed result is: `list` when it showed every run it knows (an array), else one run. */
export type ParsedRuns = { records: RunRecord[]; list: boolean };

const MAX_TEXT = 200_000;

/** States of a run that has not ended. */
const LIVE = new Set(['running', 'starting', 'queued', 'pending']);

/** Whether a run state means the run is still going. */
export function isLive(state: string): boolean {
  return LIVE.has(state.toLowerCase());
}

function asRecord(value: unknown): RunRecord | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const v = value as Record<string, unknown>;
  const inner = typeof v.run === 'object' && v.run !== null ? (v.run as Record<string, unknown>) : v;
  if (typeof inner.state !== 'string') return undefined;
  const id = typeof inner.id === 'number' ? inner.id : typeof inner.id === 'string' && /^\d+$/.test(inner.id) ? Number(inner.id) : undefined;
  if (id === undefined && typeof inner.command !== 'string') return undefined;
  return {
    state: inner.state,
    ...(id !== undefined ? { id } : {}),
    ...(typeof inner.command === 'string' ? { command: inner.command } : {}),
    ...(typeof inner.label === 'string' ? { label: inner.label } : {}),
    ...(typeof inner.path === 'string' ? { path: inner.path } : {}),
    ...(inner.port !== undefined && inner.port !== null ? { port: inner.port } : {}),
  };
}

function fromJson(text: string): ParsedRuns | undefined {
  const start = text.search(/[[{]/);
  if (start < 0) return undefined;
  const end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
  if (end <= start) return undefined;
  try {
    const value: unknown = JSON.parse(text.slice(start, end + 1));
    if (Array.isArray(value)) return { records: value.map(asRecord).filter((r): r is RunRecord => r !== undefined), list: true };
    const one = asRecord(value);
    return { records: one ? [one] : [], list: false };
  } catch {
    return undefined;
  }
}

/** The runs a My Simple Shell result describes: none when it is not a run record. */
export function parseRuns(result: unknown): ParsedRuns {
  const text = typeof result === 'string' ? (result.length > MAX_TEXT ? result.slice(0, MAX_TEXT) : result) : '';
  const parsed = fromJson(text);
  if (parsed) return parsed;
  const state = /"state"\s*:\s*"([^"]+)"/.exec(text)?.[1];
  const id = /"id"\s*:\s*(\d+)/.exec(text)?.[1];
  if (state === undefined || id === undefined) return { records: [], list: false };
  return { records: [{ state, id: Number(id) }], list: false };
}
