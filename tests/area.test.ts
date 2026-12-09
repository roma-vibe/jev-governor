import { describe, expect, it } from 'vitest';
import {
  AREA_EDGES_TAG,
  AREA_ENTRY_RULES,
  AREA_ENTRY_TAG,
  AREA_RULES,
  areaEntryTags,
  entriesFromReads,
  entriesToAdd,
  outsideFiles,
  entryPath,
  entryPathOf,
  entryText,
  isAreaEntry,
  parseAreaEntries,
  areasPromptBlock,
  AREAS_TTL_MS,
  areaEdgesTags,
  edgeItems,
  edgesChanged,
  edgesToAdd,
  isAreaEdges,
  parseAreaEdges,
  areaQuestion,
  areasFresh,
  areaStateTags,
  consultFiles,
  globRegex,
  isAreaState,
  parseAreas,
  parseAreaState,
  pathsInText,
  pickedArea,
  touchedAreas,
  underRoot,
} from '../hooks/lib/area.ts';
import { extractPrompt, extractSystem, parseCandidates } from '../hooks/lib/autosave.ts';
import { redact } from '../hooks/lib/redact.ts';
import { shellNamedPaths } from '../hooks/lib/shelledit.ts';
import { buildSkeleton } from '../hooks/lib/capsule.ts';

const clean = (t: string): string => redact(t).text;
const ROOT = '/repo';
const areas = [
  { slug: 'portability', title: 'Portability', tag: 'role-portability', paths: ['services/corp/src/portability/**'] },
  { slug: 'ui', title: 'Web UI', tag: 'role-ui', paths: ['ui/src/*.vue', 'ui/server'] },
];

describe('area: the service answer and its cache', () => {
  it('parseAreas keeps valid areas only and reads corp, memory, root', () => {
    const text = JSON.stringify({
      corp: 'jev',
      memory: 'repo.jev',
      root: '/repo/',
      areas: [
        { slug: 'portability', title: 'Portability', tag: 'role-portability', paths: ['a/**'] },
        { slug: 'empty', title: 'No paths', paths: [] },
        { slug: 'Bad Slug', paths: ['x'] },
        { slug: 'notitle', paths: ['y', 3] },
      ],
    });
    expect(parseAreas(text)).toEqual({
      corp: 'jev',
      memory: 'repo.jev',
      root: '/repo',
      areas: [
        { slug: 'portability', title: 'Portability', tag: 'role-portability', paths: ['a/**'] },
        { slug: 'notitle', title: 'notitle', tag: 'role-notitle', paths: ['y'] },
      ],
    });
    expect(parseAreas('{"areas":[]}')).toEqual({ areas: [] });
    expect(parseAreas('nope')).toBeUndefined();
    expect(parseAreas('{"x":1}')).toBeUndefined();
  });

  it('areasFresh holds 10 minutes for the same session and folder', () => {
    const cache = { at: 1000, key: 's|/repo' };
    expect(areasFresh(cache, 's|/repo', 1000 + AREAS_TTL_MS - 1)).toBe(true);
    expect(areasFresh(cache, 's|/repo', 1000 + AREAS_TTL_MS)).toBe(false);
    expect(areasFresh(cache, 't|/repo', 1001)).toBe(false);
    expect(areasFresh(undefined, 's|/repo', 1001)).toBe(false);
  });
});

