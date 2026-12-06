import { describe, expect, it } from 'vitest';

import { catalogText, findServer, isRecipesTool, recipeHint, recipeIndex, recipeReaches, holdsHostServer, hostEntry, isPinned, serverKey, shouldHold, stripInstructions, toolServer, type McpConfig } from '../hooks/lib/mcp.ts';

const cfg: McpConfig = { mcpOnDemand: true, mcpPinned: ['mnema-memory', 'ccd_*'], mcpNotes: { 'claude.ai Docs': 'Living documents.' } };

describe('MCP servers on demand', () => {
  it('meets one server in every spelling', () => {
    expect(serverKey('claude.ai Gmail')).toBe(serverKey('claude_ai_Gmail'));
    expect(serverKey('plugin:easel:charts')).toBe('charts');
    expect(isPinned('Mnema-Memory', cfg.mcpPinned)).toBe(true);
    expect(isPinned('ccd_session', cfg.mcpPinned)).toBe(true);
    expect(isPinned('krysha', cfg.mcpPinned)).toBe(false);
    // A host server pinned by name does not pin the claude.ai connectors that share its first word.
    expect(isPinned('claude.ai Higgsfield', ['Claude_Browser'])).toBe(false);
  });

  it('holds only configured servers that are not pinned, and nothing when off', () => {
    expect(shouldHold('krysha', 'mcp:krysha', cfg)).toBe(true);
    expect(shouldHold('mnema-memory', 'mcp:mnema-memory', cfg)).toBe(false);
    expect(shouldHold('plugin:easel:charts', 'easel', cfg)).toBe(false);
    expect(shouldHold('krysha', 'mcp:krysha', { ...cfg, mcpOnDemand: false })).toBe(false);
  });

  it('finds a server by part of its name only when that is unambiguous', () => {
    const catalog = { 'claude.ai Higgsfield': { seen: 1 }, 'claude.ai Docs': { seen: 1 }, 'claude.ai Docs Pro': { seen: 1 } };
    expect(findServer(catalog, 'higgsfield')?.[0]).toBe('claude.ai Higgsfield');
    expect(findServer(catalog, 'claude.ai docs')?.[0]).toBe('claude.ai Docs');
    expect(findServer(catalog, 'docs')).toBeUndefined();
    expect(findServer(catalog, '')).toBeUndefined();
  });

  it('lists the held servers with their lines, the settings first', () => {
    const catalog = { 'claude.ai Docs': { seen: 1, description: 'old' }, krysha: { seen: 1 }, fastdev: { seen: 1, description: 'Project skeletons.' } };
    const text = catalogText(catalog, new Set(['claude.ai Docs', 'krysha', 'fastdev']), new Set(['fastdev']), cfg.mcpNotes);
    expect(text).toContain('- claude.ai Docs: Living documents.');
    expect(text).toContain('- krysha: no description yet');
    expect(text.indexOf('- fastdev')).toBeGreaterThan(text.indexOf('Connected on demand'));
    expect(text).toContain('Ask the owner');
  });
});

describe('recipes of mcp-recipes', () => {
  it('reads the servers with ready recipes off its catalog, leaving stale ones and junk out', () => {
    const raw = {
      generatedAt: 'x',
      servers: {
        'my-simple-shell': { onboarded: true, recipes: ['failing', 'run', 'wait'], stale: ['wait'] },
        corpags: { onboarded: false, recipes: [], stale: [] },
        old: { recipes: ['gone'], stale: ['gone'] },
        bad: { recipes: 'run' },
        odd: ['run'],
        mixed: { recipes: ['ok', 3, ' '] },
      },
    };
    expect(recipeIndex(raw)).toEqual({ 'my-simple-shell': ['failing', 'run'], mixed: ['ok'] });
    for (const junk of [undefined, null, 'x', [], { servers: [] }, { servers: 'x' }]) expect(recipeIndex(junk)).toEqual({});
    expect(recipeReaches({ servers: { a: { reaches: { brief: ['corpags', 3], none: [] } }, b: { reaches: 'x' } } })).toEqual({ 'a/brief': ['corpags'] });
    for (const junk of [undefined, null, 'x', [], { servers: [] }, { servers: { a: null } }]) expect(recipeReaches(junk)).toEqual({});
    expect(isRecipesTool('mcp__mcp-recipes__run')).toBe(true);
    expect(isRecipesTool('mcp__mcp_recipes__find')).toBe(true);
    expect(isRecipesTool('mcp__plugin_tools_mcp-recipes__run')).toBe(true);
    expect(isRecipesTool('mcp__my-simple-shell__start_run')).toBe(false);
    expect(isRecipesTool('Bash')).toBe(false);
  });

  it('adds one sentence behind a server that has recipes, whatever the spelling, and nothing otherwise', () => {
    const recipes = { 'claude.ai Docs': ['a', 'b', 'c', 'd', 'e', 'f', 'g'] };
    expect(recipeHint('claude_ai_docs', recipes)).toBe(' Has recipes in mcp-recipes (a, b, c, d, e, f, …): run those there first, connect it only for what they do not cover.');
    expect(recipeHint('krysha', recipes)).toBe('');
    const text = catalogText({ 'claude.ai Docs': { seen: 1 }, krysha: { seen: 1 } }, new Set(['claude.ai Docs', 'krysha']), new Set(), cfg.mcpNotes, { 'claude.ai Docs': ['search'] });
    expect(text).toContain('- claude.ai Docs: Living documents. Has recipes in mcp-recipes (search)');
    expect(text).toContain('- krysha: no description yet');
    expect(text).not.toMatch(/krysha.*Has recipes/);
  });
});

