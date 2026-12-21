// Offline replay of the December 19 scroll-edge investigation.
// node scripts/replay-compaction.ts TRANSCRIPT.jsonl LEDGER.jsonl [maxPruneRatio [preserveRecentMessages [evidenceChars]]]
// A third override of 0 disables the evidence floor to reproduce the frame-only regression.
// Supply the original files. No network, archive writes, model calls or access to the user's config.
// The engine's boundaries and later calls are fixed. A rerun here means the *recorded* later call
// would still match a pruned key. A live model could take a different path. If belowMinimum
// is true, the engine would have been asked for a summary. The remaining rows in that trial
// are hypothetical. The script exits nonzero on any such trial or any lost evidence.

import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { callLabel, editedPath, isPointerText, prunedCalls, rerunKey, withPointers } from '../hooks/lib/archive.ts';
import { runCompaction, type EngineMessage } from '../hooks/lib/compaction/adapter.ts';
import { messageChars } from '../hooks/lib/compaction/compact.ts';
import { applyFolds, collectFoldCandidates, DEFAULT_FOLD_OPTIONS, foldFileName, hiddenFolds } from '../hooks/lib/compaction/fold.ts';
import { imageTotals, indexImages } from '../hooks/lib/compaction/images.ts';
import { carryQueued, OwnerDeliveries, queuedOwnerTexts, type QueuedOwnerText } from '../hooks/lib/compaction/owner.ts';
import { collectToolCalls } from '../hooks/lib/compaction/state.ts';
import type { JevAsker, ToolCall, ToolUse } from '../hooks/lib/compaction/types.ts';
import { DEFAULT_CONFIG } from '../hooks/lib/config.ts';
import { redact } from '../hooks/lib/redact.ts';
import type { LedgerEntry } from '../hooks/lib/types.ts';

type Block = { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content?: string | Block[]; is_error?: boolean }
  | { type: 'image' | 'thinking' };
type Row = {
  type: string; subtype?: string; uuid: string; timestamp: string; isMeta?: boolean;
  attachment?: { type: string };
  rendered?: { content: string }[];
  message: {
    content: string | Block[]; id: string;
    usage: { input_tokens: number; cache_creation_input_tokens: number; cache_read_input_tokens: number; output_tokens: number };
  };
  toolUseResult?: { type?: string; file?: { dimensions?: { displayWidth: number; displayHeight: number }; type?: string } };
  compactMetadata: { preTokens: number; postTokens: number };
};
type Segment = {
  line: number; time: number; engine: Row['compactMetadata'];
  requests: { at: number; tokens: number }[];
  kept: EngineMessage[]; fresh: EngineMessage[]; queued: QueuedOwnerText[];
};

// A native JSON parse error may quote private payload bytes. Never put those in an automation log.
function parseLine<T>(source: string): T {
  try {
    return JSON.parse(source) as T;
  } catch {
    throw new Error('Invalid JSONL recording');
  }
}

function text(content?: string | Block[]): string {
  if (typeof content === 'string') return content;
  return (content ?? []).flatMap(b => b.type === 'text' ? [b.text] : []).join('\n');
}

// SessionMessage contains only the text of text blocks and the tool's stored result. Preserve
// a placeholder for a non-text row because it still counts against preserveRecentMessages.
function sessionRow(row: Row): EngineMessage | undefined {
  if (row.isMeta || (row.type !== 'user' && row.type !== 'assistant')) return;
  const { content } = row.message;
  const message: EngineMessage = { role: row.type, text: text(content), handle: row.uuid, toolUses: [] };
  if (Array.isArray(content)) for (const b of content) {
    if (b.type === 'tool_use') message.toolUses.push({ tool_use_id: b.id, tool: b.name, input: b.input });
    if (b.type !== 'tool_result') continue;
    const image = Array.isArray(b.content) && b.content.some(c => c.type === 'image');
    const file = row.toolUseResult?.file;
    if (image && !file?.dimensions) throw new Error('Missing image dimensions in this recording');
    const result = image ? { type: 'image', file: { dimensions: file?.dimensions, type: file?.type } } : undefined;
    const summary = { tool_use_id: b.tool_use_id, text: text(b.content), isError: !!b.is_error, result };
    (message.toolResults ??= []).push(summary);
  }
  return message;
}

function inputTokens(row: Row): number {
  const u = row.message.usage;
  return u.input_tokens + u.cache_creation_input_tokens + u.cache_read_input_tokens;
}