describe('area: matching files', () => {
  it('globRegex: ** any depth, * one segment, a plain path a folder', () => {
    expect(globRegex('services/corp/src/portability/**').test('services/corp/src/portability/a/b.rs')).toBe(true);
    expect(globRegex('services/corp/src/portability/**').test('services/corp/src/other.rs')).toBe(false);
    expect(globRegex('ui/src/*.vue').test('ui/src/App.vue')).toBe(true);
    expect(globRegex('ui/src/*.vue').test('ui/src/x/App.vue')).toBe(false);
    expect(globRegex('**/*.md').test('README.md')).toBe(true);
    expect(globRegex('**/*.md').test('docs/a/b.md')).toBe(true);
    expect(globRegex('ui/server').test('ui/server/index.ts')).toBe(true);
    expect(globRegex('ui/server').test('ui/serverless.ts')).toBe(false);
    expect(globRegex('./src/a?.ts').test('src/ab.ts')).toBe(true);
  });

  it('underRoot: absolute or cwd-relative, outside the root none', () => {
    expect(underRoot('/repo/ui/src/App.vue', '/elsewhere', ROOT)).toBe('ui/src/App.vue');
    expect(underRoot('src/App.vue', '/repo/ui', ROOT)).toBe('ui/src/App.vue');
    expect(underRoot('../x.ts', '/repo/ui', ROOT)).toBe('x.ts');
    expect(underRoot('/other/x.ts', '/repo', ROOT)).toBeUndefined();
    expect(underRoot('/repository/x.ts', '/repo', ROOT)).toBeUndefined();
  });

  it('touchedAreas: most files first, none when no file matches', () => {
    const files = ['ui/src/App.vue', '/repo/services/corp/src/portability/a.rs', 'services/corp/src/portability/b.rs', 'README.md'];
    expect(touchedAreas(areas, files, ROOT, ROOT).map((a) => a.slug)).toEqual(['portability', 'ui']);
    expect(touchedAreas(areas, ['README.md'], ROOT, ROOT)).toEqual([]);
  });
});

