// What the context that hooks (the mod's and others') add to a Claude Code session costs.
// Pure: reads transcript lines (one JSON event per line), finds the insertions, counts the
// steps after each, prices them. `scripts/inject-report.ts` does the file walking and printing.
//
// Where an insertion shows in a transcript:
//   - `attachment` / `hook_additional_context`: a string per hook output (memory, corporation
//     brief, `jev-governor:` lines, `<parallel-note>`, other hooks' lines), named by `hookName`;
//   - `attachment` / `instructions` (CLAUDE.md files) and `mcp_instructions_delta` (server texts);
//   - the end of a user message or tool result: `<scope-note>` / `<cache-note>` appended to a
//     subagent's prompt, `<memory …>` and `<corporation …>` blocks. Only a block that closes the
//     text and opens at a line start counts: a note that is merely mentioned does not.
//
// Cost model: an inserted token is written to the cache once (by the step that first carries it)
// and read by every later step of the session, until a compaction drops it.

import { familyOf, PRICES, type Family } from './savings.ts';
import { redact } from './redact.ts';

/** Characters per token, as in savings.ts. */
export const CHARS_PER_TOKEN = 3.5;
/** Longest head printed for an insertion. */
export const HEAD_CHARS = 80;
/** Characters redacted before the head is cut, so a key that crosses the cut is still caught. */
const HEAD_WINDOW = 400;
/** How many of the longest insertions the report lists. */
export const TOP_COUNT = 10;

export type Step = {
  id: string;
  ts: string;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  /** Cache write at the 1-hour price, when the transcript splits it. */
  write1h?: number;
  output: number;
  model?: string;
};

export type Insertion = {
  kind: string;
  chars: number;
  /** First 80 characters on one line, secrets masked. */
  head: string;
  ts: string;
  /** Steps seen before it. */
  stepIndex: number;
  /** Steps from it to the next compaction (or the end), the one that first carries it included. */
  laterSteps: number;
};

export type Parsed = {
  steps: Step[];
  insertions: Insertion[];
  /** Human prompts (distinct prompt ids of the main transcript). */
  prompts: number;
  cwd?: string;
  /** The model most steps ran on. */
  model?: string;
};

export type ParseOptions = {
  /** A subagent transcript: its events are all sidechain events. */
  subagent: boolean;
  /** Skip events before this time (ms since epoch). */
  sinceMs?: number;
};

// ------------------------------------------------------------------ helpers --

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The head printed for an insertion: secrets masked first, then one line, then cut. */
function headOf(text: string): string {
  const masked = redact(text.slice(0, HEAD_WINDOW)).text;
  return masked.replace(/\s+/g, ' ').replace(/\|/g, '/').trim().slice(0, HEAD_CHARS);
}

/** Kind of a hook's output string. */
export function classifyHookText(text: string, hookName: string | undefined): string {
  const t = text.trimStart();
  if (/^<memory[\s>]/.test(t)) return 'memory';
  if (/^<corporation[\s>]/.test(t)) return 'corporation';
  const note = /^<([a-z]+)-note>/.exec(t);
  if (note?.[1]) return `note:${note[1]}`;
  if (t.startsWith('jev-governor:')) return 'jev-line';
  return `hook:${hookName ?? 'unknown'}`;
}

const BLOCK_TAGS = /^(memory|corporation|[a-z]+-note)$/;

/**
 * Blocks that close a text: `<tag …>…</tag>` for memory, corporation and `*-note`, opening at a
 * line start, found from the end (last first; several in a row all count). `start` is where the
 * block opens in `text`, `chars` its length.
 */
export function trailingBlocks(text: string): { kind: string; start: number; chars: number }[] {
  const out: { kind: string; start: number; chars: number }[] = [];
  let end = text.trimEnd().length;
  for (;;) {
    const close = /<\/([a-z]+(?:-note)?)>$/.exec(text.slice(0, end));
    const tag = close?.[1];
    if (!close || !tag || !BLOCK_TAGS.test(tag)) break;
    const open = new RegExp(`<${tag}(?:\\s[^>]*)?>`, 'g');
    let start = -1;
    const before = text.slice(0, close.index);
    for (let m = open.exec(before); m; m = open.exec(before)) {
      if (m.index === 0 || before[m.index - 1] === '\n') start = m.index;
    }
    if (start < 0) break;
    out.push({ kind: tag === 'memory' || tag === 'corporation' ? tag : `note:${tag.slice(0, -5)}`, start, chars: end - start });
    end = text.slice(0, start).trimEnd().length;
  }
  return out;
}

