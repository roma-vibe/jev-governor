/**
 * Area knowledge (Corpags roles that own paths of the project): which areas a set of files touches,
 * what the extraction model is told and asked about them, the area-state notes it gives back, the
 * files and areas a consult names. Pure parts only; register.ts holds the calls.
 */

import type { ChoiceQuestion, JevAnswer } from './jev.ts';
import { choice } from './jev.ts';
import { textOverlap } from './corpturn.ts';

export type Area = { slug: string; title: string; tag: string; paths: string[] };
/** `GET /api/corp/areas?cwd=` of the Corpags service. */
export type Areas = { corp?: string; memory?: string; root?: string; areas: Area[] };

/** How long one answer of the service holds for a session. */
export const AREAS_TTL_MS = 10 * 60_000;
/** The tag of a role's facts and of an area's state note. */
export const AREA_STATE_TAG = 'area-state';
export const roleTag = (slug: string): string => `role-${slug}`;
/** Longest an area's state note may be. */
export const MAX_AREA_STATE_CHARS = 300;
/** The tag of an area's edge facts (one check per fact): what to check at the edges when the area changes next. */
export const AREA_EDGES_TAG = 'area-edges';
/**
 * Most edges an area keeps (the service's area card prints as many), most one extraction may add,
 * the longest one edge may be, the longest one reply's list may be. The list only grows: an
 * extraction adds new edges and never rewords, merges or drops a kept one (a model asked for the
 * whole list each time lost edges that the next session then missed).
 */
export const MAX_AREA_EDGES = 10;
export const MAX_NEW_AREA_EDGES = 3;
/** From this share of common words on, a new edge says what a kept one says (a rewording, a part of it, two kept ones joined). */
export const SAME_EDGE_OVERLAP = 0.8;
export const MAX_AREA_EDGE_CHARS = 140;
export const MAX_AREA_EDGES_TEXT = 700;
/** Shorter items say nothing worth checking. */
const MIN_AREA_EDGE_CHARS = 12;
const EDGES_JOIN = '; ';
/** How many files a consult names. */
export const CONSULT_FILES = 20;
/** Jev's confidence an area is kept with. */
export const AREA_PICK_AT = 0.6;
const NONE = 'none';

const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** The service's answer; undefined when it is not one. */
export function parseAreas(text: string): Areas | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!data || typeof data !== 'object' || !Array.isArray((data as { areas?: unknown }).areas)) return undefined;
  const d = data as Record<string, unknown>;
  const areas: Area[] = [];
  for (const raw of d.areas as unknown[]) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const slug = typeof r.slug === 'string' ? r.slug.trim() : '';
    const paths = Array.isArray(r.paths) ? r.paths.filter((p): p is string => typeof p === 'string' && p.trim() !== '').map((p) => p.trim()) : [];
    if (!SLUG.test(slug) || paths.length === 0 || areas.some((a) => a.slug === slug)) continue;
    const title = typeof r.title === 'string' && r.title.trim() ? r.title.trim() : slug;
    areas.push({ slug, title, tag: typeof r.tag === 'string' && r.tag ? r.tag : roleTag(slug), paths });
  }
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  const out: Areas = { areas };
  if (str(d.corp)) out.corp = str(d.corp);
  if (str(d.memory)) out.memory = str(d.memory);
  if (str(d.root)) out.root = str(d.root)!.replace(/\/+$/, '') || '/';
  return out;
}

/** Whether a cached answer still holds for this session and folder. */
export function areasFresh(cache: { at: number; key: string } | undefined, key: string, now: number): boolean {
  return cache !== undefined && cache.key === key && now - cache.at < AREAS_TTL_MS;
}

/** `a/./b/../c` → `a/c`, keeping a leading `/`. */
function normalize(path: string): string {
  const abs = path.startsWith('/');
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return `${abs ? '/' : ''}${out.join('/')}`;
}