describe('area: the extraction', () => {
  it('the prompt names the touched areas and the system asks for areaState', () => {
    const built = extractPrompt({ project: 'app', turns: [], known: [], maxFacts: 3, clean, areas: [{ slug: 'ui', title: 'Web UI' }] });
    expect(built.prompt).toContain('- ui: Web UI');
    expect(extractSystem(3, true)).toContain('"areaState"');
    expect(extractSystem(3)).not.toContain('"areaState"');
    expect(extractPrompt({ project: 'app', turns: [], known: [], maxFacts: 3, clean }).prompt).not.toContain('Areas of the code');
  });

  it('parseCandidates keeps an offered area on a fact of this project only', () => {
    const fact = 'The portability export writes one archive per corporation because imports must be atomic.';
    const reply = (area: string, extra = '') => `{"facts":[{"text":"${fact}","type":"decision","scope":"project","area":"${area}"${extra}}]}`;
    expect(parseCandidates(reply('portability'), [], 3, clean, [], ['portability'])[0]?.area).toBe('portability');
    expect(parseCandidates(reply('other'), [], 3, clean, [], ['portability'])[0]?.area).toBeUndefined();
    expect(parseCandidates(reply('portability'), [], 3, clean)[0]?.area).toBeUndefined();
    expect(parseCandidates(reply('portability', ',"project":"Other"'), [], 3, clean, ['Other'], ['portability'])[0]?.area).toBeUndefined();
  });

  it('parseAreaState: touched slugs only, redacted, cut to length', () => {
    const long = 'word '.repeat(100);
    const reply = JSON.stringify({
      facts: [],
      areaState: {
        ui: 'Settings page done; the dark theme toggle is open and the build must be watched.',
        portability: `Uses key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 for the export test, import still open.`,
        other: 'Not touched in this part, so it is not kept at all here.',
        short: 'tiny',
      },
    });
    const out = parseAreaState(reply, ['ui', 'portability', 'short'], clean);
    expect(Object.keys(out).sort()).toEqual(['portability', 'ui']);
    expect(out.portability).not.toContain('sk-ant-api03');
    expect(parseAreaState(JSON.stringify({ areaState: { ui: long } }), ['ui'], clean).ui!.length).toBeLessThanOrEqual(300);
    expect(parseAreaState('no json', ['ui'], clean)).toEqual({});
    expect(parseAreaState('{"areaState":[1]}', ['ui'], clean)).toEqual({});
  });

  it('the prompt shows the edges known for each touched area, or none; the system asks for areaEdges', () => {
    const built = extractPrompt({
      project: 'app',
      turns: [],
      known: [],
      maxFacts: 3,
      clean,
      areas: [
        { slug: 'ui', title: 'Web UI', edges: 'a round trip keeps counters such as uses' },
        { slug: 'portability', title: 'Portability' },
      ],
    });
    expect(built.prompt).toContain('Edges known for ui: a round trip keeps counters such as uses');
    expect(built.prompt).toContain('Edges known for portability: none');
    expect(built.prompt).not.toContain('the list is full');
    expect(areasPromptBlock([{ slug: 'ui', title: 'Web UI', edges: Array.from({ length: 10 }, (_, i) => `check number ${i}`).join('; ') }])).toContain('(the list is full: give no new edge for this area)');
    expect(AREA_RULES).toContain('ONLY the new edges');
    expect(AREA_RULES).not.toContain('FULL updated list');
    expect(extractSystem(3, true)).toContain('"areaEdges"');
    expect(extractSystem(3)).not.toContain('"areaEdges"');
  });

  it('parseAreaEdges: touched slugs, strings only, short and repeated items dropped, items and note capped, redacted', () => {
    const reply = JSON.stringify({
      areaEdges: {
        ui: ['  a round trip keeps\n counters such as uses ', 'tiny', 42, 'A ROUND TRIP KEEPS COUNTERS SUCH AS USES', 'bound numeric values read from a hand-edited bundle'],
        portability: 'not a list of checks at all, so it is left out',
        other: ['an area that was not touched in this part'],
        empty: ['short', 7],
        secret: ['never log the key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 in a test'],
      },
    });
    const out = parseAreaEdges(reply, ['ui', 'portability', 'empty', 'secret'], clean);
    expect(Object.keys(out).sort()).toEqual(['secret', 'ui']);
    expect(out.ui).toBe('a round trip keeps counters such as uses; bound numeric values read from a hand-edited bundle');
    expect(out.secret).not.toContain('sk-ant-api03');
    const many = Array.from({ length: 10 }, (_, i) => `check number ${i} ${'word '.repeat(40)}`);
    const capped = parseAreaEdges(JSON.stringify({ areaEdges: { ui: many } }), ['ui'], clean).ui!;
    const items = capped.split('; ');
    expect(items.length).toBeLessThanOrEqual(3);
    expect(items.every((i) => i.length <= 140)).toBe(true);
    expect(capped.length).toBeLessThanOrEqual(700);
    expect(parseAreaEdges(JSON.stringify({ areaEdges: { ui: many.map((m) => m.slice(0, 30)) } }), ['ui'], clean).ui!.split('; ')).toHaveLength(3);
    expect(parseAreaEdges('no json', ['ui'], clean)).toEqual({});
    expect(parseAreaEdges('{"areaEdges":[1]}', ['ui'], clean)).toEqual({});
    expect(parseAreaEdges('{"areaState":{"ui":"state only, no edges in this reply"}}', ['ui'], clean)).toEqual({});
  });

  it('edgesToAdd: the list only grows; a repeat, a rewording, a part or a join of kept edges adds nothing, a full list takes no more', () => {
    const kept = [
      { text: 'a round trip keeps every non-machine field and counter (e.g. uses), a field dropped on purpose is documented and tested' },
      { text: 'warnings are capped and grouped, never one per row' },
      { text: 'report counts add up: in bundle = imported + present + left out' },
    ];
    // The same edge, case and spacing aside.
    expect(edgesToAdd(kept, ['Warnings are capped and  grouped, never one per row'])).toEqual([]);
    // What a model did when it was asked for the whole list: a part of a kept edge, two kept ones joined, a rewording.
    expect(edgesToAdd(kept, ['a round trip keeps every non-machine field and counter (e.g. uses)'])).toEqual([]);
    expect(edgesToAdd(kept, ['a field dropped on purpose is documented and tested'])).toEqual([]);
    expect(edgesToAdd(kept, ['warnings are capped and grouped, never one per row, report counts add up: in bundle = imported + present + left out'])).toEqual([]);
    // A new check is added beside the kept ones, once.
    const fresh = 'validate each bundle value the way the live code would (sizes, categories, number bounds)';
    expect(edgesToAdd(kept, [kept[1]!.text, fresh, fresh.toUpperCase()])).toEqual([fresh]);
    expect(edgesToAdd([], ['first edge of the area'])).toEqual(['first edge of the area']);
    // An old fact that holds a joined list counts by its items.
    const joined = [{ text: 'keep counters on a round trip; cap the warnings of an import' }];
    expect(edgesToAdd(joined, ['cap the warnings of an import', 'update the docs that say what bundles carry'])).toEqual(['update the docs that say what bundles carry']);
    // A full list takes no more; one with room takes what fits.
    const full = Array.from({ length: 10 }, (_, i) => ({ text: `edge number ${i}: ${'abcdefghij'[i]!.repeat(6)} stays` }));
    expect(edgesToAdd(full, [fresh])).toEqual([]);
    expect(edgesToAdd(full.slice(0, 9), [fresh, 'update the docs that say what bundles carry'])).toEqual([fresh]);
    expect(edgeItems('one check here; another check there')).toEqual(['one check here', 'another check there']);
    // A `;` inside an item never splits it later.
    const out = parseAreaEdges(JSON.stringify({ areaEdges: { ui: ['check ids; then natural keys of rows'] } }), ['ui'], (t) => t);
    expect(edgeItems(out.ui!)).toEqual(['check ids, then natural keys of rows']);
  });

  it('edgesChanged: a new note only when the list differs beyond case and spacing', () => {
    const text = 'a round trip keeps counters such as uses; bound numeric values read from a hand-edited bundle';
    expect(edgesChanged(undefined, text)).toBe(true);
    expect(edgesChanged(text, text)).toBe(false);
    expect(edgesChanged(text.toUpperCase().replace('; ', ' ;  '), text)).toBe(false);
    expect(edgesChanged(text, `${text}; keep the export atomic per corporation`)).toBe(true);
  });

  it('area edges tags and recognition, apart from the state note', () => {
    expect(AREA_EDGES_TAG).toBe('area-edges');
    expect(areaEdgesTags('ui')).toEqual(['role-ui', 'area-edges', 'auto']);
    expect(isAreaEdges({ tags: ['role-ui', 'area-edges'] }, 'ui')).toBe(true);
    expect(isAreaEdges({ tags: ['role-ui', 'area-edges'] }, 'portability')).toBe(false);
    expect(isAreaEdges({ tags: ['role-ui', 'area-edges'] })).toBe(true);
    expect(isAreaEdges({ tags: ['role-ui', 'area-state'] })).toBe(false);
    expect(isAreaState({ tags: ['role-ui', 'area-edges'] })).toBe(false);
  });

  it('the prompt lists the entry points known only where they are asked for; the system asks for areaEntries only then', () => {
    const base = { project: 'app', turns: [], known: [], maxFacts: 3, clean };
    const on = extractPrompt({ ...base, areas: [{ slug: 'ui', title: 'Web UI', entries: ['ui/server/routes.ts'] }, { slug: 'portability', title: 'Portability', entries: [] }] });
    expect(on.prompt).toContain('Entry points known for ui: ui/server/routes.ts');
    expect(on.prompt).toContain('Entry points known for portability: none');
    expect(on.prompt).toContain('"areaEntries" only when it showed a place that is easy to miss');
    const off = extractPrompt({ ...base, areas: [{ slug: 'ui', title: 'Web UI' }] });
    expect(off.prompt).not.toContain('Entry points known');
    expect(off.prompt).not.toContain('areaEntries');
    expect(areasPromptBlock([{ slug: 'ui', title: 'Web UI', entries: Array.from({ length: 6 }, (_, i) => `src/f${i}.ts`) }])).toContain('(the list is full: give no new entry point for this area)');
    expect(extractSystem(3, true, true)).toContain(AREA_ENTRY_RULES);
    expect(extractSystem(3, true)).not.toContain('"areaEntries"');
    expect(extractSystem(3, false, true)).not.toContain('"areaEntries"');
  });

  it('entryPathOf: a relative file path only', () => {
    expect(entryPathOf(' `./services/corp/src/mcp/ladder.rs` ')).toBe('services/corp/src/mcp/ladder.rs');
    expect(entryPathOf('ui/src/App.vue')).toBe('ui/src/App.vue');
    expect(entryPathOf('Cargo.toml')).toBe('Cargo.toml');
    for (const bad of ['', '/abs/path.rs', '~/x.rs', '../up/x.rs', 'a/../b.rs', 'a//b.rs', 'src/dir', 'src/dir/', 'has space/x.rs', 'x.rs; rm -rf', `${'a/'.repeat(70)}x.rs`]) expect(entryPathOf(bad)).toBeUndefined();
  });

  it('parseAreaEntries: touched slugs, a clean path and a reason, one entry a path, at most two, redacted', () => {
    const reply = `noise ${JSON.stringify({
      facts: [],
      areaEntries: {
        ui: [
          { path: '/etc/passwd', why: 'an absolute path is never an entry point' },
          { path: 'ui/server/routes.ts', why: 'tiny' },
          { path: 'ui/server/routes.ts', why: '  the server renders the same list;\n on a second path  ' },
          { path: 'ui/server/routes.ts', why: 'the same path a second time is dropped' },
          'ui/src/legacy.ts: the old form still posts here with token sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
          { path: 'ui/src/third.ts', why: 'a third one is over the limit of one reply' },
        ],
        other: [{ path: 'src/a.ts', why: 'an area that was not touched here' }],
        portability: 'not a list',
      },
    })}`;
    const out = parseAreaEntries(reply, ['ui', 'portability'], clean);
    expect(Object.keys(out)).toEqual(['ui']);
    expect(out.ui).toHaveLength(2);
    expect(out.ui![0]).toEqual({ path: 'ui/server/routes.ts', why: 'the server renders the same list, on a second path' });
    expect(out.ui![1]!.path).toBe('ui/src/legacy.ts');
    expect(out.ui![1]!.why).not.toContain('sk-ant-api03');
    expect(parseAreaEntries('not json', ['ui'], clean)).toEqual({});
    expect(parseAreaEntries(JSON.stringify({ areaEntries: { ui: [{ path: 'a.ts', why: 'x'.repeat(400) }] } }), ['ui'], clean).ui![0]!.why.length).toBeLessThanOrEqual(140);
  });

  it('entriesToAdd: the list only grows, one fact a path, only files that are there, a full list takes no more', () => {
    const kept = [{ text: 'ui/src/legacy.ts: the old form still posts here' }];
    const there = (path: string): boolean => path !== 'ui/src/gone.ts';
    const next = [
      { path: 'ui/src/legacy.ts', why: 'kept already, in other words' },
      { path: 'ui/src/gone.ts', why: 'a file that is not on disk' },
      { path: 'ui/server/routes.ts', why: 'the second path of the list' },
    ];
    expect(entriesToAdd(kept, next, there)).toEqual([{ path: 'ui/server/routes.ts', why: 'the second path of the list' }]);
    expect(entriesToAdd([], [next[2]!, next[2]!], there)).toHaveLength(1);
    const full = Array.from({ length: 6 }, (_, i) => ({ text: `src/f${i}.ts: place number ${i}` }));
    expect(entriesToAdd(full, next, there)).toEqual([]);
    expect(entriesToAdd(full.slice(0, 5), [next[2]!, { path: 'ui/src/more.ts', why: 'one more place past the cap' }], there)).toHaveLength(1);
  });

  it('shellNamedPaths: the source files a command names, relative ones joined to its cd; no docs or bare words', () => {
    expect(shellNamedPaths('cd /repo && sed -n 1,80p services/corp/src/mcp/ladder.rs | head; grep -n "run" services/corp/src/store/cards.rs docs/portability.md Cargo.toml')).toEqual(['/repo/services/corp/src/mcp/ladder.rs', '/repo/services/corp/src/store/cards.rs']);
    expect(shellNamedPaths('cat /abs/x/app.ts ./ui/src/App.vue && cat ui/src/App.vue')).toEqual(['/abs/x/app.ts', './ui/src/App.vue', 'ui/src/App.vue']);
    expect(shellNamedPaths('cargo test -p app-corp && echo done.rs')).toEqual([]);
    expect(shellNamedPaths('')).toEqual([]);
  });

  it('a turn keeps what it looked at: the Read tool and the files a shell command names, one entry a call', () => {
    const use = (id: string, tool: string, input: Record<string, unknown>) => ({ role: 'assistant' as const, text: '', toolUses: [{ tool_use_id: id, tool, input }] });
    const skeleton = buildSkeleton(
      [
        { role: 'user', text: 'добавь импорт карточек в бандлы', toolUses: [] },
        use('a', 'Read', { file_path: '/repo/services/corp/src/store/cards.rs' }),
        use('b', 'Bash', { command: 'sed -n 1,60p services/corp/src/store/cards.rs services/corp/src/mcp/ladder.rs' }),
        use('c', 'Edit', { file_path: '/repo/services/corp/src/portability/allow.rs', old_string: 'a', new_string: 'b' }),
        { role: 'assistant', text: 'Готово.', toolUses: [] },
      ],
      '/repo',
    );
    expect(skeleton.turns[0]!.read).toEqual(['services/corp/src/store/cards.rs', 'services/corp/src/store/cards.rs', 'services/corp/src/mcp/ladder.rs']);
    expect(skeleton.turns[0]!.edited).toEqual(['services/corp/src/portability/allow.rs']);
  });

  it('outsideFiles: source files outside the area the part changed or read twice or more, changed first, then the most read', () => {
    const turns = [
      { edited: ['services/corp/src/portability/allow.rs', '/repo/services/corp/src/routes/cards.rs'], read: ['services/corp/src/store/cards.rs', 'services/corp/src/store/cards.rs', 'services/corp/src/store/cards.rs', 'services/corp/src/mcp/ladder.rs', 'services/corp/src/portability/copy.rs', 'services/corp/src/portability/copy.rs', 'docs/portability.md', 'docs/portability.md', '/elsewhere/x.rs', '/elsewhere/x.rs'] },
      { edited: [], read: ['services/corp/src/mcp/ladder.rs'] },
    ];
    const out = outsideFiles(areas[0]!, turns, ROOT, ROOT);
    expect(out).toEqual([
      { path: 'services/corp/src/routes/cards.rs', times: 0, changed: true },
      { path: 'services/corp/src/store/cards.rs', times: 3, changed: false },
      { path: 'services/corp/src/mcp/ladder.rs', times: 2, changed: false },
    ]);
    expect(outsideFiles(areas[0]!, turns, ROOT, ROOT, 1)).toHaveLength(1);
    expect(outsideFiles(areas[0]!, [{ edited: [] }], ROOT, ROOT)).toEqual([]);
    // Shown to the extraction beside the known entry points, without the ones already kept.
    const block = areasPromptBlock([{ slug: 'portability', title: 'Portability', entries: ['services/corp/src/mcp/ladder.rs'], outside: out }]);
    expect(block).toContain("Files outside portability's own paths that this part looked at or changed: services/corp/src/routes/cards.rs (changed), services/corp/src/store/cards.rs (read 3 times)");
    expect(block).not.toContain('ladder.rs (read');
    // With no place named by the model: the changed ones and those read three times or more, at most two.
    expect(entriesFromReads(out, 'Portability')).toEqual([
      { path: 'services/corp/src/routes/cards.rs', why: 'changed together with Portability though it is outside its paths' },
      { path: 'services/corp/src/store/cards.rs', why: 'read 3 times while Portability was changed' },
    ]);
    expect(entriesFromReads(out.slice(2), 'Portability')).toEqual([]);
  });

  it('parseAreaEntries takes an absolute path under the root relative to it', () => {
    const reply = JSON.stringify({ areaEntries: { ui: [{ path: '/repo/ui/server/routes.ts', why: 'the server renders the same list on a second path' }, { path: '/elsewhere/x.ts', why: 'a file outside the project is never kept' }] } });
    expect(parseAreaEntries(reply, ['ui'], clean, { cwd: ROOT, root: ROOT }).ui).toEqual([{ path: 'ui/server/routes.ts', why: 'the server renders the same list on a second path' }]);
    expect(parseAreaEntries(reply, ['ui'], clean)).toEqual({});
  });

  it('entry text, path, tags and recognition, apart from edges and state', () => {
    expect(AREA_ENTRY_TAG).toBe('area-entry');
    expect(entryText({ path: 'a/b.rs', why: 'the stand-in path' })).toBe('a/b.rs: the stand-in path');
    expect(entryPath('a/b.rs: the stand-in path: with a colon')).toBe('a/b.rs');
    expect(entryPath('a/b.rs')).toBe('a/b.rs');
    expect(areaEntryTags('ui')).toEqual(['role-ui', 'area-entry', 'auto']);
    expect(isAreaEntry({ tags: ['role-ui', 'area-entry'] }, 'ui')).toBe(true);
    expect(isAreaEntry({ tags: ['role-ui', 'area-entry'] }, 'portability')).toBe(false);
    expect(isAreaEntry({ tags: ['role-ui', 'area-edges'] })).toBe(false);
    expect(isAreaEdges({ tags: ['role-ui', 'area-entry'] })).toBe(false);
    expect(isAreaState({ tags: ['role-ui', 'area-entry'] })).toBe(false);
  });

  it('area state tags and recognition', () => {
    expect(areaStateTags('ui')).toEqual(['role-ui', 'area-state', 'auto']);
    expect(isAreaState({ tags: ['role-ui', 'area-state'] }, 'ui')).toBe(true);
    expect(isAreaState({ tags: ['role-ui', 'area-state'] }, 'portability')).toBe(false);
    expect(isAreaState({ tags: ['role-ui', 'area-state'] })).toBe(true);
    expect(isAreaState({ tags: ['role-ui', 'auto'] })).toBe(false);
  });
});

