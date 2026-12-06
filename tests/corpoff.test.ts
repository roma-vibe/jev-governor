import { describe, expect, it } from 'vitest';

import { CORP_SERVER, cutInstructions, isCorpServer, parseCorpArg, reachesCorpThroughRecipes, serversIn, withoutCorpEntries, withoutCorpTools } from '../hooks/lib/corpoff.ts';

describe('/jevg corp: reading the argument', () => {
  it('shows the state for nothing or status, switches on and off whatever the case', () => {
    expect(parseCorpArg('')).toBe('show');
    expect(parseCorpArg('  ')).toBe('show');
    expect(parseCorpArg('status')).toBe('show');
    expect(parseCorpArg('on')).toBe('on');
    expect(parseCorpArg(' OFF ')).toBe('off');
    expect(parseCorpArg('off now')).toBeUndefined();
    expect(parseCorpArg('maybe')).toBeUndefined();
  });
});

describe('Corpags through mcp-recipes', () => {
  it('finds a run or find of mcp-recipes that names Corpags by server, recipe or tool', () => {
    expect(reachesCorpThroughRecipes('mcp__mcp-recipes__run', { server: 'corpags', tool: 'consult' })).toBe(true);
    expect(reachesCorpThroughRecipes('mcp__mcp-recipes__run', { recipe: 'corpags/brief' })).toBe(true);
    expect(reachesCorpThroughRecipes('mcp__mcp-recipes__find', { name: 'Corpags.consult' })).toBe(true);
    expect(reachesCorpThroughRecipes('mcp__mcp-recipes__run', { recipe: 'my-simple-shell/run' })).toBe(false);
    expect(reachesCorpThroughRecipes('mcp__mcp-recipes__find', { query: 'corpags' })).toBe(false);
    expect(reachesCorpThroughRecipes('mcp__other__run', { server: 'corpags' })).toBe(false);
    // mcp-recipes under another spelling or a plugin prefix is still mcp-recipes
    expect(reachesCorpThroughRecipes('mcp__mcp_recipes__run', { server: 'corpags', tool: 'consult' })).toBe(true);
    expect(reachesCorpThroughRecipes('mcp__plugin_x_mcp-recipes__run', { recipe: 'corpags/brief' })).toBe(true);
    expect(reachesCorpThroughRecipes('mcp__mcp-recipes-extra__run', { server: 'corpags' })).toBe(false);
    // a recipe of another server whose uses reach Corpags
    const reaches = { 'my-simple-shell/brief': ['corpags'], 'my-simple-shell/sum': ['mnema-memory'] };
    expect(reachesCorpThroughRecipes('mcp__mcp-recipes__run', { recipe: 'my-simple-shell/brief' }, reaches)).toBe(true);
    expect(reachesCorpThroughRecipes('mcp__mcp-recipes__run', { recipe: 'my-simple-shell/sum' }, reaches)).toBe(false);
  });
});

describe('the Corpags server in a tool pool', () => {
  const tool = (name: string, mcp = true) => ({ name, description: name, mcp });

  it('knows the server by any spelling of its name', () => {
    expect(CORP_SERVER).toBe('corpags');
    expect(isCorpServer('corpags')).toBe(true);
    expect(isCorpServer('Corpags')).toBe(true);
    expect(isCorpServer('plugin:corp:corpags')).toBe(true);
    expect(isCorpServer('corpags-extra')).toBe(false);
    expect(isCorpServer('')).toBe(false);
  });

  it('takes its tools out of the pool and leaves every other tool, the same array when it has none', () => {
    const pool = [tool('Bash', false), tool('mcp__corpags__consult'), tool('mcp__corpags__report'), tool('mcp__mnema-memory__recall'), tool('mcp__corpags2__x'), tool('corpags_note', false)];
    expect(withoutCorpTools(pool).map((t) => t.name)).toEqual(['Bash', 'mcp__mnema-memory__recall', 'mcp__corpags2__x', 'corpags_note']);
    const clean = pool.filter((t) => !t.name.startsWith('mcp__corpags__'));
    expect(withoutCorpTools(clean)).toBe(clean);
  });

  it('leaves Corpags out of the catalog that `mcp_servers list` reads, whatever its spelling', () => {
    const catalog = { corpags: { seen: 1 }, 'plugin:corp:corpags': { seen: 2 }, 'claude.ai Gmail': { seen: 3 }, corpags2: { seen: 4 } };
    expect(withoutCorpEntries(catalog)).toEqual({ 'claude.ai Gmail': { seen: 3 }, corpags2: { seen: 4 } });
  });

  it('lists the servers of a pool as their tool names spell them', () => {
    expect(serversIn([tool('Bash', false), tool('mcp__corpags__consult'), tool('mcp__corpags__report'), tool('mcp__claude_ai_Gmail__search')])).toEqual(['corpags', 'claude_ai_Gmail']);
  });
});

