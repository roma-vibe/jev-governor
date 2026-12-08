// jev-governor addition to the vendored compaction (not upstream): what the
// owner decided or said survives a compaction. A replay of 106 compactions
// (3-7 Dec) lost 7 of 8 poll answers and every message typed mid-turn:
// - an AskUserQuestion call looked to Jev like any small tool call, so it was
//   dropped or truncated; it is pinned now (never asked about, kept verbatim);
// - a message typed while the agent works is no message of its own: the engine
//   keeps it beside the tool result it came with (an attachment, out of the
//   message's `text`), so pruning that result rebuilt or removed the message
//   and the attachment went with it. `carryQueued` puts its text into the
//   message for the compaction: Jev sees it, a rebuilt message keeps it, an
//   untouched one is handed back as the engine's own.
// Owner text is kept whole up to OWNER_TEXT_CAP characters, beyond it its head and tail.

import type { CallDecision, Message, ToolCall } from './types.ts';

/** Characters of owner text kept verbatim; beyond them, its head (3/4) and tail (1/4). */
export const OWNER_TEXT_CAP = 4000;

const OWNER_TOOL = /(^|__)AskUserQuestion$/;

/** A tool through which the owner answers (a poll): its call and answer are pinned. */
export function isOwnerTool(tool: string): boolean {
  return OWNER_TOOL.test(tool);
}

/** The text whole when it fits `cap`, else its head and tail with the omitted length between. */
export function capOwnerText(text: string, cap = OWNER_TEXT_CAP): string {
  if (text.length <= cap) return text;
  if (cap <= 0) return '';
  const tail = Math.floor(cap / 4);
  const head = cap - tail;
  return `${text.slice(0, head)}\n[… ${text.length - head - tail} chars omitted …]\n${tail > 0 ? text.slice(-tail) : ''}`;
}

/** User-side text the engine writes, not a prompt the person typed. */
const ENGINE_TEXT = /^<(task-notification|system-reminder|local-command-|command-|bash-)/;

/** Text the person typed (not a notification, reminder or command echo the engine wrote). */
export function isTypedText(text: string): boolean {
  const trimmed = text.trimStart();
  return trimmed.length > 0 && !ENGINE_TEXT.test(trimmed);
}

/** How the engine renders a message the owner sent while the agent was working. */
const QUEUED = /^\s*(?:<system-reminder[^>]*>\s*)?The user sent (?:a new message while you were working|the following message):/;
const QUEUED_ANYWHERE = /(?:^|\n)\s*(?:<system-reminder[^>]*>\s*)?The user sent (?:a new message while you were working|the following message):/;

/** A text block that is one such message. */
export function isQueuedOwnerText(text: string): boolean {
  return QUEUED.test(text);
}

/** A message's text that holds one (carried into it by `carryQueued`). */
export function carriesQueuedOwnerText(text: string): boolean {
  return QUEUED_ANYWHERE.test(text);
}

/** A message holding the owner's words: a typed prompt, or a mid-turn message carried into it. */
export function isOwnerMessage(message: Message | undefined): boolean {
  if (!message || message.role !== 'user') return false;
  if ((message.toolResults ?? []).length === 0 && isTypedText(message.text)) return true;
  return carriesQueuedOwnerText(message.text);
}

/** A pinned owner call as the Jev state shows it: status and the whole answer (capped). */
export function ownerResultNote(
  call: Pick<ToolCall, 'isError' | 'resultChars' | 'result'>,
  filter?: (text: string) => string,
): string {
  const raw = capOwnerText(call.result ?? '');
  const text = (filter ? filter(raw) : raw).replace(/\s+/g, ' ').trim();
  return `${call.isError ? 'error' : 'ok'}, ${call.resultChars} chars: ${text}`;
}

/** A mid-turn owner message and the tool results it came with (Messages API form). */
export interface QueuedOwnerText {
  toolUseIds: string[];
  text: string;
}

type Block = { type?: unknown; text?: unknown; tool_use_id?: unknown };

/**
 * The owner's mid-turn messages in a conversation read as Messages API
 * messages (`$.session.messages({ as: "api" })`): there they are text blocks
 * after the tool results they came with. Anything else reads as none.
 */
export function queuedOwnerTexts(api: unknown): QueuedOwnerText[] {
  if (!Array.isArray(api)) return [];
  const found: QueuedOwnerText[] = [];
  for (const message of api as { role?: unknown; content?: unknown }[]) {
    if (!message || message.role !== 'user' || !Array.isArray(message.content)) continue;
    const blocks = message.content as Block[];
    const toolUseIds = blocks
      .filter((block) => block?.type === 'tool_result' && typeof block.tool_use_id === 'string')
      .map((block) => block.tool_use_id as string);
    if (toolUseIds.length === 0) continue;
    for (const block of blocks) {
      if (block?.type === 'text' && typeof block.text === 'string' && isQueuedOwnerText(block.text)) {
        found.push({ toolUseIds, text: block.text.trim() });
      }
    }
  }
  return found;
}

/**
 * Copies of the messages that hold the tool results a mid-turn owner message
 * came with, its text added to theirs (capped), so the compaction sees and
 * keeps it. A text some message holds already (carried by an earlier
 * compaction) is not added again. `restore` hands back the engine's own
 * message for every copy the compaction left as it was (its attachment stays).
 */
export function carryQueued<M extends Message>(
  messages: readonly M[],
  queued: readonly QueuedOwnerText[],
): { messages: M[]; carried: number; restore: (out: readonly Message[]) => Message[] } {
  const added = new Map<number, string[]>();
  for (const item of queued) {
    const text = capOwnerText(item.text);
    if (messages.some((message) => message.text.includes(text))) continue;
    const holds = (id: string): number => messages.findIndex((m) => (m.toolResults ?? []).some((r) => r.tool_use_id === id));
    const last = holds(item.toolUseIds[item.toolUseIds.length - 1]!);
    const host = last >= 0 ? last : item.toolUseIds.map(holds).find((index) => index >= 0);
    if (host === undefined || host < 0) continue;
    const texts = added.get(host) ?? [];
    if (!texts.includes(text)) texts.push(text);
    added.set(host, texts);
  }
  if (added.size === 0) return { messages: [...messages], carried: 0, restore: (out) => [...out] };
  const originals = new Map<Message, M>();
  const copies = messages.map((message, index) => {
    const texts = added.get(index);
    if (!texts) return message;
    const copy = { ...message, text: [message.text.trim(), ...texts].filter(Boolean).join('\n\n') };
    originals.set(copy, message);
    return copy;
  });
  let carried = 0;
  for (const texts of added.values()) carried += texts.length;
  return { messages: copies, carried, restore: (out) => out.map((message) => originals.get(message) ?? message) };
}

/** For the ledger: polls kept and mid-turn messages carried by a compaction, when there were any. */
export function ownerStats(
  decisions: readonly Pick<CallDecision, 'tool'>[],
  carried: number,
): { owner?: { polls: number; carried: number } } {
  const polls = decisions.filter((decision) => isOwnerTool(decision.tool)).length;
  return polls + carried > 0 ? { owner: { polls, carried } } : {};
}