describe('area: the consult', () => {
  it('pathsInText finds paths and code files, not URLs or dates', () => {
    expect(pathsInText('Fix hooks/lib/area.ts and /repo/ui/server, see https://example.com/a/b and area.rs, on 12/06.')).toEqual([
      'hooks/lib/area.ts',
      '/repo/ui/server',
      'area.rs',
    ]);
    expect(pathsInText('just words here, e.g. this')).toEqual([]);
  });

  it('consultFiles: message paths first, then edited newest first, absolute, at most 20', () => {
    expect(consultFiles('look at ui/src/App.vue', ['a.ts', 'ui/src/App.vue', 'b.ts'], '/repo')).toEqual(['ui/src/App.vue', '/repo/b.ts', '/repo/ui/src/App.vue', '/repo/a.ts']);
    const many = Array.from({ length: 30 }, (_, i) => `f${i}.ts`);
    expect(consultFiles('', many, '/repo')).toHaveLength(20);
    expect(consultFiles('', many, '/repo')[0]).toBe('/repo/f29.ts');
    expect(consultFiles('nothing here', [], '/repo')).toEqual([]);
  });

  it('areaQuestion and pickedArea: kept at confidence 0.6, none drops', () => {
    const q = areaQuestion(areas);
    expect(q.area?.type).toBe('choice');
    expect(Object.keys(q.area!.criteria)).toEqual(['portability', 'ui', 'none']);
    const ans = (choice: string, confidence: number) => ({ area: { choice, confidence, probabilities: { [choice]: confidence } } });
    expect(pickedArea(ans('ui', 0.7), areas)).toEqual(['ui']);
    expect(pickedArea(ans('ui', 0.5), areas)).toEqual([]);
    expect(pickedArea(ans('none', 0.9), areas)).toEqual([]);
    expect(pickedArea(ans('ghost', 0.9), areas)).toEqual([]);
    expect(pickedArea({}, areas)).toEqual([]);
  });
});