// ------------------------------------------------------------------- parser --

/** One transcript, fed a line at a time (files can be hundreds of MB). `finish` returns the result. */
export function createParser(opts: ParseOptions): { push: (line: string) => void; finish: () => Parsed } {
  const steps = new Map<string, Step>();
  const insertions: (Insertion & { epoch: number })[] = [];
  /** Step counts at each compaction boundary. */
  const boundaries: number[] = [];
  const seenUuids = new Set<string>();
  const seenPrompts = new Set<string>();
  const promptTexts = new Set<string>();
  const models = new Map<string, number>();
  let cwd: string | undefined;

  const add = (kind: string, text: string, ts: string, head?: string): void => {
    if (text.length === 0) return;
    insertions.push({ kind, chars: text.length, head: headOf(head ?? text), ts, stepIndex: steps.size, laterSteps: 0, epoch: boundaries.length });
  };

  function userBlocks(e: Rec, ts: string): void {
    const content = isRec(e.message) ? e.message.content : undefined;
    const promptId = str(e.promptId) ?? '';
    const scan = (text: string, dedupe: boolean): void => {
      const blocks = trailingBlocks(text);
      if (blocks.length === 0) return;
      if (dedupe) {
        const key = `${promptId}|${text}`;
        if (promptTexts.has(key)) return;
        promptTexts.add(key);
      }
      for (const b of blocks.reverse()) add(b.kind, text.slice(b.start, b.start + b.chars), ts);
    };
    if (typeof content === 'string') {
      scan(content, promptId !== '');
      return;
    }
    if (!Array.isArray(content)) return;
    for (const b of content) {
      if (!isRec(b)) continue;
      if (b.type === 'text' && typeof b.text === 'string') scan(b.text, promptId !== '');
      else if (b.type === 'tool_result') {
        const c = b.content;
        if (typeof c === 'string') scan(c, false);
        else if (Array.isArray(c)) {
          for (const x of c) if (isRec(x) && typeof x.text === 'string') scan(x.text, false);
        }
      }
    }
  }

  function attachment(a: Rec, ts: string): void {
    if (a.type === 'hook_additional_context') {
      const hookName = str(a.hookName);
      if (!Array.isArray(a.content)) return;
      for (const t of a.content) if (typeof t === 'string') add(classifyHookText(t, hookName), t, ts);
    } else if (a.type === 'instructions') {
      if (!Array.isArray(a.files)) return;
      for (const f of a.files) {
        if (!isRec(f)) continue;
        const content = str(f.content) ?? '';
        add('claude-md', content, ts, `${str(f.path) ?? ''}: ${content}`);
      }
    } else if (a.type === 'mcp_instructions_delta') {
      if (!Array.isArray(a.addedBlocks)) return;
      for (const t of a.addedBlocks) if (typeof t === 'string') add('mcp-instructions', t, ts);
    }
  }

  function assistant(e: Rec, ts: string): void {
    const m = e.message;
    if (!isRec(m) || !isRec(m.usage)) return;
    const id = str(m.id);
    if (!id) return;
    const u = m.usage;
    const input = num(u.input_tokens);
    const cacheRead = num(u.cache_read_input_tokens);
    const cacheWrite = num(u.cache_creation_input_tokens);
    const write1h = isRec(u.cache_creation) && typeof u.cache_creation.ephemeral_1h_input_tokens === 'number' ? u.cache_creation.ephemeral_1h_input_tokens : undefined;
    const output = num(u.output_tokens);
    const had = steps.get(id);
    if (!had) {
      const model = str(m.model);
      steps.set(id, { id, ts, input, cacheRead, cacheWrite, ...(write1h === undefined ? {} : { write1h }), output, ...(model === undefined ? {} : { model }) });
      if (model && model !== '<synthetic>') models.set(model, (models.get(model) ?? 0) + 1);
      return;
    }
    if (input + cacheRead + cacheWrite > had.input + had.cacheRead + had.cacheWrite) {
      Object.assign(had, { input, cacheRead, cacheWrite });
      if (write1h !== undefined) had.write1h = write1h;
    }
    had.output = Math.max(had.output, output);
  }

  function push(line: string): void {
    if (line.length === 0) return;
    let e: unknown;
    try {
      e = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRec(e)) return;
    cwd ??= str(e.cwd);
    if (!opts.subagent && e.isSidechain === true) return;
    const ts = str(e.timestamp) ?? '';
    if (opts.sinceMs !== undefined) {
      const t = Date.parse(ts);
      if (!Number.isFinite(t) || t < opts.sinceMs) return;
    }
    const uuid = str(e.uuid);
    if (uuid && e.type !== 'assistant') {
      if (seenUuids.has(uuid)) return;
      seenUuids.add(uuid);
    }
    switch (e.type) {
      case 'assistant':
        assistant(e, ts);
        break;
      case 'user': {
        const pid = str(e.promptId);
        if (!opts.subagent && pid && !isToolResultOnly(e)) seenPrompts.add(pid);
        userBlocks(e, ts);
        break;
      }
      case 'attachment':
        if (isRec(e.attachment)) attachment(e.attachment, ts);
        break;
      case 'system':
        if (e.subtype === 'compact_boundary') boundaries.push(steps.size);
        break;
      default:
        break;
    }
  }

  function finish(): Parsed {
    const total = steps.size;
    const done: Insertion[] = insertions.map(({ epoch, ...ins }) => {
      const end = boundaries[epoch] ?? total;
      return { ...ins, laterSteps: Math.max(0, end - ins.stepIndex) };
    });
    let model: string | undefined;
    let best = 0;
    for (const [name, count] of models) {
      if (count > best) {
        best = count;
        model = name;
      }
    }
    return { steps: [...steps.values()].sort((a, b) => a.ts.localeCompare(b.ts)), insertions: done, prompts: seenPrompts.size, ...(cwd === undefined ? {} : { cwd }), ...(model === undefined ? {} : { model }) };
  }

  return { push, finish };
}

