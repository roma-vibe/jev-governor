// Vendored from tamaratran/fast-jev-compaction (MIT, see ./LICENSE) at commit e3f262a.
// Changes by jev-governor (transport is supplied through JevAsker):
// - result previews: Jev sees the start and end of each tool output
//   (`resultPreviewChars`, 0 = upstream behaviour), not only its length;
// - `limitPruning`: puts calls back until at most `maxPruneRatio` is removed;
// - `fitState` moved to ./fit.ts;
// - a poll (AskUserQuestion) is pinned like the first and newest messages, and
//   the goal takes the owner's mid-turn messages too (./owner.ts).

import { carriesQueuedOwnerText, isOwnerTool } from './owner.ts';
import type { Message, ToolCall, ToolResult } from './types.ts';

export const STATE_CONTEXT =
  'A coding assistant conversation is being compacted to free context. `history` is the whole conversation so far, oldest first; tool outputs are replaced by a short `result` note (status, size and, where room allows, the start and end of the output) and long texts may be abridged. Each question asks whether one tool call, or the full output of that call, still needs to stay in the history verbatim. Whatever is not kept is deleted permanently, but the assistant can always re-run a tool or re-read a file.';

const TOKEN_PIECES = /[A-Za-z]+|\d+|[^\sA-Za-z\d]/g;

/**
 * Estimates tokens without a tokenizer: a word costs one token per six
 * letters, a digit half a token, any other symbol nine tenths. Calibrated
 * against the usage Jev reports for real transcripts, where it lands 2–18%
 * above the true count; a plain characters-per-token ratio undercounts the
 * JSON-heavy states by up to 40%.
 */
export function estimateTokens(text: string): number {
  let tokens = 0;
  for (const [piece] of text.matchAll(TOKEN_PIECES)) {
    const first = piece.charCodeAt(0);
    if (first >= 48 && first <= 57) tokens += piece.length / 2;
    else if ((first >= 65 && first <= 90) || (first >= 97 && first <= 122)) {
      tokens += 1 + Math.floor((piece.length - 1) / 6);
    } else tokens += 0.9;
  }
  return Math.ceil(tokens);
}

export function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, Math.max(0, limit - 1))}…`;
}

export function isPinned(
  index: number,
  total: number,
  preserveRecentMessages: number,
): boolean {
  return index === 0 || index >= total - preserveRecentMessages;
}

/**
 * Pairs every tool_use with its tool_result by `tool_use_id`. Calls without a
 * result are not candidates (there is nothing to drop yet). A poll's call is
 * pinned wherever it is: the owner's answer is never dropped.
 */
export function collectToolCalls(
  messages: readonly Message[],
  preserveRecentMessages: number,
): ToolCall[] {
  const results = new Map<string, { index: number; result: ToolResult }>();
  messages.forEach((message, index) => {
    for (const result of message.toolResults ?? []) {
      results.set(result.tool_use_id, { index, result });
    }
  });
  const calls: ToolCall[] = [];
  messages.forEach((message, callIndex) => {
    for (const tool of message.toolUses) {
      const found = results.get(tool.tool_use_id);
      if (!found) continue;
      calls.push({
        id: `t${calls.length + 1}`,
        tool_use_id: tool.tool_use_id,
        tool: tool.tool,
        input: tool.input,
        callIndex,
        resultIndex: found.index,
        resultChars: found.result.text.length,
        result: found.result.text,
        isError: found.result.isError ?? false,
        pinned:
          isOwnerTool(tool.tool) ||
          isPinned(callIndex, messages.length, preserveRecentMessages) ||
          isPinned(found.index, messages.length, preserveRecentMessages),
      });
    }
  });
  return calls;
}

/** Characters past a preview's cut that `resultNote`'s filter also sees. */
const PREVIEW_MARGIN = 80;

/** Status and size of a result, with its start and end when `previewChars` > 0. */
export function resultNote(
  call: Pick<ToolCall, 'isError' | 'resultChars' | 'result'>,
  previewChars = 0,
  filter?: (text: string) => string,
): string {
  const status = call.isError ? 'error' : 'ok';
  const raw = previewChars > 0 ? (call.result ?? '') : '';
  if (!raw.trim()) return `${status}, ${call.resultChars} chars (omitted)`;
  const flat = (text: string): string => (filter ? filter(text) : text).replace(/\s+/g, ' ').trim();
  // The filter sees a margin past each cut: a secret across the cut is whole when it is replaced.
  const reach = previewChars + PREVIEW_MARGIN;
  const whole = raw.length <= reach * 2;
  const head = flat(whole ? raw : raw.slice(0, reach));
  if (whole && head.length <= previewChars * 2 + 20) return `${status}, ${call.resultChars} chars: ${head}`;
  const tail = whole ? head : flat(raw.slice(-reach));
  return `${status}, ${call.resultChars} chars: ${head.slice(0, previewChars)} […] ${tail.slice(-previewChars)}`;
}

/** The last three user prompts (a message the owner sent mid-turn counts), as the default `goal`. */
export function goalFromMessages(messages: readonly Message[]): string {
  return messages
    .filter(
      (message) =>
        message.role === 'user' &&
        message.text.trim().length > 0 &&
        ((message.toolResults ?? []).length === 0 || carriesQueuedOwnerText(message.text)),
    )
    .slice(-3)
    .map((message) => truncate(message.text, 500))
    .join('\n');
}
