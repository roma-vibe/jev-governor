import { describe, expect, it } from 'vitest';

import { PRICES } from '../hooks/lib/savings.ts';
import {
  aggregate,
  createParser,
  estimateTokens,
  insertionCost,
  median,
  parseTranscript,
  quantile,
  renderReport,
  trailingBlocks,
  type Parsed,
  type Session,
} from '../hooks/lib/injectstats.ts';

// ------------------------------------------------------------ line builders --

let n = 0;
const uid = (): string => `u${++n}`;
const at = (sec: number): string => new Date(Date.UTC(2026, 10, 20, 12, 0, sec)).toISOString();

const j = (o: Record<string, unknown>): string => JSON.stringify(o);

/** An assistant step; `id` repeats stand for the chunks of one message. */
function step(id: string, sec: number, usage: Record<string, unknown>, model = 'claude-sonnet-5-5', extra: Record<string, unknown> = {}): string {
  return j({ type: 'assistant', uuid: uid(), timestamp: at(sec), message: { id, model, role: 'assistant', content: [{ type: 'text', text: 'ok' }], usage }, ...extra });
}

const U = (input: number, cacheRead: number, cacheWrite: number, output = 5): Record<string, number> => ({
  input_tokens: input,
  cache_read_input_tokens: cacheRead,
  cache_creation_input_tokens: cacheWrite,
  output_tokens: output,
});

function hook(sec: number, content: string[], hookName = 'prompt.submit', hookEvent = 'UserPromptSubmit'): string {
  return j({ type: 'attachment', uuid: uid(), timestamp: at(sec), attachment: { type: 'hook_additional_context', content, hookName, hookEvent } });
}

function userText(sec: number, text: string, extra: Record<string, unknown> = {}): string {
  return j({ type: 'user', uuid: uid(), timestamp: at(sec), message: { role: 'user', content: text }, ...extra });
}

function toolResult(sec: number, content: string | { type: string; text: string }[]): string {
  return j({ type: 'user', uuid: uid(), timestamp: at(sec), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content }] } });
}

const MEMORY = `<memory source="earlier sessions">\n${'fact. '.repeat(40)}\n</memory>`;
const CORP = `<corporation source="corpags">\n${'brief line. '.repeat(100)}\n</corporation>`;
const SCOPE = '<scope-note>Work narrowly: touch only what the task names.</scope-note>';
const CACHE = '<cache-note>Your prompt cache expires after 5 minutes.</cache-note>';

const kinds = (p: Parsed): string[] => p.insertions.map((i) => i.kind);

// ------------------------------------------------------------------ parsing --

describe('parseTranscript: hook context', () => {
  it('names the kinds the mod writes and keeps their length', () => {
    const lines = [
      hook(1, [MEMORY]),
      hook(2, [CORP]),
      hook(3, ['jev-governor: Jev reads this task as hard (0.94).'], 'tool.call', 'PostToolUse'),
      hook(4, ['<parallel-note>Split the work.</parallel-note>'], 'tool.call', 'PostToolUse'),
      hook(5, ['<lint-note>Fix the lint.</lint-note>'], 'tool.call', 'PostToolUse'),
      hook(6, ['<loop-note>You repeat yourself.</loop-note>'], 'tool.call', 'PostToolUse'),
    ];
    const p = parseTranscript(lines, { subagent: false });
    expect(kinds(p)).toEqual(['memory', 'corporation', 'jev-line', 'note:parallel', 'note:lint', 'note:loop']);
    expect(p.insertions[0]?.chars).toBe(MEMORY.length);
    expect(p.insertions[1]?.chars).toBe(CORP.length);
  });

  it('counts every string of a content array apart', () => {
    const p = parseTranscript([hook(1, [MEMORY, 'jev-governor: x'])], { subagent: false });
    expect(kinds(p)).toEqual(['memory', 'jev-line']);
  });

  it('files context from other hooks under the hook name', () => {
    const text = 'No preview server is running. Before ending your turn, call preview_start.';
    const p = parseTranscript([hook(1, [text], 'PostToolUse:Write', 'PostToolUse'), hook(2, ['Also still to do.'], 'SessionStart', 'SessionStart')], { subagent: false });
    expect(kinds(p)).toEqual(['hook:PostToolUse:Write', 'hook:SessionStart']);
    expect(p.insertions[0]?.chars).toBe(text.length);
  });

  it('ignores a hook attachment without content and other attachment types', () => {
    const lines = [
      j({ type: 'attachment', uuid: uid(), timestamp: at(1), attachment: { type: 'hook_additional_context', hookName: 'x' } }),
      j({ type: 'attachment', uuid: uid(), timestamp: at(2), attachment: { type: 'date', date: '2026-11-20' } }),
      hook(3, ['', 7 as unknown as string]),
    ];
    expect(parseTranscript(lines, { subagent: false }).insertions).toEqual([]);
  });
});