/** A user event that only carries tool results (not something the human typed). */
function isToolResultOnly(e: Rec): boolean {
  const content = isRec(e.message) ? e.message.content : undefined;
  return Array.isArray(content) && content.length > 0 && content.every((b) => isRec(b) && b.type === 'tool_result');
}

/** All lines of one transcript at once. */
export function parseTranscript(lines: Iterable<string>, opts: ParseOptions): Parsed {
  const p = createParser(opts);
  for (const line of lines) p.push(line);
  return p.finish();
}

// ------------------------------------------------------------------ numbers --

export function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  const hi = s[m] ?? 0;
  return s.length % 2 ? hi : ((s[m - 1] ?? 0) + hi) / 2;
}

/** Nearest-rank quantile, q in (0, 1]. */
export function quantile(xs: number[], q: number): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))] ?? 0;
}

export function estimateTokens(chars: number): number {
  return chars / CHARS_PER_TOKEN;
}

/**
 * Dollars of one insertion: its tokens written to the cache once (the main chat writes the
 * 1-hour cache, a subagent the 5-minute one) and read by each later step after the first.
 * Base rate card of the family (no long-prompt card).
 */
export function insertionCost(ins: Pick<Insertion, 'chars' | 'laterSteps'>, family: Family, subagent: boolean): number {
  if (ins.laterSteps <= 0) return 0;
  const p = PRICES[family];
  const tokens = estimateTokens(ins.chars);
  return (tokens * (subagent ? p.write5m : p.write1h) + tokens * (ins.laterSteps - 1) * p.cacheRead) / 1e6;
}

// ---------------------------------------------------------------- aggregate --

export type Session = { id: string; project: string; subagent: boolean; parsed: Parsed };

export type KindRow = {
  kind: string;
  count: number;
  medianChars: number;
  p90Chars: number;
  totalChars: number;
  tokens: number;
  /** Tokens times the steps that carried them. */
  tokenSteps: number;
  cost: number;
};

export type TopEntry = { kind: string; chars: number; head: string; project: string; subagent: boolean };