describe('the prompt\'s MCP instructions in a corp-off chat', () => {
  const text = [
    'Intro line.',
    '# MCP Server Instructions',
    '',
    'The following MCP servers have provided instructions for how to use their tools and resources:',
    '',
    '## mnema-memory',
    'Memory notes.',
    '## corpags',
    'Corpags is the owner\'s corporation of memory.',
    '## Not a server heading',
    'still Corpags.',
    '',
    '## Roblox_Studio',
    'Studio proxy.',
  ].join('\n');
  const none = new Set<string>();
  const off = { known: new Set(['mnema-memory', 'Roblox_Studio']), hostHeld: none, corpOff: true };

  it('cuts the Corpags section whole and leaves the others, saying so', () => {
    const cut = cutInstructions(text, off);
    expect(cut?.corp).toBe(true);
    expect(cut?.text).not.toMatch(/corpags|Corpags/);
    expect(cut?.text).toContain('## mnema-memory\nMemory notes.');
    expect(cut?.text).toContain('## Roblox_Studio\nStudio proxy.');
    // Its words are not kept for a later `connect`: only `/jevg corp on` brings them back.
    expect(cut?.held).toEqual({});
  });

  it('does nothing in a chat that has Corpags on, or for text that is not the instructions', () => {
    expect(cutInstructions(text, { ...off, corpOff: false })).toBeUndefined();
    expect(cutInstructions('A plain section about corpags.', off)).toBeUndefined();
    expect(cutInstructions(null, off)).toBeUndefined();
    expect(cutInstructions(text.replace('## corpags', '## other'), off)).toBeUndefined();
  });

  it('cuts it together with a held host server, keeping that server\'s words for its connect', () => {
    const cut = cutInstructions(text, { known: new Set(['mnema-memory', 'Roblox_Studio']), hostHeld: new Set(['Roblox_Studio']), corpOff: true });
    expect(cut?.corp).toBe(true);
    expect(cut?.held).toEqual({ Roblox_Studio: '## Roblox_Studio\nStudio proxy.' });
    expect(cut?.text).toBe(['Intro line.', '# MCP Server Instructions', '', 'The following MCP servers have provided instructions for how to use their tools and resources:', '', '## mnema-memory', 'Memory notes.'].join('\n'));
    // A held server alone, Corpags on: no corp flag, so nothing is sent early.
    expect(cutInstructions(text, { known: new Set(['Roblox_Studio', 'corpags']), hostHeld: new Set(['Roblox_Studio']), corpOff: false })?.corp).toBe(false);
  });

  it('drops the block when Corpags was all it said, and reads a heading spelled another way than the tool names', () => {
    expect(cutInstructions('# MCP Server Instructions\n\n## corpags\nOnly this.', { known: none, hostHeld: none, corpOff: true })?.text).toBeNull();
    expect(cutInstructions('Before.\n# MCP Server Instructions\n\n## corpags\nOnly this.', { known: none, hostHeld: none, corpOff: true })?.text).toBe('Before.');
    const spelled = text.replace('## Roblox_Studio', '## claude.ai Gmail').replace('Studio proxy.', 'Mail.');
    const cut = cutInstructions(spelled, { known: new Set(['mnema-memory', 'claude_ai_Gmail']), hostHeld: none, corpOff: true });
    expect(cut?.text).toContain('## claude.ai Gmail\nMail.');
    expect(cut?.text).not.toMatch(/corpags|Corpags/);
  });
});

describe('where Corpags\'s section ends', () => {
  const head = ['# MCP Server Instructions', 'The following MCP servers have provided instructions for how to use their tools and resources:'];
  const block = (...lines: string[]) => [...head, ...lines].join('\n');
  const off = (known: string[]) => ({ known: new Set(known), hostHeld: new Set<string>(), corpOff: true });

  it('keeps a server without tools that follows it when no known server comes after: the end is ambiguous', () => {
    const text = block('## corpags', 'Corpags text.', '## resources-only', 'Resources only.');
    const cut = cutInstructions(text, off([]));
    expect(cut?.corp).toBe(true);
    expect(cut?.text).toBe(block('## resources-only', 'Resources only.'));
    // Known servers after it: still ends at the first known heading, a heading inside its text goes with it.
    expect(cutInstructions(block('## corpags', 'C.', '## Usage', 'still C.', '## resources-only', 'R.'), off(['resources-only']))?.text).toBe(block('## resources-only', 'R.'));
  });

  it('cuts a known server without tools out of nothing: its heading ends the section like any other', () => {
    const text = block('## corpags', 'C.', '## Usage', 'still C.', '## plugin:docs:resources', 'R.', '## mnema-memory', 'M.');
    expect(cutInstructions(text, off(['mnema-memory', 'plugin:docs:resources']))?.text).toBe(block('## plugin:docs:resources', 'R.', '## mnema-memory', 'M.'));
  });

  it('never cuts past the block: a top-level heading or the delta\'s list of servers gone stays', () => {
    const gone = 'The following MCP servers have disconnected. Their instructions above no longer apply:';
    expect(cutInstructions(`${block('## mnema-memory', 'M.', '## corpags', 'C.', '')}\n${gone}\nold-server`, off(['mnema-memory']))?.text).toBe(`${block('## mnema-memory', 'M.')}\n\n${gone}\nold-server`);
    expect(cutInstructions(`${block('## corpags', 'C.')}\n\n${gone}\nold-server`, off([]))?.text).toBe(`${gone}\nold-server`);
    expect(cutInstructions(`Before.\n${block('## corpags', 'C.')}\n# Other block\nKept.`, off([]))?.text).toBe('Before.\n\n# Other block\nKept.');
  });
});