describe('parseTranscript: CLAUDE.md and MCP instructions', () => {
  it('counts each instructions file and each MCP block', () => {
    const lines = [
      j({
        type: 'attachment',
        uuid: uid(),
        timestamp: at(1),
        attachment: { type: 'instructions', files: [{ path: '/home/u/.claude/CLAUDE.md', type: 'User', content: 'a'.repeat(1000) }, { path: '/p/CLAUDE.md', type: 'Project', content: '@AGENTS.md' }] },
      }),
      j({ type: 'attachment', uuid: uid(), timestamp: at(2), attachment: { type: 'mcp_instructions_delta', addedNames: ['corpags', 'x'], addedBlocks: ['## corpags\nUse it.', '## x\n' + 'b'.repeat(500)] } }),
    ];
    const p = parseTranscript(lines, { subagent: false });
    expect(kinds(p)).toEqual(['claude-md', 'claude-md', 'mcp-instructions', 'mcp-instructions']);
    expect(p.insertions.map((i) => i.chars)).toEqual([1000, 10, '## corpags\nUse it.'.length, '## x\n'.length + 500]);
    expect(p.insertions[0]?.head.startsWith('/home/u/.claude/CLAUDE.md')).toBe(true);
  });
});

describe('trailingBlocks', () => {
  it('finds a note at the end of a text and measures only the note', () => {
    const text = `Do the thing.\n\n${SCOPE}`;
    expect(trailingBlocks(text)).toEqual([{ kind: 'note:scope', start: text.length - SCOPE.length, chars: SCOPE.length }]);
  });

  it('finds two notes in a row, last first', () => {
    const text = `Task.\n\n${SCOPE}\n\n${CACHE}`;
    expect(trailingBlocks(text).map((b) => b.kind)).toEqual(['note:cache', 'note:scope']);
  });

  it('takes a memory or corporation block at the end too', () => {
    expect(trailingBlocks(`Q\n\n${MEMORY}`).map((b) => b.kind)).toEqual(['memory']);
    expect(trailingBlocks(`${CORP}`).map((b) => b.kind)).toEqual(['corporation']);
  });

  it('ignores a note that is only mentioned', () => {
    expect(trailingBlocks(`The ${SCOPE} is added by the mod and the text goes on.`)).toEqual([]);
    expect(trailingBlocks(`Text then ${SCOPE}`)).toEqual([]); // not at a line start
    expect(trailingBlocks(`${SCOPE}\nand more text after it`)).toEqual([]);
    expect(trailingBlocks('')).toEqual([]);
    expect(trailingBlocks('</scope-note>')).toEqual([]); // a closing tag with no opening
  });

  it('takes the last opening tag when the text holds several', () => {
    const text = `see <scope-note> here\n<scope-note>real</scope-note>`;
    expect(trailingBlocks(text)).toEqual([{ kind: 'note:scope', start: text.lastIndexOf('<scope-note>'), chars: '<scope-note>real</scope-note>'.length }]);
  });
});