// The delta between successive request sizes, less the previous model output. Use only
// intervals where every tool result was an image. Small reminders can still affect this proxy.
function imageCalibration() {
  let previous = '', before = 0, count = 0, pixels = 0, mixed = false;
  const sums = { images: 0, estimatedTokens: 0, observedDelta: 0 };
  return {
    sums,
    observe(row: Row) {
      if (row.type === 'assistant' && previous !== row.message.id) {
        const tokens = inputTokens(row);
        if (count && !mixed) {
          sums.images += count;
          sums.estimatedTokens += pixels / 750;
          sums.observedDelta += tokens - before;
        }
        previous = row.message.id;
        before = tokens + row.message.usage.output_tokens;
        count = pixels = 0;
        mixed = false;
      } else if (row.type === 'user' && !row.isMeta) {
        const dims = row.toolUseResult?.file?.dimensions;
        if (row.toolUseResult?.type === 'image' && dims) {
          count++;
          pixels += dims.displayWidth * dims.displayHeight;
        } else mixed = true;
      }
    },
  };
}

// 177772 is a copy of the owner's 176960 prompt, already missing the 10:11 probes. Start at
// the preceding boundary to replay that first loss, then the six boundaries through 183403.
// Their post-compaction histories are the copies up to the first subsequent API request.
async function readSegments(path: string) {
  const calibration = imageCalibration();
  const dates = new WeakMap<EngineMessage, string>();
  const inRange = new Set<string>();
  const deliveries = new OwnerDeliveries();
  const ownerApi: Row['message'][] = [];
  let correction: QueuedOwnerText | undefined;
  const segments: Segment[] = [];
  let line = 0, copied = true, previous = '';
  const stream = createReadStream(path);
  try {
    for await (const source of createInterface({ input: stream, crlfDelay: Infinity })) {
      if (++line < 176613) continue;
      if (line > 184044) break;
      const row = parseLine<Row>(source);
      if (row.subtype === 'compact_boundary') {
        const previousPart = segments.at(-1);
        if (previousPart) previousPart.queued = deliveries.read(ownerApi.splice(0), previousPart.fresh);
        segments.push({ line, time: Date.parse(row.timestamp), engine: row.compactMetadata, requests: [], kept: [], fresh: [], queued: [] });
        copied = true;
      }
      const part = segments.at(-1);
      if (!part) throw new Error('Wrong transcript start');
      if (row.type === 'api-request') copied = false;
      if (!copied && row.type === 'assistant' && row.message.id !== previous) {
        part.requests.push({ at: Date.parse(row.timestamp), tokens: inputTokens(row) });
        previous = row.message.id;
      }
      if (!copied) calibration.observe(row);
      // Reinstalling a compacted history is not another delivery. In this one turn, observe
      // the original result and queued_command appends, exactly once. The request blobs
      // supplement delivery tracking. Not all Read images have a separate API blob.
      if (!copied && row.type === 'user' && Array.isArray(row.message.content) && row.message.content.some(b => b.type === 'tool_result'))
        deliveries.result(row.message.content);
      if (!copied && row.attachment?.type === 'queued_command' && Array.isArray(row.rendered))
        deliveries.delivery(row.rendered.map(b => ({ type: 'text', text: b.content })));
      if (!copied && row.type === 'api-request-blob') {
        indexImages(part.fresh, [row.message]);
        const queued = queuedOwnerTexts([row.message], part.fresh);
        if (queued.length) ownerApi.push(row.message);
        if (line === 179182) {
          const prompt = queued[0];
          if (!prompt || !deliveries.read([], part.fresh).some(q => q.text.includes(prompt.text) &&
            q.toolUseIds.some(id => prompt.toolUseIds.includes(id)))) throw new Error('Correction missing in the delivery fallback');
          correction = prompt;
        }
      }
      const message = sessionRow(row);
      if (message) {
        if (line >= 177772 && line <= 183403 && (!copied || part.line === 177442))
          for (const t of message.toolUses) inRange.add(t.tool_use_id);
        (copied ? part.kept : part.fresh).push(message);
        const content = row.message.content;
        if (typeof content === 'string' || (content.length === 1 && content[0]?.type === 'text')) dates.set(message, row.timestamp);
      }
    }
  } finally {
    stream.destroy();
  }
  if (segments.length !== 8 || segments.at(-1)?.line !== 183403) throw new Error('Unexpected transcript boundaries');
  if (!correction) throw new Error('Recording lacks the correction');
  for (const part of segments) {
    // As in ToolUseSummary, mirror the result on its originating call, after matching by id.
    const rows = [...part.kept, ...part.fresh];
    const results = new Map(rows.flatMap(m => m.toolResults ?? []).map(r => [r.tool_use_id, r]));
    for (const use of tools(rows)) Object.assign(use, results.get(use.tool_use_id));
  }
  return { parts: segments, dates, inRange, correction, calibration: { ...calibration.sums, estimatedTokens: Math.round(calibration.sums.estimatedTokens) } };
}

