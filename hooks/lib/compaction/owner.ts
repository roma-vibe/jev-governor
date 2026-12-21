// jev-governor addition to the vendored compaction (not upstream): what the
// owner decided or said survives a compaction. A replay of 106 compactions
// (3-7 Dec) lost 7 of 8 poll answers and every message typed mid-turn:
// - an AskUserQuestion call looked to Jev like any small tool call, so it was
//   dropped or truncated; it is pinned now (never asked about, kept verbatim);
// - a message typed while the agent works is a queued_command delivery. The
//   compact hook's API read can put that attachment inside a tool result,
//   even when the recorded request has a separate block. We track deliveries
//   as they arrive, recover engine-added reminders on resume, and give Jev
//   the text while keeping the original result handle and its attachments.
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
export const EXCERPTS_HEADER = 'Earlier conversation excerpts in order, for reference only.';
const ENGINE_TEXT = /^<(task-notification|system-reminder|local-command-|command-|bash-)/;

/** Text the person typed (not a notification, reminder or command echo the engine wrote). */
export function isTypedText(text: string): boolean {
  const trimmed = text.trimStart();
  return trimmed.length > 0 && !ENGINE_TEXT.test(trimmed) && !trimmed.startsWith(EXCERPTS_HEADER);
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

type Block = { type?: unknown; text?: unknown; tool_use_id?: unknown; content?: unknown };

/** The engine sometimes folds reminders into the result's text or image blocks.
 * Only the suffix beyond the tool's actual text is eligible. A file can itself
 * contain a convincing copy of the reminder, even as the last line. */
function appendedReminders(content: unknown, original: string): string[] {
  const text = Array.isArray(content)
    ? (content as Block[]).filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n')
    : content;
  if (typeof text !== 'string' || !text.startsWith(original)) return [];
  const suffix = text.slice(original.length).trim();
  const reminders: string[] = [];
  const wrapper = /<system-reminder>[^]*?<\/system-reminder>\s*/y;
  while (wrapper.lastIndex < suffix.length) {
    const match = wrapper.exec(suffix);
    if (!match) return [];
    if (isQueuedOwnerText(match[0])) reminders.push(match[0].trim());
  }
  return reminders;
}

/**
 * The owner's mid-turn messages in a conversation read as Messages API
 * messages (`$.session.messages({ as: "api" })`). Read sibling text blocks
 * and, when there is a matching raw result, the engine-added suffix.
 */
export function queuedOwnerTexts(api: unknown, messages: readonly Message[] = []): QueuedOwnerText[] {
  if (!Array.isArray(api)) return [];
  const raw = new Map<string, string>();
  for (const message of messages) {
    for (const result of message.toolResults ?? []) raw.set(result.tool_use_id, result.text);
  }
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
      } else if (block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        const original = raw.get(block.tool_use_id);
        if (original === undefined) continue;
        for (const text of appendedReminders(block.content, original)) found.push({ toolUseIds: [block.tool_use_id], text });
      }
    }
  }
  return found;
}

/** Main turn only. Observe the actual delivery, never a quote inside a tool's
 * output. This also covers a failed or partial API read at compaction time. */
export class OwnerDeliveries {
  private latest: string[] = [];
  private queued: QueuedOwnerText[] = [];

  reset(): void {
    this.latest = [];
    this.queued = [];
  }

  result(content: readonly Block[]): void {
    this.latest = content.flatMap((b) => b.type === 'tool_result' && typeof b.tool_use_id === 'string' ? [b.tool_use_id] : []);
  }

  delivery(content: readonly Block[]): void {
    for (const block of content) {
      if (block.type !== 'text' || typeof block.text !== 'string' || !isQueuedOwnerText(block.text)) continue;
      this.queued.push({ toolUseIds: this.latest, text: capOwnerText(block.text.trim()) });
    }
  }

  /** A built-in summary can remove the entire host. Only replay actual deliveries
   * observed in this turn, never text parsed from previous turns or tool output. */
  missing(messages: readonly Message[]): string[] {
    if (!this.queued.length) return [];
    const intact = new Set(messages.flatMap(m => 'handle' in m && m.handle
      ? (m.toolResults ?? []).map(r => r.tool_use_id) : []));
    return this.queued.filter(({ toolUseIds, text }) => {
      const host = toolUseIds.at(-1);
      return !(host && intact.has(host)) && !messages.some(m => m.role === 'user' && m.text.includes(text));
    }).map(item => item.text);
  }

  read(api: unknown, messages: readonly Message[]): QueuedOwnerText[] {
    const queued = queuedOwnerTexts(api, messages);
    const body = (text: string): string => capOwnerText(text).replace(/^<system-reminder>\s*|\s*<\/system-reminder>$/g, '');
    for (const item of this.queued) {
      if (!queued.some((q) => body(q.text) === body(item.text))) queued.push(item);
    }
    return queued;
  }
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
    if (messages.some((message) => message.role === 'user' && message.text.includes(text))) continue;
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