/** A file (absolute, or relative to `cwd`) relative to the project's root; undefined when outside it. */
export function underRoot(file: string, cwd: string, root: string): string | undefined {
  const abs = normalize(file.startsWith('/') ? file : `${cwd}/${file}`);
  const base = normalize(root);
  if (base === '/') return abs.slice(1) || undefined;
  return abs.startsWith(`${base}/`) ? abs.slice(base.length + 1) : undefined;
}

const globCache = new Map<string, RegExp>();

/**
 * A glob of a role's `paths` as a regex over a project-relative path: `**` any depth, `*` and `?`
 * within one segment; a pattern with no wildcard also matches everything under it (a folder).
 */
export function globRegex(glob: string): RegExp {
  const hit = globCache.get(glob);
  if (hit) return hit;
  const g = glob.replace(/^\.?\/+/, '').replace(/\/+$/, '');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!;
    if (c === '*' && g[i + 1] === '*') {
      i++;
      if (g[i + 1] === '/') {
        i++;
        re += '(?:.*/)?';
      } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  const out = new RegExp(/[*?]/.test(g) ? `^${re}$` : `^${re}(?:/.*)?$`);
  globCache.set(glob, out);
  return out;
}

export function inArea(area: Pick<Area, 'paths'>, rel: string): boolean {
  return area.paths.some((p) => globRegex(p).test(rel));
}

/** The areas the files touch, most files first (ties: the service's order). */
export function touchedAreas(areas: readonly Area[], files: readonly string[], cwd: string, root: string): Area[] {
  const rels = [...new Set(files.map((f) => underRoot(f, cwd, root)).filter((r): r is string => r !== undefined))];
  return areas
    .map((area, i) => ({ area, i, n: rels.filter((r) => inArea(area, r)).length }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .map((x) => x.area);
}

/** What the extraction prompt says about the touched areas, each with the edges known for it (its edges note's text). */
export function areasPromptBlock(areas: readonly (Pick<Area, 'slug' | 'title'> & { edges?: string })[]): string {
  const list = areas.map((a) => `- ${a.slug}: ${a.title}`).join('\n');
  const edges = areas
    .map((a) => {
      const known = a.edges?.trim() ?? '';
      const full = edgeItems(known).length >= MAX_AREA_EDGES ? ' (the list is full: give no new edge for this area)' : '';
      return `Edges known for ${a.slug}: ${known || 'none'}${full}`;
    })
    .join('\n');
  return `Areas of the code this part touched (slug: title):\n${list}\n\n${edges}`;
}

/** The extraction system prompt's extra rules when areas are touched. */
export const AREA_RULES = `Areas (this changes the answer's shape: with touched areas the JSON is {"facts":[...],"session":"...","areaState":{...}} and, when it applies, "areaEdges"): the project's code is split into areas, each kept by a role. When the conversation part names touched areas, a project fact that belongs to one of them gets "area":"<slug>" (only a slug from the list; leave it out when the fact is not about one area). Also give "areaState": {"<slug>":"..."} for each touched area: one or two sentences, at most ${MAX_AREA_STATE_CHARS} characters, in English, saying what is done there, what is open and what to watch, as things stand at the end of the part. Area state is the one place, beside "session", where progress belongs; never put secrets in it. Also give "areaEdges": {"<slug>":["...", ...]} ONLY for an area where this part showed a new edge worth checking next time the area changes (a bug found, a review or judge remark, a failing test, an owner correction, an invariant that was easy to miss): ONLY the new edges, at most ${MAX_NEW_AREA_EDGES}. The edges listed under "Edges known" are kept as they are: never repeat, reword, split, merge or drop one of them, and give nothing that one of them already says. Each new edge is a short imperative check of at most ${MAX_AREA_EDGE_CHARS} characters in English (e.g. "a round trip keeps counters such as uses"), general enough to help the next change in the area, not a note about this one diff. Never invent one; leave the area out when nothing new was learned; never put secrets in them.`;

/** The area a candidate names, when it is one of the touched ones. */
export function candidateArea(raw: unknown, slugs: readonly string[]): string | undefined {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return s && slugs.includes(s) ? s : undefined;
}

/** The model's `areaState`, for touched slugs only, made clean (secrets replaced) and cut to length. */
export function parseAreaState(reply: string, slugs: readonly string[], clean: (text: string) => string): Record<string, string> {
  const start = reply.indexOf('{');
  const end = reply.lastIndexOf('}');
  if (start < 0 || end <= start) return {};
  let data: unknown;
  try {
    data = JSON.parse(reply.slice(start, end + 1));
  } catch {
    return {};
  }
  const raw = (data as { areaState?: unknown })?.areaState;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [slug, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!slugs.includes(slug) || typeof value !== 'string') continue;
    let text = clean(value.replace(/\s+/g, ' ').trim());
    if (text.length < 20) continue;
    if (text.length > MAX_AREA_STATE_CHARS) text = `${text.slice(0, MAX_AREA_STATE_CHARS - 1).replace(/\s+\S*$/, '')}…`;
    out[slug] = text;
  }
  return out;
}

/** One edge as kept: whitespace collapsed, cut to length; undefined when too short to say anything. */
function edgeItem(raw: string, clean: (text: string) => string): string | undefined {
  // A `;` inside an item becomes a comma: `; ` is what joins the items of a list.
  let text = clean(raw.replace(/\s+/g, ' ').trim()).replace(/[;\s]+$/, '').replace(/\s*;\s*/g, ', ');
  if (text.length < MIN_AREA_EDGE_CHARS) return undefined;
  if (text.length > MAX_AREA_EDGE_CHARS) text = `${text.slice(0, MAX_AREA_EDGE_CHARS - 1).replace(/\s+\S*$/, '')}…`;
  return text;
}

/**
 * The model's `areaEdges`: for touched slugs only, a list of strings each made clean, trimmed and
 * cut, short ones dropped, repeats (any case) dropped, at most `MAX_NEW_AREA_EDGES` (the new edges
 * of one extraction), joined by "; " and capped at `MAX_AREA_EDGES_TEXT`. A slug whose list comes
 * out empty gets nothing.
 */
export function parseAreaEdges(reply: string, slugs: readonly string[], clean: (text: string) => string): Record<string, string> {
  const start = reply.indexOf('{');
  const end = reply.lastIndexOf('}');
  if (start < 0 || end <= start) return {};
  let data: unknown;
  try {
    data = JSON.parse(reply.slice(start, end + 1));
  } catch {
    return {};
  }
  const raw = (data as { areaEdges?: unknown })?.areaEdges;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [slug, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!slugs.includes(slug) || !Array.isArray(value)) continue;
    const items: string[] = [];
    for (const v of value) {
      if (typeof v !== 'string') continue;
      const item = edgeItem(v, clean);
      if (!item || items.some((i) => i.toLowerCase() === item.toLowerCase())) continue;
      // The whole note stays under its cap: an item that would pass it is left out.
      if ([...items, item].join(EDGES_JOIN).length > MAX_AREA_EDGES_TEXT) continue;
      items.push(item);
      if (items.length >= MAX_NEW_AREA_EDGES) break;
    }
    if (items.length > 0) out[slug] = items.join(EDGES_JOIN);
  }
  return out;
}

/** The items of an edges list as `parseAreaEdges` joins them. */
export function edgeItems(text: string): string[] {
  return text.split(EDGES_JOIN).map((i) => i.trim()).filter((i) => i !== '');
}

/** Whether two edges say the same check: equal case and spacing aside, or nearly all the words of the shorter one are in the other. */
function sameEdge(a: string, b: string): boolean {
  const norm = (t: string): string => t.toLowerCase().replace(/\s+/g, ' ').trim();
  return norm(a) === norm(b) || textOverlap(a, b) >= SAME_EDGE_OVERLAP;
}

/**
 * The edges an extraction adds to an area's kept ones (one fact an edge; an old fact may hold a
 * joined list): the offered ones that no kept edge and no earlier offered one already says, while
 * the area has room (`cap` facts). Nothing kept is ever changed or retired here: the list only grows,
 * and a full one takes no more until the owner prunes it.
 */
export function edgesToAdd(current: readonly { text: string }[], next: readonly string[], cap: number = MAX_AREA_EDGES): string[] {
  const held = current.flatMap((f) => edgeItems(f.text));
  const out: string[] = [];
  for (const item of next) {
    if (current.length + out.length >= cap) break;
    if ([...held, ...out].some((h) => sameEdge(h, item))) continue;
    out.push(item);
  }
  return out;
}

/** Whether a new edges text says something other than the area's current one (case and spacing aside). */
export function edgesChanged(current: string | undefined, next: string): boolean {
  const norm = (t: string): string => t.toLowerCase().replace(/\s+/g, ' ').replace(/\s*;\s*/g, ';').trim();
  return current === undefined || norm(current) !== norm(next);
}

/** The tags of an area's edges note. */
export function areaEdgesTags(slug: string): string[] {
  return [roleTag(slug), AREA_EDGES_TAG, 'auto'];
}

/** Whether a stored fact is the edges note of `slug` (any slug when left out). */
export function isAreaEdges(fact: { tags: readonly string[] }, slug?: string): boolean {
  return fact.tags.includes(AREA_EDGES_TAG) && (slug === undefined || fact.tags.includes(roleTag(slug)));
}

/** The tags of an area's state note. */
export function areaStateTags(slug: string): string[] {
  return [roleTag(slug), AREA_STATE_TAG, 'auto'];
}

/** Whether a stored fact is the state note of `slug` (any slug when left out). */
export function isAreaState(fact: { tags: readonly string[] }, slug?: string): boolean {
  return fact.tags.includes(AREA_STATE_TAG) && (slug === undefined || fact.tags.includes(roleTag(slug)));
}

const CODE_EXT = /\.(?:[cm]?[jt]sx?|rs|py|go|rb|java|kt|swift|c|cc|cpp|h|hpp|cs|php|vue|svelte|css|scss|html|md|json|toml|ya?ml|sql|sh|lock)$/i;

/** Path-like tokens of a message: `a/b/c.ts`, `/abs/dir`, `area.ts`; not URLs. */
export function pathsInText(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?<![\w:/.-])(?:\.{0,2}\/)?[\w@~.-]+(?:\/[\w@.-]+)*\/?/g)) {
    const token = m[0].replace(/[.,;:]+$/, '');
    const next = text.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 3);
    if (next.startsWith('://')) continue;
    const pathy = (token.includes('/') && /[A-Za-z]/.test(token) && token.replace(/\//g, '').length >= 2) || CODE_EXT.test(token);
    if (pathy && !/^\d+(?:\/\d+)+$/.test(token) && !out.includes(token)) out.push(token);
  }
  return out;
}

