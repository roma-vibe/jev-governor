// Vendored from tamaratran/fast-jev-compaction (MIT, see ./LICENSE) at commit e3f262a
// (state.ts there; split out of ./state.ts by jev-governor). Changes by jev-governor:
// - result previews in the history (`resultPreviewChars`), left out first when it must shrink;
// - the owner's words (./owner.ts) shrink last: a poll's answer stays whole in every stage, a
//   typed or mid-turn message is abridged only beyond OWNER_TEXT_CAP until all else is shrunk.
// - account for image results by count and estimated tokens, without copying media.

import { imageNote } from './images.ts';
import { capOwnerText, isOwnerMessage, isOwnerTool, OWNER_TEXT_CAP, ownerResultNote } from './owner.ts';
import { estimateTokens, goalFromMessages, isPinned, resultNote, STATE_CONTEXT, truncate } from './state.ts';
import type {
  CompactionState,
  FittedState,
  HistoryEntry,
  HistoryToolCall,
  Message,
  ResolvedCompactOptions,
  ToolCall,
} from './types.ts';

/** Successive caps on the serialised tool input included per call. */
const INPUT_CHARS = [1000, 200, 60] as const;
const TEXT_HEAD = 400;
const TEXT_TAIL = 150;

function abridge(text: string, head: number, tail: number): string {
  if (text.length <= head + tail + 40) return text;
  const omitted = text.length - head - tail;
  return `${text.slice(0, head)}\n[… ${omitted} chars omitted …]\n${text.slice(-tail)}`;
}

function inputText(input: Record<string, unknown>, limit: number): string {
  let json = '';
  try {
    json = JSON.stringify(input);
  } catch {
    json = '[unserializable input]';
  }
  return truncate(json, limit);
}

/** One call as a single line, for when the structured form is too costly; a poll keeps its answer. */
function compactCall(call: ToolCall, filter?: (text: string) => string): string {
  if (isOwnerTool(call.tool)) return `${call.id} ${call.tool} → ${ownerResultNote(call, filter)}`;
  const input = Object.entries(call.input)
    .map(([key, value]) => {
      const text = typeof value === 'string' ? value : inputText({ [key]: value }, 200);
      return `${key}=${text.replace(/\s+/g, ' ')}`;
    })
    .join(' ');
  return `${call.id} ${call.tool} ${truncate(input, INPUT_CHARS[2])} → ${
    call.isError ? 'error' : 'ok'
  } ${call.resultChars}ch${call.images ? ' ' + imageNote(call.images) : ''}`;
}

/**
 * Folds runs of adjacent call-only entries into one entry each, so the
 * per-entry envelope is paid once per run; the call lines keep their ids.
 */
function mergeCallRuns(history: readonly HistoryEntry[], pinned: (e: HistoryEntry) => boolean): HistoryEntry[] {
  const merged: HistoryEntry[] = [];
  for (const entry of history) {
    const previous = merged[merged.length - 1];
    const foldable = (e: HistoryEntry): boolean =>
      !pinned(e) && e.text.length === 0 && typeof e.tool_calls?.[0] === 'string';
    if (previous && foldable(previous) && foldable(entry) && previous.role === entry.role) {
      previous.tool_calls = [...(previous.tool_calls as string[]), ...(entry.tool_calls as string[])];
      continue;
    }
    merged.push({ ...entry });
  }
  return merged;
}

function callsByMessage(calls: readonly ToolCall[]): Map<number, ToolCall[]> {
  const byMessage = new Map<number, ToolCall[]>();
  for (const call of calls) {
    const list = byMessage.get(call.callIndex) ?? [];
    list.push(call);
    byMessage.set(call.callIndex, list);
  }
  return byMessage;
}

