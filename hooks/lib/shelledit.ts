// Claim check, edits made through the shell: a `git merge` (cherry-pick, rebase, pull, apply, am) changes
// the tree as much as an Edit does, and so do `sed -i`, `perl -i` and a python script that writes a file.
// A claim made after one ("все 480 тестов прошли" right after a merge) needs a check run after it.
// Edits of doc and scratch files (`.md`, `.json`, `/memory/`, `/scratchpad/`, ...) arm no claim.
// Pure: no engine, no I/O; paths are judged by their text only (a relative path joins the first `cd`).

const MAX_TEXT = 200_000;

/** Paths that hold notes, not code: an edit there arms no claim. */
const DOC_PATH = /\.(?:md|txt|json|toml|ya?ml)$|\/(?:memory|scratchpad|briefs?|docs)\/|\/data\/agent\//i;

/** Whether a path is a doc, note or scratch file (`.md`, `.json`, `/memory/`, `/scratchpad/`, ...). */
export function isDocPath(path: unknown): boolean {
  return typeof path === 'string' && path !== '' && DOC_PATH.test(path);
}

const GIT_EDIT = /\bgit\s+(?:-C\s+\S+\s+)?(?:merge|cherry-pick|rebase|pull|apply|am)(?=\s|$)(?![^\n;&|]*\s--(?:abort|check|quit|stat)\b)/;
const WORKTREE_ADD = /\bgit\s+(?:-C\s+\S+\s+)?worktree\s+add\b/;
const IN_PLACE = /^(?:sed|perl)\s+(?:-\S*\s+)*?-[a-zA-Z]*i/;
const PYTHON = /\bpython3?\b/;
const PY_WRITE = /write_text\(|write_bytes\(|\.write\(|open\([^)\n]*['"][wa]b?\+?['"]|\bos\.replace\(|\bshutil\.(?:copy|move)/;
/** A short quoted literal, and the ones of them that look like a file path: `'hooks/a.ts'`, `"/x/notes.md"`. */
const LITERAL = /['"]([^'"\s]{1,300})['"]/g;
const FILE_LIKE = /\.[A-Za-z][A-Za-z0-9]{0,5}$/;
const QUOTED = /'[^'\n]*'|"(?:[^"\\\n]|\\.)*"/g;
const ASSIGN = /(?:^|[\s;&])([A-Za-z_]\w*)=([^\s;&|'"]+)/g;

type Where = { vars: Map<string, string>; dir: string };

/** Shell variables set in the command (`S=/x/scratchpad;`) and the first `cd` directory, for relative paths. */
function whereOf(text: string): Where {
  const vars = new Map<string, string>();
  for (const m of text.matchAll(ASSIGN)) if (m[1] !== undefined && m[2] !== undefined) vars.set(m[1], m[2]);
  const cd = /(?:^|[\s;&(])cd\s+([^\s;&|]+)/.exec(text)?.[1] ?? '';
  return { vars, dir: expand(cd, vars) };
}

function expand(word: string, vars: Map<string, string>): string {
  return word.replace(/\$\{?(\w+)\}?/g, (all, name: string) => vars.get(name) ?? all);
}

/** Whether any of the paths (or, with none known, the edit itself) touches code. */
function touchesCode(paths: readonly string[], where: Where): boolean {
  if (paths.length === 0) return true;
  return paths.some((raw) => {
    const path = expand(raw, where.vars);
    const full = path.startsWith('/') || path.startsWith('~') || where.dir === '' ? path : `${where.dir}/${path}`;
    return !isDocPath(full);
  });
}

/** `sed -i` / `perl -i` segments (quotes taken out first) whose file arguments include code. */
function inPlaceEditsCode(text: string, where: Where): boolean {
  const bare = text.replace(QUOTED, ' Q ');
  for (const segment of bare.split(/&&|\|\||;|\||\n/)) {
    const words = segment.replace(/^[\s({]+/, '').split(/\s+/).filter((word) => word !== '');
    if (!IN_PLACE.test(words.join(' '))) continue;
    const files = words.slice(1).filter((word) => !word.startsWith('-') && /[./]/.test(word));
    if (touchesCode(files, where)) return true;
  }
  return false;
}

/** A python run that writes a file, with the file literals of its script naming at least one code file. */
function pythonEditsCode(text: string, where: Where): boolean {
  const at = text.search(PYTHON);
  if (at < 0) return false;
  const script = text.slice(at);
  if (!PY_WRITE.test(script)) return false;
  const paths = [...script.matchAll(LITERAL)].map((m) => m[1] ?? '').filter((path) => FILE_LIKE.test(path));
  return touchesCode(paths, where);
}

/** Whether a shell command changes code: git merge/cherry-pick/rebase/pull/apply/am, sed -i, perl -i, a python write. */
export function isShellEdit(command: string): boolean {
  if (typeof command !== 'string' || command === '') return false;
  const text = command.length > MAX_TEXT ? command.slice(0, MAX_TEXT) : command;
  // A merge into a worktree made in the same command sets up a coder's copy; the checked tree is untouched.
  if (GIT_EDIT.test(text) && !WORKTREE_ADD.test(text)) return true;
  const where = whereOf(text);
  return inPlaceEditsCode(text, where) || pythonEditsCode(text, where);
}

const REDIRECT_TO = /(?:^|[^<>&0-9])>>?\s*([\w~./-]+)/g;
/** Most paths one command gives. */
const MAX_PATHS = 20;

/**
 * The files a shell command writes, as far as its text names them: the file arguments of `sed -i` /
 * `perl -i`, the file literals of a python script that writes, and the targets of `>` / `>>`. A
 * relative path joins the first `cd`. Used to know which files a turn changed when the agent edits
 * through the shell (it does so in bypass mode), not to judge a claim.
 */
export function shellEditPaths(command: string): string[] {
  if (typeof command !== 'string' || command === '') return [];
  const text = command.length > MAX_TEXT ? command.slice(0, MAX_TEXT) : command;
  const where = whereOf(text);
  const out: string[] = [];
  const add = (raw: string): void => {
    const path = expand(raw, where.vars);
    const full = path.startsWith('/') || path.startsWith('~') || where.dir === '' ? path : `${where.dir}/${path}`;
    if (full && !full.includes('$') && !out.includes(full) && out.length < MAX_PATHS) out.push(full);
  };
  const bare = text.replace(QUOTED, ' Q ');
  for (const segment of bare.split(/&&|\|\||;|\||\n/)) {
    const words = segment.replace(/^[\s({]+/, '').split(/\s+/).filter((word) => word !== '');
    if (!IN_PLACE.test(words.join(' '))) continue;
    for (const word of words.slice(1)) if (!word.startsWith('-') && /[./]/.test(word) && word !== 'Q') add(word);
  }
  const at = text.search(PYTHON);
  if (at >= 0) {
    const script = text.slice(at);
    if (PY_WRITE.test(script)) for (const m of script.matchAll(LITERAL)) if (m[1] && FILE_LIKE.test(m[1])) add(m[1]);
  }
  for (const m of bare.matchAll(REDIRECT_TO)) if (m[1] && m[1] !== '/dev/null' && FILE_LIKE.test(m[1])) add(m[1]);
  return out;
}

/** A source file path with at least one folder: `services/corp/src/mcp/ladder.rs`, `/abs/x/app.ts`. */
const SOURCE_PATH = /(?<![\w@~./-])(?:\.{1,2}\/|~\/|\/)?(?:[\w@.-]+\/)+[\w@.-]+\.(?:[cm]?[jt]sx?|rs|py|go|rb|java|kt|swift|c|cc|cpp|h|hpp|cs|php|vue|svelte|sql|sh)(?![\w.-]|\/)/g;
/** Most paths one command gives as read. */
const MAX_NAMED = 40;

/**
 * The source files a shell command names (`cat`, `sed -n`, `grep` over files, a script that opens
 * them): what an agent that reads through the shell looked at, as far as the command's text says.
 * A relative path joins the first `cd`. Only paths with a folder and a source extension: a bare
 * word or a doc is not counted.
 */
export function shellNamedPaths(command: string): string[] {
  if (typeof command !== 'string' || command === '') return [];
  const text = command.length > MAX_TEXT ? command.slice(0, MAX_TEXT) : command;
  const where = whereOf(text);
  const out: string[] = [];
  for (const m of text.matchAll(SOURCE_PATH)) {
    const path = expand(m[0], where.vars);
    const full = path.startsWith('/') || path.startsWith('~') || where.dir === '' ? path : `${where.dir}/${path}`;
    if (full.includes('$') || out.includes(full)) continue;
    out.push(full);
    if (out.length >= MAX_NAMED) break;
  }
  return out;
}