const size = (messages: EngineMessage[]) => messages.reduce((sum, m) => sum + messageChars(m), 0);
const tools = (messages: EngineMessage[]) => messages.flatMap(m => m.toolUses);
const pct = (ratio: number) => +(100 * ratio).toFixed(1);

// Reconstruct binary votes from actual retained IDs and truncated results. An unchanged short
// result is indistinguishable from a truncate vote below the head limit. Both keep the same text.
// Calls no longer present in the recorded history are challenged with a drop vote at every step.
function replayVotes(calls: ToolCall[], kept: EngineMessage[]): JevAsker {
  const keptIds = new Map(kept.flatMap(m => m.toolResults ?? []).map(r => [r.tool_use_id, r.text]));
  const votes = new Map<string, number>();
  for (const call of calls) {
    const out = keptIds.get(call.tool_use_id);
    votes.set('call_' + call.id, Number(out !== undefined));
    votes.set('result_' + call.id, Number(out !== undefined && !isPointerText(out)));
  }
  return { ask: async (_, qs) => ({ answers: Object.fromEntries(Object.keys(qs).map(q => [q, { noul: votes.get(q) ?? 0 }])) }) };
}

// Same rerun keys and one-hit removal as rememberPruned and tool.call. The 500-key bound is
// never reached within this interval. A read of an edited file no longer counts.
function countReruns() {
  const pending = new Map<string, string>();
  const hits: string[] = [];
  return {
    hits,
    prune(calls: Pick<ToolUse, 'input' | 'tool'>[]) {
      for (const c of calls) {
        const k = rerunKey(c.tool, c.input);
        if (k) pending.set(k, callLabel(c.tool, c.input, 160));
      }
    },
    observe(calls: ToolUse[]) {
      for (const c of calls) {
        const k = rerunKey(c.tool, c.input);
        if (k && pending.has(k)) {
          hits.push(pending.get(k)!);
          pending.delete(k);
        }
        const edited = editedPath(c.tool, c.input);
        if (edited) pending.delete('Read:' + edited);
      }
    },
  };
}

// Record original IDs, so rereading an archive or a later copy of the owner's quote cannot
// count as protecting the evidence. A rebuilt result without an engine handle has lost its frame.
function evidenceChecks(original: EngineMessage[]) {
  const calls = collectToolCalls(original, 0);
  const evidence = {
    frame: calls.filter(c => c.images && String(c.input.file_path).endsWith('/diff_blip.png')),
    sdk: calls.filter(c => c.resultChars <= 2048 && c.result?.includes('NSScrollEdgeEffect')),
    webkit: calls.filter(c => c.result?.includes('_addReasonToHideTopScrollPocket') && c.result.includes('topScrollPocket: nil')),
    probe: calls.filter(c => c.result?.includes('topPocket: nil')),
  };
  if (Object.values(evidence).some(list => !list.length)) throw new Error('Missing original probes');
  return (messages: EngineMessage[]) => {
    const held = new Map(messages.filter(m => m.handle).flatMap(m => (m.toolResults ?? []).map(r => [r.tool_use_id, r.text] as const)));
    return Object.entries(evidence).filter(([, list]) => !list.some(c => held.get(c.tool_use_id) === c.result)).map(([name]) => name);
  };
}