export type Report = {
  rows: KindRow[];
  top: TopEntry[];
  /** The longest ones among hook output (no CLAUDE.md or MCP texts). */
  topHooks: TopEntry[];
  totals: {
    sessions: number;
    subagentSessions: number;
    steps: number;
    prompts: number;
    insertions: number;
    insertedChars: number;
    insertedTokens: number;
    insertedTokenSteps: number;
    /** input + cache read + cache write tokens of all steps. */
    contextTokens: number;
    /** insertedTokenSteps / contextTokens */
    share: number;
    cost: number;
    /** Input-side dollars (input, cache read, cache write) of all steps. */
    inputCost: number;
    costShare: number;
  };
  /** The same figures for hook output only (without `claude-md` and `mcp-instructions`). */
  hooks: HookTotals;
};

export type HookTotals = { insertions: number; chars: number; tokens: number; tokenSteps: number; cost: number; share: number; costShare: number };

/** Kinds that are context files, not hook output. */
export const FILE_KINDS: ReadonlySet<string> = new Set(['claude-md', 'mcp-instructions']);

function stepInputCost(s: Step, family: Family, subagent: boolean): number {
  const p = PRICES[family];
  const w1h = Math.min(s.cacheWrite, s.write1h ?? (subagent ? 0 : s.cacheWrite));
  const w5m = Math.max(0, s.cacheWrite - w1h);
  return (s.input * p.input + s.cacheRead * p.cacheRead + w1h * p.write1h + w5m * p.write5m) / 1e6;
}

export function aggregate(sessions: Session[]): Report {
  const byKind = new Map<string, { chars: number[]; tokenSteps: number; cost: number }>();
  const all: { kind: string; chars: number; head: string; project: string; subagent: boolean }[] = [];
  const totals = {
    sessions: sessions.length,
    subagentSessions: 0,
    steps: 0,
    prompts: 0,
    insertions: 0,
    insertedChars: 0,
    insertedTokens: 0,
    insertedTokenSteps: 0,
    contextTokens: 0,
    share: 0,
    cost: 0,
    inputCost: 0,
    costShare: 0,
  };
  const hooks: HookTotals = { insertions: 0, chars: 0, tokens: 0, tokenSteps: 0, cost: 0, share: 0, costShare: 0 };
  for (const s of sessions) {
    const sessionFamily = familyOf(s.parsed.model) ?? 'opus';
    if (s.subagent) totals.subagentSessions++;
    totals.prompts += s.parsed.prompts;
    totals.steps += s.parsed.steps.length;
    for (const st of s.parsed.steps) {
      totals.contextTokens += st.input + st.cacheRead + st.cacheWrite;
      totals.inputCost += stepInputCost(st, familyOf(st.model) ?? sessionFamily, s.subagent);
    }
    for (const ins of s.parsed.insertions) {
      const cost = insertionCost(ins, sessionFamily, s.subagent);
      const row = byKind.get(ins.kind) ?? { chars: [], tokenSteps: 0, cost: 0 };
      row.chars.push(ins.chars);
      row.tokenSteps += estimateTokens(ins.chars) * ins.laterSteps;
      row.cost += cost;
      byKind.set(ins.kind, row);
      all.push({ kind: ins.kind, chars: ins.chars, head: ins.head, project: s.project, subagent: s.subagent });
      totals.insertions++;
      totals.insertedChars += ins.chars;
      totals.insertedTokenSteps += estimateTokens(ins.chars) * ins.laterSteps;
      totals.cost += cost;
      if (!FILE_KINDS.has(ins.kind)) {
        hooks.insertions++;
        hooks.chars += ins.chars;
        hooks.tokenSteps += estimateTokens(ins.chars) * ins.laterSteps;
        hooks.cost += cost;
      }
    }
  }
  hooks.tokens = estimateTokens(hooks.chars);
  hooks.share = totals.contextTokens > 0 ? hooks.tokenSteps / totals.contextTokens : 0;
  hooks.costShare = totals.inputCost > 0 ? hooks.cost / totals.inputCost : 0;
  totals.insertedTokens = estimateTokens(totals.insertedChars);
  totals.share = totals.contextTokens > 0 ? totals.insertedTokenSteps / totals.contextTokens : 0;
  totals.costShare = totals.inputCost > 0 ? totals.cost / totals.inputCost : 0;
  const rows: KindRow[] = [...byKind.entries()]
    .map(([kind, r]) => {
      const totalChars = r.chars.reduce((a, b) => a + b, 0);
      return { kind, count: r.chars.length, medianChars: median(r.chars), p90Chars: quantile(r.chars, 0.9), totalChars, tokens: estimateTokens(totalChars), tokenSteps: r.tokenSteps, cost: r.cost };
    })
    .sort((a, b) => b.cost - a.cost || b.totalChars - a.totalChars || a.kind.localeCompare(b.kind));
  const longest = (xs: TopEntry[]): TopEntry[] => [...xs].sort((a, b) => b.chars - a.chars).slice(0, TOP_COUNT);
  return { rows, top: longest(all), topHooks: longest(all.filter((x) => !FILE_KINDS.has(x.kind))), totals, hooks };
}