function historyEntries(
  messages: readonly Message[],
  calls: readonly ToolCall[],
  inputChars: number,
  previewChars: number,
  filter?: (text: string) => string,
): HistoryEntry[] {
  const byMessage = callsByMessage(calls);
  const entries: HistoryEntry[] = [];
  messages.forEach((message, i) => {
    const toolCalls = (byMessage.get(i) ?? []).map((call) => ({
      id: call.id,
      tool: call.tool,
      input: inputText(call.input, inputChars),
      result: isOwnerTool(call.tool) ? ownerResultNote(call, filter) : resultNote(call, previewChars, filter),
    }));
    if (message.text.trim().length === 0 && toolCalls.length === 0) return;
    const entry: HistoryEntry = { i, role: message.role, text: message.text };
    if (toolCalls.length > 0) entry.tool_calls = toolCalls;
    entries.push(entry);
  });
  return entries;
}

/**
 * Builds the Jev state from the whole conversation and shrinks it in stages
 * until it fits `maxStateTokens`: tool inputs are truncated, then the result
 * previews are left out oldest-first (pinned messages last), then long texts
 * are abridged oldest-first (pinned messages last), then old messages collapse
 * to a one-line note, then old tool calls shrink to one line each, then old
 * messages that carry no call are left out, then runs of old call-only
 * messages are folded into one entry. The owner's words go through these
 * stages untouched (a text beyond OWNER_TEXT_CAP keeps its head and tail);
 * only when all else is not enough are they abridged, collapsed and left out
 * too. Throws when even that is too big.
 */
