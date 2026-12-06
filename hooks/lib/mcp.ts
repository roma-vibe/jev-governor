/**
 * MCP servers on demand (`tools.mcpOnDemand`). Every connected MCP server costs context in every
 * request of a chat, its subagents' included, even when no tool of it is called: the names of all
 * its tools (behind ToolSearch, one line each) and the instructions the server sends. Measured on
 * 2026-11-20: ~10k tokens for 8 servers, half of it one media server with 183 tools.
 *
 * So at the start of a chat the mod holds back every configured server that is not pinned, and
 * lists them nowhere. The model gets one small tool instead (`mcp_servers`): `list` reads the held
 * servers with a line each on what they are for, `connect` brings one into the chat on the spot
 * (no question: the owner configured it, which is the approval), `describe` keeps the line. A
 * server is held again in the next chat; within a chat it stays, since a server's tool names
 * already sent stay in the history and dropping it would save nothing.
 *
 * A server that is not configured at all is a new one: the model asks the owner before adding it.
 */

/** What the mod keeps about one server across chats. */
export type McpEntry = {
  /** One line on what the server is for, written by the model after it used it. */
  description?: string;
  /** Last time a chat started with the server configured. */
  seen: number;
  /** Last time the model connected it. */
  used?: number;
  /**
   * A server the host runs itself (the desktop app's own servers and its claude.ai connectors): the
   * engine raises no `mcp.connect` for it, so the mod holds it by taking its tools out of the
   * session's pool (`tool.list`) and its instructions out of the prompt.
   */
  host?: boolean;
  /** How many tools it had when last seen, and a few of their names: a hint where no line is kept. */
  tools?: number;
  sample?: string[];
};

export type McpCatalog = Record<string, McpEntry>;

export type McpConfig = {
  mcpOnDemand: boolean;
  /** Servers that join every chat as before (names as /mcp lists them, or `prefix*`). */
  mcpPinned: string[];
  /** Descriptions given in the settings file, read before the model's own. */
  mcpNotes: Record<string, string>;
};

/** The model-facing tool's short name; the engine lists it as `mcp__jev-governor__mcp_servers`. */
export const MCP_TOOL = 'mcp_servers';

/** The longest description kept for one server. */
export const MCP_NOTE_MAX = 200;

/** A server name in one spelling: `claude.ai Gmail`, `claude_ai_Gmail` and `claude-ai-gmail` meet. */
export function serverKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/^plugin:[^:]+:/, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function isPinned(server: string, pinned: readonly string[]): boolean {
  const key = serverKey(server);
  return pinned.some((p) => {
    const star = p.endsWith('*');
    const want = serverKey(star ? p.slice(0, -1) : p);
    return star ? key.startsWith(want) : key === want;
  });
}

/**
 * Whether the engine's own connect of `server` at a chat's start is held back. Only servers the
 * owner configured (`mcp:<server>`, settings and claude.ai connectors) are held; a plugin's or the
 * host app's own servers are its business and pass.
 */
export function shouldHold(server: string, provider: string, config: McpConfig): boolean {
  if (!config.mcpOnDemand) return false;
  if (!provider.startsWith('mcp:')) return false;
  return !isPinned(server, config.mcpPinned);
}

/** The mod's own server: its `mcp_servers` tool is never held. */
export const OWN_SERVER = 'jev-governor';

/** The server of an MCP tool's wire name (`mcp__<server>__<tool>`), or undefined for any other tool. */
export function toolServer(tool: string): string | undefined {
  const m = /^mcp__(.+?)__./.exec(tool);
  return m ? m[1] : undefined;
}

/**
 * Whether a host server's tools are taken out of the session's pool: every server that is not
 * pinned, not the mod's own and not connected on demand in this chat.
 */
export function holdsHostServer(server: string, config: McpConfig, connected: ReadonlySet<string>): boolean {
  if (!config.mcpOnDemand) return false;
  const key = serverKey(server);
  if (key === serverKey(OWN_SERVER)) return false;
  if ([...connected].some((c) => serverKey(c) === key)) return false;
  return !isPinned(server, config.mcpPinned);
}

/** The catalog entry of a host server seen with these tool names (wire names). */
export function hostEntry(prev: McpEntry | undefined, tools: readonly string[], now: number): McpEntry {
  const names = tools.map((t) => t.replace(/^mcp__.+?__/, ''));
  return { ...prev, seen: now, host: true, tools: names.length, sample: names.slice(0, 6) };
}

