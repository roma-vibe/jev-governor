// Replays a Claude Code transcript (.jsonl) as the events the discipline guards see: finished tool calls and
// the points where the agent ended its turn. Test helper only; nothing here reads outside the given file.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type ReplayStep =
  | { kind: 'call'; tool: string; input: Record<string, unknown>; output: string; failed: boolean }
  | { kind: 'stop' };

type Block = { type?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; content?: unknown; is_error?: boolean; text?: string };

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (typeof b === 'object' && b !== null && typeof (b as Block).text === 'string' ? (b as Block).text : '')).join('\n');
}

/**
 * The first transcript of the project folder under ~/.claude/projects whose name ends with `suffix`
 * (the folder's name holds the whole path of the project, so only its end is named here), or
 * undefined when it is not on this machine.
 */
export function findTranscript(suffix: string): string | undefined {
  const root = join(homedir(), '.claude', 'projects');
  if (!existsSync(root)) return undefined;
  const folder = readdirSync(root).find((f) => f.endsWith(suffix));
  if (!folder) return undefined;
  const file = readdirSync(join(root, folder)).find((f) => f.endsWith('.jsonl'));
  return file ? join(root, folder, file) : undefined;
}

/** The calls (in result order, each once) and the end-of-turn points of a transcript. */
export function replaySteps(file: string): ReplayStep[] {
  const uses = new Map<string, { tool: string; input: Record<string, unknown> }>();
  const done = new Set<string>();
  const steps: ReplayStep[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line.trim() === '') continue;
    let row: { type?: string; message?: { content?: unknown; stop_reason?: string } };
    try {
      row = JSON.parse(line) as typeof row;
    } catch {
      continue;
    }
    const content = row.message?.content;
    if (!Array.isArray(content)) continue;
    if (row.type === 'assistant') {
      for (const b of content as Block[]) {
        if (b.type === 'tool_use' && b.id && b.name) uses.set(b.id, { tool: b.name, input: (b.input ?? {}) as Record<string, unknown> });
      }
      if (row.message?.stop_reason === 'end_turn' && (content as Block[]).some((b) => b.type === 'text')) steps.push({ kind: 'stop' });
    } else if (row.type === 'user') {
      for (const b of content as Block[]) {
        const use = b.type === 'tool_result' && b.tool_use_id ? uses.get(b.tool_use_id) : undefined;
        if (!use || done.has(b.tool_use_id!)) continue;
        done.add(b.tool_use_id!);
        steps.push({ kind: 'call', ...use, output: textOf(b.content), failed: b.is_error === true });
      }
    }
  }
  return steps;
}