describe('parseTranscript: notes in user events', () => {
  it('counts the notes of a subagent prompt (string content)', () => {
    const p = parseTranscript([userText(1, `Build it.\n\n${SCOPE}\n\n${CACHE}`, { promptId: 'p1' }), step('m1', 2, U(10, 0, 100))], { subagent: true });
    expect(kinds(p).sort()).toEqual(['note:cache', 'note:scope']);
    expect(p.insertions.reduce((a, i) => a + i.chars, 0)).toBe(SCOPE.length + CACHE.length);
  });

  it('counts text blocks and tool results, string or block content', () => {
    const lines = [
      j({ type: 'user', uuid: uid(), timestamp: at(1), message: { role: 'user', content: [{ type: 'text', text: `Hi\n\n${CACHE}` }] } }),
      toolResult(2, `output\n\n${SCOPE}`),
      toolResult(3, [{ type: 'text', text: `output\n\n${CACHE}` }]),
      toolResult(4, 'plain output that mentions <scope-note> in passing'),
    ];
    expect(kinds(parseTranscript(lines, { subagent: false }))).toEqual(['note:cache', 'note:scope', 'note:cache']);
  });

  it('counts a duplicated prompt once', () => {
    const a = userText(1, `Task\n\n${SCOPE}`, { promptId: 'p1' });
    const b = userText(2, `Task\n\n${SCOPE}`, { promptId: 'p1' });
    expect(parseTranscript([a, b], { subagent: true }).insertions).toHaveLength(1);
  });

  it('keeps the same note on different prompts', () => {
    const a = userText(1, `Task\n\n${SCOPE}`, { promptId: 'p1' });
    const b = userText(2, `Task\n\n${SCOPE}`, { promptId: 'p2' });
    expect(parseTranscript([a, b], { subagent: true }).insertions).toHaveLength(2);
  });
});

describe('parseTranscript: steps and later steps', () => {
  it('merges chunks of one message by id and keeps the largest usage', () => {
    const lines = [step('m1', 1, U(5, 100, 200, 1)), step('m1', 2, U(0, 0, 0, 40)), step('m2', 3, U(1, 300, 0, 2))];
    const p = parseTranscript(lines, { subagent: false });
    expect(p.steps).toHaveLength(2);
    expect(p.steps[0]).toMatchObject({ id: 'm1', input: 5, cacheRead: 100, cacheWrite: 200, output: 40 });
  });

  it('counts the steps after an insertion as its later steps', () => {
    const lines = [step('m1', 1, U(1, 0, 10)), hook(2, [MEMORY]), step('m2', 3, U(1, 10, 10)), step('m2', 4, U(0, 0, 0)), step('m3', 5, U(1, 20, 0)), step('m4', 6, U(1, 20, 0))];
    const p = parseTranscript(lines, { subagent: false });
    expect(p.steps).toHaveLength(4);
    expect(p.insertions[0]).toMatchObject({ kind: 'memory', stepIndex: 1, laterSteps: 3 });
  });

  it('gives an insertion after the last step no later steps', () => {
    const p = parseTranscript([step('m1', 1, U(1, 0, 10)), hook(2, [MEMORY])], { subagent: false });
    expect(p.insertions[0]?.laterSteps).toBe(0);
  });

  it('stops counting at a compaction boundary', () => {
    const lines = [
      hook(1, [MEMORY]),
      step('m1', 2, U(1, 0, 10)),
      step('m2', 3, U(1, 10, 0)),
      j({ type: 'system', subtype: 'compact_boundary', uuid: uid(), timestamp: at(4) }),
      step('m3', 5, U(1, 0, 10)),
      step('m4', 6, U(1, 10, 0)),
    ];
    const p = parseTranscript(lines, { subagent: false });
    expect(p.steps).toHaveLength(4);
    expect(p.insertions[0]?.laterSteps).toBe(2);
  });

  it('skips sidechain events of a main transcript but takes them in a subagent one', () => {
    const lines = [step('m1', 1, U(1, 0, 10), 'claude-sonnet-5-5', { isSidechain: true }), step('m2', 2, U(1, 0, 10))];
    expect(parseTranscript(lines, { subagent: false }).steps.map((s) => s.id)).toEqual(['m2']);
    expect(parseTranscript(lines, { subagent: true }).steps.map((s) => s.id)).toEqual(['m1', 'm2']);
  });

  it('skips events before the since time and lines that are not JSON', () => {
    const lines = ['not json', '', hook(1, [MEMORY]), step('m1', 2, U(1, 0, 10)), hook(100, [CORP]), step('m2', 101, U(1, 0, 10))];
    const p = parseTranscript(lines, { subagent: false, sinceMs: Date.parse(at(50)) });
    expect(kinds(p)).toEqual(['corporation']);
    expect(p.steps.map((s) => s.id)).toEqual(['m2']);
  });

  it('takes the model most steps ran on, ignoring synthetic ones', () => {
    const lines = [step('a', 1, U(1, 0, 1), 'claude-opus-5-5'), step('b', 2, U(1, 0, 1), '<synthetic>'), step('c', 3, U(1, 0, 1), 'claude-sonnet-5-5'), step('d', 4, U(1, 0, 1), 'claude-sonnet-5-5')];
    expect(parseTranscript(lines, { subagent: false }).model).toBe('claude-sonnet-5-5');
  });

  it('reads the working directory and the 1-hour cache write split', () => {
    const usage = { ...U(1, 0, 10), cache_creation: { ephemeral_1h_input_tokens: 6 } };
    const p = parseTranscript([step('a', 1, usage, 'claude-opus-5-5', { cwd: '/work/proj' })], { subagent: false });
    expect(p.cwd).toBe('/work/proj');
    expect(p.steps[0]?.write1h).toBe(6);
  });
});

