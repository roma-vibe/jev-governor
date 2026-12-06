// Who plays the Corpags contractors (`contractors.executors`, the full Fable mode, and a chat's own
// choice). By default they are agents of other providers (Codex, Vibe, Grok, free models). In mode
// `claude` each is played by a Claude subagent, the model by how hard its work is; in mode `fable`
// (the full Fable mode) by a Fable subagent, the effort by how hard its work is. Corpags starts no
// run then: `delegate` answers the prompt of the subagent, whose first line is a marker that says
// who it stands in for. The mod sends the chat's mode with every Corpags call that gives work, and
// pins the subagent's model and effort by the marker. Pure: the hooks carry it out.

import type { ChatExecutors, Effort, Executors, GovernorConfig } from './types.ts';
import { EFFORTS } from './types.ts';

export const EXECUTORS: readonly Executors[] = ['providers', 'claude', 'fable'];

/**
 * The mode of a chat: its settings as it sees them (`S.cfg`), then its own choice. Fable mode wins:
 * Fable stand-ins with `fable.helpers: 'fable'`, Claude stand-ins (rungs by their own models) otherwise.
 */
export function executorsOf(cfg: GovernorConfig, chat?: ChatExecutors): Executors {
  if (cfg.fable.enabled) return cfg.fable.helpers === 'fable' ? 'fable' : 'claude';
  if (chat !== undefined) return chat;
  return cfg.contractors.executors;
}

export function standsIn(mode: Executors): boolean {
  return mode !== 'providers';
}

/** `/jevg chat contractors <arg>`: `claude`, `providers`, or `auto` (the settings); undefined: not said. */
export function parseChatExecutors(arg: string): ChatExecutors | 'auto' | undefined {
  const m = /^contractors\s*[:\s]\s*(claude|providers|auto)$/.exec(arg.trim().toLowerCase());
  return m ? (m[1] as ChatExecutors | 'auto') : undefined;
}

/** A chat's choice read back from the engine store; anything malformed is no choice. */
export function readChatExecutors(value: unknown): ChatExecutors | undefined {
  return value === 'claude' || value === 'providers' ? value : undefined;
}

/** What Corpags reads in the settings file by itself (its `executors.rs`): the file, no path overrides. */
export function executorsInFile(raw: unknown): Executors {
  const file = (raw ?? {}) as { enabled?: unknown; fable?: { enabled?: unknown } | null; contractors?: { executors?: unknown } | null };
  if (file.fable?.enabled === true && file.enabled !== false) return 'fable';
  return file.contractors?.executors === 'claude' ? 'claude' : 'providers';
}

const CORPAGS = 'mcp__corpags__';
/** The Corpags tools whose answer depends on who plays the contractors. */
const TOLD = new Set(['consult', 'submit', 'contractors', 'limits', 'delegate', 'ladder']);

/**
 * The mode to send with a Corpags call; undefined when the call needs none: another tool, or the
 * mode Corpags reads in the settings itself (so the default path sends what it always did).
 */
export function modeToSend(tool: string, mode: Executors, inFile: Executors): Executors | undefined {
  if (!tool.startsWith(CORPAGS) || !TOLD.has(tool.slice(CORPAGS.length))) return undefined;
  return mode === inFile ? undefined : mode;
}

/** A subagent that stands in for a contractor, read from the first line of its prompt. */
export type StandIn = { contractor: string; model: string; effort: Effort; for: string };

const MARKER = /^\s*<stand-in contractor="([a-z]+)" for="([^"]*)" executors="(claude|fable)" model="(haiku|sonnet|opus|fable)" effort="([a-z]+)"\/>/;

/**
 * The stand-in of a spawn, when the chat's mode is the one its marker was made in: the model as an
 * id of the settings, the effort as the marker names it (Fable: at most the mode's maximum).
 */
export function standInOf(prompt: string, mode: Executors, cfg: GovernorConfig): StandIn | undefined {
  const m = MARKER.exec(prompt);
  if (!m || m[3] !== mode) return undefined;
  if (!(EFFORTS as readonly string[]).includes(m[5]!)) return undefined;
  const asked = m[5] as Effort;
  if (mode === 'fable') {
    const max = cfg.fable.maxEffort;
    const effort = EFFORTS.indexOf(asked) > EFFORTS.indexOf(max) ? max : asked;
    return { contractor: m[1]!, for: m[2]!, model: cfg.fable.model, effort };
  }
  const tier = m[4] === 'haiku' ? cfg.models.light : m[4] === 'sonnet' ? cfg.models.standard : m[4] === 'opus' ? cfg.models.strong : undefined;
  return tier === undefined ? undefined : { contractor: m[1]!, for: m[2]!, model: tier, effort: asked };
}

/** The coder of the ladder notes for a stand-in: the contractor it plays, e.g. `vibe:zai-glm-5-3`. */
export function coderOf(prompt: string): string | undefined {
  const m = MARKER.exec(prompt);
  return m ? `${m[1]}${m[2] ? `:${m[2]}` : ''}` : undefined;
}

/** Follows the contractor recipe in the Agent tool's description and the edit note; '' by default. */
export function executorsGuide(mode: Executors): string {
  if (mode === 'providers') return '';
  const who =
    mode === 'fable'
      ? 'Fable subagents only (free and vibe at low effort, vibe on zai-glm-5-3 and grok at medium, codex sol at high, codex astra at xhigh). Where the text above names an Opus, Sonnet or Haiku subagent or the `fable-advisor`, it is a Fable subagent too'
      : 'Claude subagents (free: Haiku low; vibe and grok: Sonnet medium; vibe on zai-glm-5-3: Sonnet high; codex sol: Opus high; codex astra: Opus xhigh)';
  return `\n\nContractors now: \`${mode}\` (the owner's setting). The other providers are off; the process stays as it is, but every contractor is played by ${who}, on the owner's Claude subscription. Call Corpags \`delegate\` or \`ladder\` as usual: it starts nothing and answers the subagent to start with this tool and its prompt; pass the prompt word for word, its first line included, with the model and effort it names (the owner asked for them). A fix round goes to the same subagent (SendMessage). Never start codex, vibe, grok or a free model yourself; their limits and verdicts do not matter now.`;
}
