// What the context added by hooks costs: a Markdown report over Claude Code's transcripts.
//
//   node scripts/inject-report.ts [--since YYYY-MM-DD] [--project <substring>] [--projects DIR] [--help]
//
// Read only: reads ~/.claude/projects/*/<session>.jsonl and <session>/subagents/*.jsonl, prints
// to stdout. The parsing is in hooks/lib/injectstats.ts. Node runs the TypeScript directly.

import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

import { aggregate, createParser, renderReport, type Parsed, type Session } from '../hooks/lib/injectstats.ts';

const USAGE = `node scripts/inject-report.ts [--since YYYY-MM-DD] [--project <substring>] [--projects DIR]

Cost of the context that hooks add to prompts and tool results, by kind. Read only.
  --since DATE      only events from this local date on (default: all transcripts)
  --project TEXT    only transcripts whose folder or working directory contains TEXT (case-insensitive)
  --projects DIR    Claude Code transcripts (default ~/.claude/projects)
`;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  const v = process.argv[i + 1];
  return i > 0 && v !== undefined && !v.startsWith('--') ? v : undefined;
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write(USAGE);
  process.exit(0);
}

/** `YYYY-MM-DD` as local midnight; NaN for anything else (2026-02-30 included). */
function parseDay(text: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return Number.NaN;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d);
  return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d ? date.getTime() : Number.NaN;
}

const sinceText = arg('since');
if (process.argv.includes('--since') && sinceText === undefined) {
  process.stderr.write('inject-report: --since needs a date YYYY-MM-DD\n');
  process.exit(2);
}
const sinceMs = sinceText === undefined ? undefined : parseDay(sinceText);
if (sinceMs !== undefined && !Number.isFinite(sinceMs)) {
  process.stderr.write(`inject-report: --since expects YYYY-MM-DD, got "${sinceText}"\n`);
  process.exit(2);
}
const projectFilter = arg('project')?.toLowerCase();
const root = path.resolve(arg('projects') ?? path.join(os.homedir(), '.claude', 'projects'));

async function parseFile(file: string, subagent: boolean): Promise<Parsed> {
  const parser = createParser({ subagent, ...(sinceMs === undefined ? {} : { sinceMs }) });
  const rl = readline.createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) parser.push(line);
  return parser.finish();
}

async function mtimeOk(file: string): Promise<boolean> {
  const stat = await fs.stat(file).catch(() => undefined);
  return stat !== undefined && (sinceMs === undefined || stat.mtimeMs >= sinceMs);
}

async function listDir(dir: string): Promise<string[]> {
  return fs.readdir(dir).catch(() => []);
}

const sessions: Session[] = [];
for (const dir of await listDir(root)) {
  const dirPath = path.join(root, dir);
  for (const name of await listDir(dirPath)) {
    if (!/^[0-9a-f-]{36}\.jsonl$/.test(name)) continue;
    const id = name.slice(0, -6);
    const files: { file: string; subagent: boolean; id: string }[] = [{ file: path.join(dirPath, name), subagent: false, id }];
    const subDir = path.join(dirPath, id, 'subagents');
    for (const sub of await listDir(subDir)) if (sub.endsWith('.jsonl')) files.push({ file: path.join(subDir, sub), subagent: true, id: `${id}/${sub.slice(0, -6)}` });
    for (const f of files) {
      if (!(await mtimeOk(f.file))) continue;
      const parsed = await parseFile(f.file, f.subagent);
      const project = path.basename(parsed.cwd ?? dir);
      if (projectFilter !== undefined && !`${dir} ${parsed.cwd ?? ''}`.toLowerCase().includes(projectFilter)) continue;
      if (parsed.steps.length === 0 && parsed.insertions.length === 0) continue;
      sessions.push({ id: f.id, project, subagent: f.subagent, parsed });
    }
  }
}

process.stdout.write(renderReport(aggregate(sessions), { ...(sinceText === undefined ? {} : { since: sinceText }), ...(projectFilter === undefined ? {} : { project: projectFilter }) }));