describe('parseTranscript: prompts and streaming', () => {
  it('counts distinct prompt ids of human messages in a main transcript, not tool results', () => {
    const lines = [
      userText(1, 'first', { promptId: 'p1' }),
      toolResult(2, 'out'),
      j({ type: 'user', uuid: uid(), timestamp: at(3), promptId: 'p1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'x' }] } }),
      j({ type: 'user', uuid: uid(), timestamp: at(4), promptId: 'p2', message: { role: 'user', content: [{ type: 'text', text: 'second' }] } }),
      userText(5, 'no id'),
    ];
    expect(parseTranscript(lines, { subagent: false }).prompts).toBe(2);
    expect(parseTranscript(lines, { subagent: true }).prompts).toBe(0);
  });

  it('gives the same result fed line by line', () => {
    const lines = [hook(1, [MEMORY]), step('m1', 2, U(1, 0, 10)), step('m2', 3, U(1, 10, 0))];
    const parser = createParser({ subagent: false });
    for (const l of lines) parser.push(l);
    expect(parser.finish()).toEqual(parseTranscript(lines, { subagent: false }));
  });

  it('ignores an event seen twice (same uuid)', () => {
    const line = hook(1, [MEMORY]);
    expect(parseTranscript([line, line], { subagent: false }).insertions).toHaveLength(1);
  });
});

describe('parseTranscript: the printed head', () => {
  it('is the first 80 characters on one line', () => {
    const p = parseTranscript([hook(1, [`jev-governor: first line\nsecond line ${'x'.repeat(200)}`])], { subagent: false });
    const head = p.insertions[0]?.head ?? '';
    expect(head.length).toBeLessThanOrEqual(80);
    expect(head.startsWith('jev-governor: first line second line')).toBe(true);
    expect(head).not.toContain('\n');
  });

  it('masks a key inside the head', () => {
    const key = ['sk-ant-api03-', 'Zx8Qp2Lm4Nv6Bc1Df3Gh5Jk7Lm9Qr0St2Uv4Wx6Yz8Ab'].join('');
    const p = parseTranscript([hook(1, [`jev-governor: use ${key} now`])], { subagent: false });
    expect(p.insertions[0]?.head).not.toContain('Zx8Qp2');
    expect(p.insertions[0]?.head).toContain('[secret]');
  });

  it('masks a key that crosses the 80 character cut', () => {
    const key = ['sk-ant-api03-', 'Zx8Qp2Lm4Nv6Bc1Df3Gh5Jk7Lm9Qr0St2Uv4Wx6Yz8Ab'].join('');
    const p = parseTranscript([hook(1, [`jev-governor: ${'a '.repeat(30)}${key} tail`])], { subagent: false });
    const head = p.insertions[0]?.head ?? '';
    expect(head).not.toContain('sk-ant');
    expect(head).not.toContain('Zx8Q');
  });

  it('keeps a table-breaking bar out of the head', () => {
    const p = parseTranscript([hook(1, ['jev-governor: a | b'])], { subagent: false });
    expect(p.insertions[0]?.head).not.toContain('|');
  });
});

// ------------------------------------------------------------------- numbers --

describe('numbers', () => {
  it('median and nearest-rank quantile', () => {
    expect(median([])).toBe(0);
    expect(median([5])).toBe(5);
    expect(median([1, 9, 3])).toBe(3);
    expect(median([1, 2, 3, 10])).toBe(2.5);
    const xs = Array.from({ length: 10 }, (_, i) => i + 1);
    expect(quantile(xs, 0.9)).toBe(9);
    expect(quantile([7], 0.9)).toBe(7);
    expect(quantile([], 0.9)).toBe(0);
  });

  it('estimates tokens as chars / 3.5', () => {
    expect(estimateTokens(350)).toBe(100);
    expect(estimateTokens(0)).toBe(0);
  });

  it('prices an insertion as one cache write and a read for each step after the first', () => {
    // 3500 chars = 1000 tokens; Sonnet main: write 1h $4/M, read $0.2/M; 5 later steps -> 4 reads.
    const ins = { kind: 'memory', chars: 3500, head: '', ts: '', stepIndex: 0, laterSteps: 5 };
    const p = PRICES.sonnet;
    expect(insertionCost(ins, 'sonnet', false)).toBeCloseTo((1000 * p.write1h + 1000 * 4 * p.cacheRead) / 1e6, 12);
    expect(insertionCost(ins, 'sonnet', true)).toBeCloseTo((1000 * p.write5m + 1000 * 4 * p.cacheRead) / 1e6, 12);
    expect(insertionCost({ ...ins, laterSteps: 0 }, 'sonnet', false)).toBe(0);
    expect(insertionCost({ ...ins, laterSteps: 1 }, 'sonnet', false)).toBeCloseTo((1000 * p.write1h) / 1e6, 12);
  });
});

// ----------------------------------------------------------------- aggregate --

function session(id: string, subagent: boolean, lines: string[]): Session {
  return { id, project: 'proj', subagent, parsed: parseTranscript(lines, { subagent }) };
}

describe('aggregate', () => {
  const memoryA = `<memory source="x">${'a'.repeat(70)}</memory>`; // 70 + 19 + 9 = 98 chars
  const sessions: Session[] = [
    session('s1', false, [
      hook(1, [memoryA]),
      step('m1', 2, U(100, 0, 1000)),
      step('m2', 3, U(100, 1000, 0)),
      hook(4, [`${memoryA}${'b'.repeat(100)}`]),
      step('m3', 5, U(100, 1100, 0)),
    ]),
    session('s2', true, [userText(1, `Go.\n\n${SCOPE}`, { promptId: 'p' }), step('n1', 2, U(50, 0, 500), 'claude-haiku-5-5'), step('n2', 3, U(50, 500, 0), 'claude-haiku-5-5')]),
  ];
  const r = aggregate(sessions);

  it('groups by kind with count, median, p90 and totals', () => {
    const mem = r.rows.find((x) => x.kind === 'memory');
    expect(mem).toMatchObject({ count: 2, totalChars: 98 + 198, medianChars: 148, p90Chars: 198 });
    expect(mem?.tokens).toBeCloseTo((98 + 198) / 3.5, 9);
    expect(r.rows.find((x) => x.kind === 'note:scope')).toMatchObject({ count: 1, totalChars: SCOPE.length });
  });

  it('sorts rows by cost, highest first', () => {
    const costs = r.rows.map((x) => x.cost);
    expect(costs).toEqual([...costs].sort((a, b) => b - a));
  });

  it('prices each insertion with its own session model and cache', () => {
    const mem = r.rows.find((x) => x.kind === 'memory');
    // first memory: 3 later steps (2 reads), second: 1 later step (0 reads); Opus fallback is not used: sonnet.
    const t1 = 98 / 3.5;
    const t2 = 198 / 3.5;
    const p = PRICES.sonnet;
    expect(mem?.cost).toBeCloseTo((t1 * p.write1h + t1 * 2 * p.cacheRead + t2 * p.write1h) / 1e6, 12);
    const scope = r.rows.find((x) => x.kind === 'note:scope');
    const h = PRICES.haiku;
    const t3 = SCOPE.length / 3.5;
    expect(scope?.cost).toBeCloseTo((t3 * h.write5m + t3 * 1 * h.cacheRead) / 1e6, 12);
  });

  it('counts the share of all input and cache tokens', () => {
    // contexts: 1100 + 1100 + 1200 + 550 + 550 = 4500
    expect(r.totals.contextTokens).toBe(4500);
    const t1 = 98 / 3.5;
    const t2 = 198 / 3.5;
    const t3 = SCOPE.length / 3.5;
    expect(r.totals.insertedTokenSteps).toBeCloseTo(t1 * 3 + t2 * 1 + t3 * 2, 9);
    expect(r.totals.share).toBeCloseTo(r.totals.insertedTokenSteps / 4500, 12);
    expect(r.totals.insertions).toBe(3);
    expect(r.totals.sessions).toBe(2);
    expect(r.totals.steps).toBe(5);
  });

  it('keeps a subtotal for hook output, without CLAUDE.md and MCP texts', () => {
    const s = session('s4', false, [
      j({ type: 'attachment', uuid: uid(), timestamp: at(1), attachment: { type: 'instructions', files: [{ path: '/p/CLAUDE.md', type: 'Project', content: 'c'.repeat(700) }] } }),
      hook(2, [MEMORY]),
      step('m1', 3, U(1, 0, 10)),
      step('m2', 4, U(1, 10, 0)),
    ]);
    const x = aggregate([s]);
    expect(x.totals.insertions).toBe(2);
    expect(x.hooks.insertions).toBe(1);
    expect(x.top.map((t) => t.kind)).toEqual(['claude-md', 'memory']);
    expect(x.topHooks.map((t) => t.kind)).toEqual(['memory']);
    expect(x.hooks.chars).toBe(MEMORY.length);
    expect(x.hooks.tokenSteps).toBeCloseTo((MEMORY.length / 3.5) * 2, 9);
    expect(x.hooks.cost).toBeLessThan(x.totals.cost);
    expect(x.hooks.share).toBeCloseTo(x.hooks.tokenSteps / x.totals.contextTokens, 12);
  });

  it('lists the longest insertions first and at most ten', () => {
    expect(r.top.map((t) => t.chars)).toEqual([198, 98, SCOPE.length].sort((a, b) => b - a));
    const many = session('s3', false, Array.from({ length: 15 }, (_, i) => hook(i + 1, [`jev-governor: ${'x'.repeat(i + 1)}`])));
    const big = aggregate([many]);
    expect(big.top).toHaveLength(10);
    expect(big.top[0]?.chars).toBe('jev-governor: '.length + 15);
  });

  it('handles no data', () => {
    const e = aggregate([]);
    expect(e.rows).toEqual([]);
    expect(e.totals.share).toBe(0);
    expect(renderReport(e)).toContain('No insertions');
  });
});

describe('renderReport', () => {
  it('prints a markdown table and the top list, with heads only', () => {
    const secret = 'FULLTEXT-MARKER-' + 'z'.repeat(300);
    const s = session('s1', false, [hook(1, [`jev-governor: ${secret}`]), step('m1', 2, U(1, 0, 100)), step('m2', 3, U(1, 100, 0))]);
    const out = renderReport(aggregate([s]));
    expect(out).toContain('| kind |');
    expect(out).toContain('jev-line');
    expect(out).toContain('FULLTEXT-MARKER');
    expect(out).not.toContain('z'.repeat(100));
    expect(out).toMatch(/share/i);
    expect(out).toContain('hook output only');
  });
});