// ------------------------------------------------------------------- render --

const int = (n: number): string => Math.round(n).toLocaleString('en-US');
const usd = (n: number): string => `$${n.toFixed(Math.abs(n) < 1 ? 3 : 2)}`;
const pct = (x: number): string => `${(x * 100).toFixed(2)}%`;

export type RenderOptions = { since?: string; project?: string };

export function renderReport(r: Report, o: RenderOptions = {}): string {
  const t = r.totals;
  const out: string[] = ['# Context inserted by hooks: size and cost', ''];
  out.push(`Window: ${o.since ? `since ${o.since}` : 'all transcripts'}${o.project ? `, project contains "${o.project}"` : ''}.`);
  out.push(`Transcripts: ${int(t.sessions)} (${int(t.subagentSessions)} subagent), ${int(t.steps)} model steps, ${int(t.prompts)} human prompts.`, '');
  if (r.rows.length === 0) {
    out.push('No insertions found.');
    return `${out.join('\n')}\n`;
  }
  out.push('Tokens are chars / 3.5. Cost: each inserted token is written to the cache once (1-hour price in the main chat, 5-minute in a subagent) and read on each later step until a compaction; the model family of the transcript sets the price. Insertions of kinds `claude-md` and `mcp-instructions` are not hook output but are listed for scale.', '');
  out.push('| kind | insertions | median chars | p90 chars | total chars | est. tokens | tokens/prompt | cost over session | $/prompt |');
  out.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  const per = (x: number): number => (t.prompts > 0 ? x / t.prompts : 0);
  for (const row of r.rows) {
    out.push(`| ${row.kind} | ${int(row.count)} | ${int(row.medianChars)} | ${int(row.p90Chars)} | ${int(row.totalChars)} | ${int(row.tokens)} | ${int(per(row.tokens))} | ${usd(row.cost)} | ${usd(per(row.cost))} |`);
  }
  const h = r.hooks;
  out.push(`| **hook output only** | ${int(h.insertions)} | | | ${int(h.chars)} | ${int(h.tokens)} | ${int(per(h.tokens))} | ${usd(h.cost)} | ${usd(per(h.cost))} |`);
  out.push(`| **all, with CLAUDE.md and MCP** | ${int(t.insertions)} | | | ${int(t.insertedChars)} | ${int(t.insertedTokens)} | ${int(per(t.insertedTokens))} | ${usd(t.cost)} | ${usd(per(t.cost))} |`, '');
  out.push(`Share of all input+cache tokens (inserted tokens times the steps that carried them, over the sum of every step's input + cache read + cache write): hook output ${pct(h.share)} (${int(h.tokenSteps)} of ${int(t.contextTokens)}); with CLAUDE.md and MCP ${pct(t.share)} (${int(t.insertedTokenSteps)}).`);
  out.push(`Share of input-side dollars (input, cache read, cache write): hook output ${pct(h.costShare)} (${usd(h.cost)} of ${usd(t.inputCost)}); with CLAUDE.md and MCP ${pct(t.costShare)} (${usd(t.cost)}).`, '');
  const list = (title: string, xs: TopEntry[]): void => {
    out.push(`## ${xs.length} longest insertions${title}`, '', '| # | kind | chars | where | first 80 chars |', '|---:|---|---:|---|---|');
    xs.forEach((x, i) => out.push(`| ${i + 1} | ${x.kind} | ${int(x.chars)} | ${x.subagent ? 'subagent' : 'main'} | ${x.head} |`));
    out.push('');
  };
  list('', r.top);
  list(' of hook output', r.topHooks);
  return `${out.join('\n')}\n`;
}