/**
 * A consult's `files`: the paths the owner's message names, then the files edited in this chat
 * (newest first, made absolute from `cwd`), at most `CONSULT_FILES`.
 */
export function consultFiles(message: string, edited: readonly string[], cwd: string): string[] {
  const abs = (p: string): string => (p.startsWith('/') || !cwd ? p : `${cwd.replace(/\/+$/, '')}/${p}`);
  const out: string[] = [];
  for (const p of [...pathsInText(message), ...[...edited].reverse().map(abs)]) {
    if (!out.includes(p)) out.push(p);
    if (out.length >= CONSULT_FILES) break;
  }
  return out;
}

/** The Jev question that picks the area a task is about (or none). */
export function areaQuestion(areas: readonly Pick<Area, 'slug' | 'title'>[]): Record<string, ChoiceQuestion> {
  const criteria: Record<string, string> = {};
  for (const a of areas) criteria[a.slug] = `the task is about ${a.title}`;
  criteria[NONE] = 'the task is about none of these areas, or it cannot be told';
  return { area: { type: 'choice', instructions: "Which area of the project's code is the developer's task about?", criteria } };
}

/** The area Jev picked, when it is one and Jev is sure enough. */
export function pickedArea(answers: Record<string, JevAnswer>, areas: readonly Pick<Area, 'slug'>[], at = AREA_PICK_AT): string[] {
  const c = choice(answers, 'area');
  if (!c || c.choice === NONE || c.confidence < at || !areas.some((a) => a.slug === c.choice)) return [];
  return [c.choice];
}