export function fitState(
  messages: readonly Message[],
  calls: readonly ToolCall[],
  options: Pick<ResolvedCompactOptions, 'maxStateTokens' | 'preserveRecentMessages' | 'goal'> &
    Partial<Pick<ResolvedCompactOptions, 'resultPreviewChars' | 'previewFilter'>>,
): FittedState {
  const previewChars = Math.max(0, Math.floor(options.resultPreviewChars ?? 0));
  const goal = options.goal || goalFromMessages(messages);
  const stateOf = (history: HistoryEntry[]): CompactionState => ({
    context: STATE_CONTEXT,
    goal,
    history,
  });
  const entryTokens = (entry: HistoryEntry): number => estimateTokens(JSON.stringify(entry)) + 1;
  const baseTokens = estimateTokens(JSON.stringify(stateOf([])));
  const fitted = (history: HistoryEntry[], tokens: number, stage: string): FittedState => ({
    state: stateOf(history),
    tokens,
    stage,
  });

  let history: HistoryEntry[] = [];
  let perEntry: number[] = [];
  let tokens = 0;
  const rebuild = (inputChars: number, preview = previewChars): void => {
    history = historyEntries(messages, calls, inputChars, preview, options.previewFilter);
    perEntry = history.map(entryTokens);
    tokens = baseTokens + perEntry.reduce((sum, n) => sum + n, 0);
  };
  const fits = (): boolean => tokens <= options.maxStateTokens;
  const shrink = (index: number, change: (entry: HistoryEntry) => void): void => {
    const entry = history[index];
    if (!entry) return;
    change(entry);
    const now = entryTokens(entry);
    tokens += now - (perEntry[index] ?? 0);
    perEntry[index] = now;
  };

  rebuild(INPUT_CHARS[0]);
  if (fits()) return fitted(history, tokens, 'full');
  rebuild(INPUT_CHARS[1]);
  if (fits()) return fitted(history, tokens, `inputs<=${INPUT_CHARS[1]}`);

  const pinned = (entry: HistoryEntry): boolean =>
    isPinned(entry.i, messages.length, options.preserveRecentMessages);
  const owner = (entry: HistoryEntry): boolean => isOwnerMessage(messages[entry.i]);
  const orderOf = (entries: readonly HistoryEntry[]): number[] => {
    const indices = entries.map((_, index) => index);
    return [
      ...indices.filter((index) => !pinned(entries[index]!)),
      ...indices.filter((index) => pinned(entries[index]!)),
    ];
  };
  const order = orderOf(history);

  // Previews go before inputs are cut to a few dozen characters: a call's file
  // or command tells Jev more than a glimpse of its output.
  if (previewChars > 0) {
    const byId = new Map(calls.map((call) => [call.id, call]));
    for (const index of order) {
      const entry = history[index]!;
      if (!entry.tool_calls || typeof entry.tool_calls[0] === 'string') continue;
      shrink(index, (e) => {
        e.tool_calls = (e.tool_calls as HistoryToolCall[]).map((c) => {
          const call = byId.get(c.id);
          return call && !isOwnerTool(call.tool) ? { ...c, result: resultNote(call) } : c;
        });
      });
      if (fits()) return fitted(history, tokens, 'previews left out');
    }
  }
  rebuild(INPUT_CHARS[2], 0);
  if (fits()) return fitted(history, tokens, `inputs<=${INPUT_CHARS[2]}`);

  for (const index of order) {
    const entry = history[index]!;
    const own = owner(entry);
    if (entry.text.length <= (own ? OWNER_TEXT_CAP : TEXT_HEAD + TEXT_TAIL + 40)) continue;
    shrink(index, (e) => {
      e.text = own ? capOwnerText(e.text) : abridge(e.text, TEXT_HEAD, TEXT_TAIL);
    });
    if (fits()) return fitted(history, tokens, 'texts abridged');
  }

  for (const index of order) {
    const entry = history[index]!;
    if (pinned(entry) || owner(entry) || entry.text.length === 0) continue;
    const original = messages[entry.i]?.text.length ?? entry.text.length;
    shrink(index, (e) => {
      e.text = `[… ${original} chars omitted …]`;
    });
    if (fits()) return fitted(history, tokens, 'old messages collapsed');
  }

  const byMessage = callsByMessage(calls);
  for (const index of order) {
    const entry = history[index]!;
    const own = byMessage.get(entry.i);
    if (pinned(entry) || !own) continue;
    shrink(index, (e) => {
      e.tool_calls = own.map((call) => compactCall(call, options.previewFilter));
    });
    if (fits()) return fitted(history, tokens, 'old calls compacted');
  }

  const left = new Set<number>();
  for (const index of order) {
    const entry = history[index]!;
    if (pinned(entry) || owner(entry) || entry.tool_calls) continue;
    left.add(index);
    tokens -= perEntry[index] ?? 0;
    if (fits()) {
      return fitted(
        history.filter((_, i) => !left.has(i)),
        tokens,
        'old messages left out',
      );
    }
  }

  history = mergeCallRuns(
    history.filter((_, i) => !left.has(i)),
    pinned,
  );
  perEntry = history.map(entryTokens);
  tokens = baseTokens + perEntry.reduce((sum, n) => sum + n, 0);
  if (fits()) return fitted(history, tokens, 'old calls merged');

  // Last, the owner's words: abridged, then old ones collapsed, then old ones left out.
  const mine = orderOf(history).filter((index) => owner(history[index]!));
  for (const index of mine) {
    if (history[index]!.text.length <= TEXT_HEAD + TEXT_TAIL + 40) continue;
    shrink(index, (e) => {
      e.text = abridge(e.text, TEXT_HEAD, TEXT_TAIL);
    });
    if (fits()) return fitted(history, tokens, 'owner texts abridged');
  }
  const old = mine.filter((index) => !pinned(history[index]!));
  for (const index of old) {
    const original = messages[history[index]!.i]?.text.length ?? 0;
    shrink(index, (e) => {
      e.text = `[… ${original} chars omitted …]`;
    });
    if (fits()) return fitted(history, tokens, 'owner texts collapsed');
  }
  const dropped = new Set<number>();
  for (const index of old) {
    if (history[index]!.tool_calls) continue;
    dropped.add(index);
    tokens -= perEntry[index] ?? 0;
    if (fits()) return fitted(history.filter((_, i) => !dropped.has(i)), tokens, 'owner texts left out');
  }

  throw new Error(
    `history too large for Jev (~${tokens} tokens after truncation, limit ${options.maxStateTokens})`,
  );
}
