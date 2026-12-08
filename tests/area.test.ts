import { describe, expect, it } from 'vitest';
import {
  AREA_EDGES_TAG,
  AREA_RULES,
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