/** The header the engine puts over the MCP servers' instructions, in the prompt and in its deltas. */
export const MCP_INSTRUCTIONS_MARK = '# MCP Server Instructions';

/**
 * Where the engine sends them: the `prompt.attachment` type of the delta that announces servers'
 * instructions (the only carrier in 2.1.326), and the `prompt.section` name of an engine that puts
 * them into the system prompt. Any other section or attachment (a mentioned README) is not cut.
 */
export const MCP_INSTRUCTIONS_DELTA = 'mcp_instructions_delta';
export const MCP_INSTRUCTIONS_SECTION = 'mcp_instructions';

/**
 * `text` without the instructions of the servers `drop` names, and what was taken, by server.
 * A section starts at a `## <server>` line of a server in `known` only, so a heading inside a
 * server's own instructions does not cut it. Undefined when nothing was taken; an empty `text`
 * when no server's section is left and nothing stood before the header.
 */
export function stripInstructions(
  text: string,
  known: ReadonlySet<string>,
  drop: (server: string) => boolean,
): { text: string; removed: Record<string, string> } | undefined {
  const at = text.indexOf(MCP_INSTRUCTIONS_MARK);
  if (at < 0) return undefined;
  const lines = text.split('\n');
  const out: string[] = [];
  const removed: Record<string, string> = {};
  let current: string | undefined;
  let kept = 0;
  let inside = false;
  for (const line of lines) {
    if (line.startsWith(MCP_INSTRUCTIONS_MARK)) inside = true;
    const head = inside ? /^## (.+?)\s*$/.exec(line) : null;
    if (head && known.has(head[1]!)) {
      current = drop(head[1]!) ? head[1]! : undefined;
      if (current) removed[current] = '';
      else kept++;
    }
    if (current) removed[current] += `${line}\n`;
    else out.push(line);
  }
  if (Object.keys(removed).length === 0) return undefined;
  for (const k of Object.keys(removed)) removed[k] = removed[k]!.trim();
  // No server's section left: only what stood before the header remains ('' drops the block).
  return { text: kept === 0 ? text.slice(0, at).trimEnd() : out.join('\n').trimEnd(), removed };
}

/** The catalog entry of `server` whatever its spelling, with its stored name. */
export function findServer(catalog: McpCatalog, server: string): [string, McpEntry] | undefined {
  const key = serverKey(server);
  if (key === '') return undefined;
  const exact = Object.entries(catalog).find(([name]) => serverKey(name) === key);
  if (exact) return exact;
  // `higgsfield` finds `claude.ai Higgsfield`.
  const partial = Object.entries(catalog).filter(([name]) => serverKey(name).includes(key));
  return partial.length === 1 ? partial[0] : undefined;
}

export function noteOf(name: string, entry: McpEntry, notes: Record<string, string>): string | undefined {
  const fromSettings = Object.entries(notes).find(([n]) => serverKey(n) === serverKey(name))?.[1];
  return (fromSettings ?? entry.description)?.trim() || undefined;
}

/**
 * The ready recipes of the mcp-recipes tool, by server name. mcp-recipes reaches the configured servers
 * itself and runs tested chains of their calls, so a server with recipes often needs no connect at all.
 */
export type RecipeIndex = Record<string, string[]>;

/** The server the recipes run on: pinned, so the model always has it. */
export const RECIPES_SERVER = 'mcp-recipes';

/**
 * Reads mcp-recipes' `servers/catalog.json` (`{ servers: { <name>: { recipes, stale } } }`): the servers
 * with at least one recipe that is not stale. Anything else reads as no recipes.
 */
export function recipeIndex(raw: unknown): RecipeIndex {
  const servers = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as { servers?: unknown }).servers : undefined;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return {};
  const out: RecipeIndex = {};
  for (const [name, entry] of Object.entries(servers as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const { recipes, stale } = entry as { recipes?: unknown; stale?: unknown };
    if (!Array.isArray(recipes)) continue;
    const gone = new Set(Array.isArray(stale) ? stale.filter((s): s is string => typeof s === 'string') : []);
    const ready = recipes.filter((r): r is string => typeof r === 'string' && r.trim() !== '' && !gone.has(r));
    if (ready.length > 0) out[name] = ready;
  }
  return out;
}

