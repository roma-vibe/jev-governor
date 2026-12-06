// Corpags off for one chat (`/jevg corp off`): the owner's corporations are left out of the chat
// entirely, its subagents included: no consult at the first task, no Corpags tools in the session's
// tool pool (`tool.list`), no Corpags instructions in the prompt (`prompt.section`/`prompt.attachment`).
// Pure; register.ts keeps the chat's stored switch and makes the engine calls.

import { isRecipesTool, MCP_INSTRUCTIONS_MARK, serverKey, stripInstructions, toolServer } from './mcp.ts';

/** The Corpags MCP server's name; any spelling `serverKey` reads the same counts. */
export const CORP_SERVER = 'corpags';

/** What `/jevg corp <arg>` asks for; undefined when the word is none of these. */
export function parseCorpArg(arg: string): 'show' | 'on' | 'off' | undefined {
  const word = arg.trim().toLowerCase();
  if (word === '' || word === 'status') return 'show';
  return word === 'on' || word === 'off' ? word : undefined;
}

export function isCorpServer(server: string): boolean {
  return serverKey(server) === CORP_SERVER;
}

/**
 * A call of mcp-recipes that would reach Corpags: mcp-recipes calls the configured servers itself, so
 * in a corp-off chat its `run`/`find` naming Corpags (`server`, a `recipe` or `name` of
 * `corpags/<recipe>` or `corpags.<tool>`) would go round the cut, and so would a recipe of another
 * server whose `uses` reach Corpags (`reaches`: the other servers of each recipe id, from the catalog).
 */
export function reachesCorpThroughRecipes(
  tool: string,
  input: Record<string, unknown>,
  reaches: Readonly<Record<string, readonly string[]>> = {},
): boolean {
  if (!isRecipesTool(tool)) return false;
  const named = [input.server, input.recipe, input.name].filter((v): v is string => typeof v === 'string');
  if (named.some((v) => isCorpServer(v.split(/[/.]/)[0] ?? ''))) return true;
  const recipe = typeof input.recipe === 'string' ? input.recipe.trim() : '';
  const reached = Object.entries(reaches).find(([id]) => id === recipe)?.[1] ?? [];
  return reached.some(isCorpServer);
}

/** The MCP servers of a tool pool, as their wire names spell them. */
export function serversIn(tools: readonly { name: string; mcp?: boolean }[]): string[] {
  const names = new Set<string>();
  for (const t of tools) {
    const server = t.mcp ? toolServer(t.name) : undefined;
    if (server) names.add(server);
  }
  return [...names];
}

/** The pool without the tools of the Corpags server; the same array when it has none. */
export function withoutCorpTools<T extends { name: string; mcp?: boolean }>(tools: readonly T[]): readonly T[] {
  const kept = tools.filter((t) => !(t.mcp && isCorpServer(toolServer(t.name) ?? '')));
  return kept.length === tools.length ? tools : kept;
}

/**
 * The prompt's MCP instructions without the sections of the servers kept away from this chat: the
 * host servers held on demand (`held`, handed over again on `connect`) and, in a corp-off chat,
 * Corpags (`corp`: its text is not kept, nothing brings it back but `/jevg corp on`). Undefined
 * when nothing was cut; `text` null when nothing is left. `known`: every server the engine showed
 * (tool pool, connect raises), so that a section ends at the next one's heading.
 */
export function cutInstructions(
  text: string | null,
  state: { known: ReadonlySet<string>; hostHeld: ReadonlySet<string>; corpOff: boolean },
): { text: string | null; held: Record<string, string>; corp: boolean } | undefined {
  if (text === null || !text.includes(MCP_INSTRUCTIONS_MARK)) return undefined;
  if (state.hostHeld.size === 0 && !state.corpOff) return undefined;
  // Read by `serverKey`: a heading spelled another way than the server's tool names
  // (`claude.ai Gmail` / `claude_ai_Gmail`) is the same server.
  const keys = new Set([...state.known].map(serverKey));
  // Corpags first, on the whole text, so that a held host server's heading still ends its section.
  const afterCorp = state.corpOff ? cutCorpSection(text, keys) : undefined;
  let out = afterCorp ?? text;
  const held: Record<string, string> = {};
  if (state.hostHeld.size > 0) {
    // A section starts only at the heading of a known server: a heading inside a server's own text does not cut it.
    const known = new Set(state.known);
    for (const m of out.matchAll(/^## (.+?)\s*$/gm)) if (keys.has(serverKey(m[1]!))) known.add(m[1]!);
    const cut = stripInstructions(out, known, (s) => state.hostHeld.has(s));
    if (cut) {
      out = cut.text;
      Object.assign(held, cut.removed);
    }
  }
  const corp = afterCorp !== undefined;
  if (!corp && Object.keys(held).length === 0) return undefined;
  return { text: out === '' ? null : out, held, corp };
}

const HEADING = /^## (.+?)\s*$/;
/** What closes the engine's MCP instructions block: a top-level heading, or the delta's list of servers gone. */
const BLOCK_END = /^(# |The following MCP servers have disconnected)/;

/**
 * `text` without Corpags's section of the MCP instructions block; undefined when it has none. The
 * section ends at the next heading of a known server (`keys`); with none after it the end is
 * ambiguous (a server without tools is in no tool pool), so it ends at the next `## ` heading at
 * all, and never past the block. A block left without a section goes whole ('' when nothing else).
 */
export function cutCorpSection(text: string, keys: ReadonlySet<string>): string | undefined {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.startsWith(MCP_INSTRUCTIONS_MARK));
  if (start < 0) return undefined;
  let end = lines.findIndex((l, i) => i > start && BLOCK_END.test(l));
  if (end < 0) end = lines.length;
  const server = (i: number): string | undefined => HEADING.exec(lines[i]!)?.[1];
  const known = (i: number): boolean => {
    const name = server(i);
    return name !== undefined && (keys.has(serverKey(name)) || isCorpServer(name));
  };
  const dropped = new Set<number>();
  for (let i = start + 1; i < end; i++) {
    const name = server(i);
    if (name === undefined || !isCorpServer(name)) continue;
    const after = lines.slice(i + 1, end).map((_, k) => i + 1 + k);
    let stop = after.find(known) ?? after.find((j) => server(j) !== undefined);
    if (stop === undefined) {
      stop = end;
      // What follows the block keeps its blank line before it.
      if (end < lines.length) while (stop > i + 1 && lines[stop - 1]!.trim() === '') stop--;
    }
    for (let k = i; k < stop; k++) dropped.add(k);
    i = stop - 1;
  }
  if (dropped.size === 0) return undefined;
  const sectionLeft = lines.some((l, k) => k > start && k < end && !dropped.has(k) && HEADING.test(l));
  if (sectionLeft) return lines.filter((_, k) => !dropped.has(k)).join('\n').trimEnd();
  // No server's section left: the block goes, what stood before and after it stays.
  return [lines.slice(0, start).join('\n').trimEnd(), lines.slice(end).join('\n').trim()].filter((part) => part !== '').join('\n\n');
}

/** The catalog of `mcp_servers list` without Corpags, which a corp-off chat lists neither as waiting nor as connected. */
export function withoutCorpEntries<T>(catalog: Readonly<Record<string, T>>): Record<string, T> {
  return Object.fromEntries(Object.entries(catalog).filter(([name]) => !isCorpServer(name)));
}

/** What the model's `mcp_servers` tool says about Corpags in a corp-off chat. */
export const CORP_OFF_NOTE = 'Corpags (the owner\'s corporations) is switched off in this chat by the owner: do not add, connect or call it. /jevg corp on brings it back.';
