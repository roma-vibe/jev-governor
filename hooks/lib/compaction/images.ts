// jev-governor addition. Only dimensions and counts survive inspection of media.
// SessionMessage.toolResults[].result holds Read's record. Subagents can omit it,
// so use model-facing tool_result.content image blocks when available too.

import type { Message, ToolResult } from './types.ts';

export interface ImageSize {
  count: number;
  tokens: number;
}

// The API has bytes but no dimensions for some tools. Use a roughly megapixel frame
// in that case, never the character count of a base64 string.
export const UNKNOWN_IMAGE_TOKENS = 1500;
const apiSizes = new WeakMap<ToolResult, ImageSize>();

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}

function pixels(width: unknown, height: unknown): number | undefined {
  if (typeof width !== 'number' || typeof height !== 'number' ||
      !Number.isInteger(width) || !Number.isInteger(height) ||
      width <= 0 || height <= 0 || width > 32768 || height > 32768) return;
  return Math.ceil(width * height / 750);
}

function storedSize(value: unknown): ImageSize | undefined {
  const result = record(value);
  if (result?.type !== 'image') return;
  const dim = record(record(result.file)?.dimensions);
  const tokens = pixels(dim?.displayWidth, dim?.displayHeight)
    ?? pixels(dim?.originalWidth, dim?.originalHeight) ?? UNKNOWN_IMAGE_TOKENS;
  return { count: 1, tokens };
}

/** Associate supplementary metadata without modifying frozen engine rows or retaining media. */
export function indexImages(messages: readonly Message[], api: unknown): void {
  if (!Array.isArray(api)) return;
  const counts = new Map<string, number>();
  for (const raw of api) {
    const message = record(raw);
    if (message?.role !== 'user' || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      const result = record(block);
      if (result?.type !== 'tool_result' || typeof result.tool_use_id !== 'string' || !Array.isArray(result.content)) continue;
      const count = result.content.filter(b => record(b)?.type === 'image').length;
      if (count) counts.set(result.tool_use_id, count);
    }
  }
  for (const message of messages) {
    for (const result of message.toolResults ?? []) {
      const count = counts.get(result.tool_use_id);
      if (!count) continue;
      const first = storedSize(result.result)?.tokens ?? UNKNOWN_IMAGE_TOKENS;
      apiSizes.set(result, { count, tokens: first + (count - 1) * UNKNOWN_IMAGE_TOKENS });
    }
  }
}

export function images(result: ToolResult): ImageSize | undefined {
  return apiSizes.get(result) ?? storedSize(result.result);
}

/** Preserve the ledger's 3.5 chars/token units so image and text costs are additive. */
export function imageChars(size?: ImageSize): number {
  return size ? Math.ceil(size.tokens * 3.5) : 0;
}

export function imageNote(size: ImageSize): string {
  return `${size.count} image${size.count === 1 ? '' : 's'} (~${size.tokens} tokens)`;
}

export function imageTotals(messages: readonly Message[]): ImageSize {
  const total = { count: 0, tokens: 0 };
  for (const m of messages) for (const r of m.toolResults ?? []) {
    const size = images(r);
    if (size) {
      total.count += size.count;
      total.tokens += size.tokens;
    }
  }
  return total;
}