describe('host servers on demand (tool.list)', () => {
  const pins: McpConfig = { mcpOnDemand: true, mcpPinned: ['Claude_Browser', 'ccd_*', 'mnema-memory'], mcpNotes: {} };

  it('reads the server off a tool wire name', () => {
    expect(toolServer('mcp__Roblox_Studio__script_read')).toBe('Roblox_Studio');
    expect(toolServer('mcp__319f0d07-1c57-44d9-853b-89ad4d58dafd__generate_image')).toBe('319f0d07-1c57-44d9-853b-89ad4d58dafd');
    expect(toolServer('Bash')).toBeUndefined();
  });

  it('holds every unpinned host server, never the mod own one or one connected on demand', () => {
    expect(holdsHostServer('Roblox_Studio', pins, new Set())).toBe(true);
    expect(holdsHostServer('319f0d07-1c57-44d9-853b-89ad4d58dafd', pins, new Set())).toBe(true);
    expect(holdsHostServer('claude-in-chrome', pins, new Set())).toBe(true);
    expect(holdsHostServer('Claude_Browser', pins, new Set())).toBe(false);
    expect(holdsHostServer('ccd_turn', pins, new Set())).toBe(false);
    expect(holdsHostServer('jev-governor', pins, new Set())).toBe(false);
    expect(holdsHostServer('Roblox_Studio', pins, new Set(['Roblox_Studio']))).toBe(false);
    expect(holdsHostServer('Roblox_Studio', { ...pins, mcpOnDemand: false }, new Set())).toBe(false);
  });

  it('keeps a hint of the tools where no line is written yet', () => {
    const entry = hostEntry(undefined, ['mcp__x__generate_image', 'mcp__x__generate_video'], 5);
    expect(entry).toMatchObject({ host: true, tools: 2, sample: ['generate_image', 'generate_video'], seen: 5 });
    const text = catalogText({ x: entry }, new Set(['x']), new Set(), {});
    expect(text).toContain('- x: no description yet (2 tools: generate_image, generate_video; after you use it');
  });

  const block = [
    'Intro line.',
    '# MCP Server Instructions',
    '',
    'The following MCP servers have provided instructions for how to use their tools and resources:',
    '',
    '## Roblox_Studio',
    'Studio proxy.',
    '## Not a server heading',
    'still Roblox.',
    '',
    '## corpags',
    'Memory corporation.',
  ].join('\n');
  const known = new Set(['Roblox_Studio', 'corpags']);

  it('takes a held server out of the instructions, whole, and keeps the others', () => {
    const cut = stripInstructions(block, known, (s) => s === 'Roblox_Studio');
    expect(cut?.removed['Roblox_Studio']).toBe('## Roblox_Studio\nStudio proxy.\n## Not a server heading\nstill Roblox.');
    expect(cut?.text).toContain('## corpags\nMemory corporation.');
    expect(cut?.text).not.toContain('Roblox');
    expect(stripInstructions(block, known, () => false)).toBeUndefined();
    expect(stripInstructions('no header here', known, () => true)).toBeUndefined();
  });

  it('drops the header when no section is left', () => {
    expect(stripInstructions(block, known, () => true)?.text).toBe('Intro line.');
    expect(stripInstructions(block.replace('Intro line.\n', ''), known, () => true)?.text).toBe('');
  });
});