async function replay(transcript: string, ledgerPath: string, cap?: string, recent?: string, floor?: string) {
  const { parts, dates, inRange, correction, calibration } = await readSegments(transcript);
  const ledger = (await readFile(ledgerPath, 'utf8')).trim().split('\n').map(parseLine<LedgerEntry>);
  // These paths only supply realistic pointer lengths. No file is written or read here.
  const outputs = resolve(ledgerPath, '../../../outputs', basename(transcript, '.jsonl'));
  const opts = { ...DEFAULT_CONFIG.compaction, previewFilter: (s: string) => redact(s).text };
  if (cap) opts.maxPruneRatio = Number(cap);
  if (recent) opts.preserveRecentMessages = Number(recent);
  if (floor) opts.evidenceChars = Number(floor);
  if (!(opts.maxPruneRatio > 0 && opts.maxPruneRatio <= 1)
    || [opts.preserveRecentMessages, opts.evidenceChars].some(n => !Number.isInteger(n) || n < 0))
    throw new Error('Invalid cap, tail or evidence floor');
  const original = parts[0]!;
  const missing = evidenceChecks(original.fresh);
  const actual = countReruns(), projected = countReruns();
  // Strict pairs require an in-range copy of the call, a prune at one of the six
  // boundaries, and a later lookup in the same range. No inherited keys.
  const strictActual = countReruns(), strictProjected = countReruns();
  const snapshots = [];
  let history = original.kept;
  for (const [i, after] of parts.slice(1).entries()) {
    const part = parts[i]!;
    const record = ledger.find(l => l.kind === 'compact' && l.scope === 'main' && Math.abs(Date.parse(l.ts) - after.time) < 1000)?.compaction;
    if (!record) throw new Error('No matching ledger entry for boundary ' + after.line);
    const fresh = tools(part.fresh);
    actual.observe(fresh);
    projected.observe(fresh);
    if (i > 0) {
      strictActual.observe(fresh);
      strictProjected.observe(fresh);
    }
    const kept = new Set(tools(after.kept).map(t => t.tool_use_id));
    const recorded = [...part.kept, ...part.fresh];
    const dropped = tools(recorded).filter(t => !kept.has(t.tool_use_id));
    actual.prune(dropped);
    if (i > 0) strictActual.prune(dropped.filter(t => inRange.has(t.tool_use_id)));
    const input = [...history, ...part.fresh];
    const carry = carryQueued(input, part.queued);
    const calls = collectToolCalls(carry.messages, opts.preserveRecentMessages, opts.evidenceChars);
    const ask = replayVotes(calls, after.kept);
    const { result, messages } = await runCompaction(carry.messages, ask, opts);
    // Model an uninterrupted session with the append date available and hidden notes accepted.
    const folds = collectFoldCandidates(messages, {
      ...DEFAULT_FOLD_OPTIONS, keepTurns: opts.foldKeepTurns, preserveRecentMessages: opts.preserveRecentMessages,
      observedAt: message => dates.get(message),
    }).map(c => {
      const match = record.folded?.keeps?.map(s => s.split(':')).find(([kind, , chars]) => kind === c.kind && Number(chars) === c.chars);
      const keep = Number(match?.[1] ?? 1);
      return { ...c, keep, fold: keep < DEFAULT_FOLD_OPTIONS.keepAt[c.kind] };
    });
    const files = new Map(folds.map(d => [d.index, outputs + '/folded/' + foldFileName(messages[d.index]!.text)]));
    const folded = applyFolds(messages, folds, files, DEFAULT_FOLD_OPTIONS.headChars);
    const { charsBefore, charsAfter } = result.stats;
    const plan = hiddenFolds(messages, folded, opts.maxPruneRatio * charsBefore - (charsBefore - charsAfter));
    const ratio = 1 - (charsAfter - plan.saved) / charsBefore;
    if (plan.omitted.some(m => !plan.note.includes(dates.get(m) ?? 'date missing'))) throw new Error('Undated hidden excerpt');
    const pruned = prunedCalls(input, result.decisions, calls);
    projected.prune(pruned);
    if (i > 0) strictProjected.prune(pruned.filter(t => inRange.has(t.toolUseId)));
    const paths = new Map(pruned.map(p => [p.toolUseId, outputs + '/pruned/' + p.toolUseId + '.txt']));
    history = withPointers(input, carry.restore(plan.kept), pruned, paths, opts.truncateHeadChars, {
      path: outputs + '/pruned/index.md', removed: result.stats.callsDropped,
    });
    // A row returned with its original handle keeps its attachment in the engine, which will
    // present it again at the next compaction. A rebuilt row must carry the words in its text.
    const carriesCorrection = (m: EngineMessage) => m.role === 'user' && m.text.includes(correction.text);
    const hosted = carry.messages.some(carriesCorrection) && history.some(m => m.handle &&
      m.toolResults?.some(r => correction.toolUseIds.includes(r.tool_use_id)));
    const lost = missing(history);
    // Post-compaction metadata excludes the system prompt. Add only our change in retained
    // history to observed input+cache usage on the next request, to estimate real headroom.
    const next = after.requests[0]?.tokens;
    if (!next) throw new Error('Missing first request at boundary ' + after.line);
    const withOwners = (rows: EngineMessage[]) => size(carryQueued(rows, part.queued).messages);
    const estimatedRequest = next + Math.round((withOwners(history) + plan.note.length - withOwners(after.kept)) / 3.5);
    // Stress each short interval independently. If the boundary had been deferred to ten minutes,
    // add observed growth up to that deadline to preTokens. This assumes unchanged later calls
    // and excludes the first post-boundary request's growth. No alternative session is generated.
    const deadline = part.time + 600_000;
    const growth = after.requests.filter(r => r.at < deadline).map(r => r.tokens - next);
    const delayed10m = after.time < deadline ? after.engine.preTokens + Math.max(0, ...growth) : null;
    snapshots.push({
      line: after.line, utc: new Date(after.time).toISOString().slice(11, 19), gapSec: Math.round((after.time - part.time) / 1000),
      pre: after.engine.preTokens, post: after.engine.postTokens, next, estNext: estimatedRequest, delayed10m,
      oldPct: pct(record.ratio), oldWithImages: pct(1 - size(after.kept) / size(recorded)),
      oldDropped: dropped.length, oldEvidence: !missing(after.kept).length,
      newPct: pct(ratio), newDropped: result.stats.callsDropped, restored: result.stats.restored ?? 0,
      hidden: plan.omitted.length, images: imageTotals(history).count,
      evidence: !lost.length, missing: lost.join(','),
      correction: i >= 2 ? hosted || history.some(carriesCorrection) : null,
      belowMinimum: ratio < opts.minReductionRatio,
    });
  }
  const reruns = ledger.filter(l => l.kind === 'rerun-after-prune' && Date.parse(l.ts) >= parts[1]!.time && Date.parse(l.ts) < parts.at(-1)!.time);
  // A pre-existing pruned key can cause a rerun in the range. Keep it unchanged in both arms.
  const outside = reruns.map(l => l.text);
  for (const hit of actual.hits) {
    const index = outside.indexOf(hit);
    if (index < 0) throw new Error('Reconstructed reruns disagree with ledger');
    outside.splice(index, 1);
  }
  console.table(snapshots);
  const imageReruns = (hits: (string | undefined)[]) => hits.filter(t => /\.(?:png|jpe?g)\)$/.test(t ?? '')).length;
  const pairs = (before: string[], after: string[]) => ({
    recordedReruns: before.length, projectedReruns: after.length,
    recordedImageReruns: imageReruns(before), projectedImageReruns: imageReruns(after),
  });
  console.log(JSON.stringify({
    calibration, evidenceChars: opts.evidenceChars, frames: imageTotals(parts.flatMap(p => p.fresh)),
    cap: opts.maxPruneRatio, tail: opts.preserveRecentMessages, min: opts.minReductionRatio, window: opts.autoWindowTokens,
    hiddenFolds: snapshots.reduce((n, s) => n + s.hidden, 0), correctionSurvived: snapshots.filter(s => s.correction).length,
    recordedReruns: reruns.length, outside: outside.length, projectedReruns: projected.hits.length + outside.length,
    strictPairs: pairs(strictActual.hits, strictProjected.hits), bootstrapPairs: pairs(actual.hits, projected.hits),
    smallestReductionPct: Math.min(...snapshots.map(s => s.newPct)),
    belowMinimum: snapshots.filter(s => s.belowMinimum).length,
    smallestEstimatedHeadroom: Math.min(...snapshots.map(s => s.pre - s.estNext)),
    recordedImageReruns: imageReruns(reruns.map(l => l.text)), projectedImageReruns: imageReruns([...projected.hits, ...outside]),
    sixBefore: snapshots.slice(1).filter(s => s.oldEvidence).length,
    sixAfter: snapshots.slice(1).filter(s => s.evidence).length,
  }));
  if (snapshots.some(s => s.belowMinimum || !s.evidence || s.correction === false) ||
    projected.hits.length >= actual.hits.length || strictProjected.hits.length >= strictActual.hits.length)
    process.exitCode = 1;
}

const [, , transcript, ledger, cap, recent, floor] = process.argv;
if (!transcript || !ledger) throw new Error('Usage: node scripts/replay-compaction.ts TRANSCRIPT LEDGER [maxPruneRatio [preserveRecentMessages [evidenceChars]]]');
await replay(transcript, ledger, cap, recent, floor);