/** Whether a wire tool name is one of mcp-recipes' tools, under any spelling or plugin prefix of its server. */
export function isRecipesTool(tool: string): boolean {
  const key = serverKey(toolServer(tool) ?? '');
  const own = serverKey(RECIPES_SERVER);
  return key === own || key.endsWith(`_${own}`);
}

/**
 * The other servers each recipe reaches through its `uses`, by recipe id (`<server>/<name>`), from
 * mcp-recipes' catalog (`servers.<name>.reaches: { <recipe>: [servers] }`). Anything else reads as none.
 */
export function recipeReaches(raw: unknown): Record<string, string[]> {
  const servers = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as { servers?: unknown }).servers : undefined;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return {};
  const out: Record<string, string[]> = {};
  for (const [name, entry] of Object.entries(servers as Record<string, unknown>)) {
    const reaches = entry && typeof entry === 'object' && !Array.isArray(entry) ? (entry as { reaches?: unknown }).reaches : undefined;
    if (!reaches || typeof reaches !== 'object' || Array.isArray(reaches)) continue;
    for (const [recipe, list] of Object.entries(reaches as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      const names = list.filter((s): s is string => typeof s === 'string');
      if (names.length > 0) out[`${name}/${recipe}`] = names;
    }
  }
  return out;
}

/** The sentence behind a server that has recipes, or '' when it has none. */
export function recipeHint(name: string, recipes: RecipeIndex, max = 6): string {
  const list = Object.entries(recipes).find(([n]) => serverKey(n) === serverKey(name))?.[1] ?? [];
  if (list.length === 0) return '';
  const shown = `${list.slice(0, max).join(', ')}${list.length > max ? ', …' : ''}`;
  return ` Has recipes in ${RECIPES_SERVER} (${shown}): run those there first, connect it only for what they do not cover.`;
}

/** What `list` answers: the servers held in this chat, then the ones already connected. */
export function catalogText(
  catalog: McpCatalog,
  held: ReadonlySet<string>,
  connected: ReadonlySet<string>,
  notes: Record<string, string>,
  recipes: RecipeIndex = {},
): string {
  const names = Object.keys(catalog).sort((a, b) => a.localeCompare(b));
  const line = (name: string): string => {
    const entry = catalog[name]!;
    const note = noteOf(name, entry, notes);
    const hint = entry.sample && entry.sample.length > 0 ? `${entry.tools ?? entry.sample.length} tools: ${entry.sample.join(', ')}${(entry.tools ?? 0) > entry.sample.length ? ', …' : ''}; ` : '';
    return `- ${name}: ${note ?? `no description yet (${hint}after you use it, call describe with one line on what it is for)`}${recipeHint(name, recipes)}`;
  };
  const waiting = names.filter((n) => held.has(n) && !connected.has(n));
  const joined = names.filter((n) => connected.has(n));
  const out: string[] = [];
  if (waiting.length > 0) {
    out.push('Approved MCP servers, not connected in this chat (connect one with action "connect" and its name; no need to ask the owner):');
    out.push(...waiting.map(line));
  } else {
    out.push('No MCP server is waiting to be connected in this chat.');
  }
  if (joined.length > 0) {
    out.push('', 'Connected on demand in this chat (their tools are behind ToolSearch):');
    out.push(...joined.map(line));
  }
  out.push(
    '',
    'A server in neither list is not configured: it is new. Ask the owner whether to add it (a question with options) before installing it; once added it joins this list from the next chat on.',
  );
  return out.join('\n');
}

export const MCP_TOOL_DESCRIPTION =
  "MCP servers the owner approved but this chat has not connected, to keep the context small. Call it with action \"list\" before you say a tool, app or MCP server is unavailable, or when a task needs an outside app (generation, browsers, docs, games, the owner's local apps). \"connect\" with `server` brings one in at once, without asking the owner; its tools then come through ToolSearch. \"describe\" with `server` and `description` keeps one line on what a server is for.";

export const MCP_TOOL_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['list', 'connect', 'describe'] },
    server: { type: 'string', description: 'The server name as "list" gives it (connect, describe)' },
    description: { type: 'string', description: `One line on what the server is for (describe), at most ${MCP_NOTE_MAX} characters` },
  },
  required: ['action'],
} as const;
