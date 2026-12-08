// The critic (`critic.*`): before a plan or any work on a new project or idea, a big task or a strong
// turn, the owner's idea is critiqued by a separate critic subagent (fresh context) and the owner
// decides; a usual task inside a project is left alone. The owner can summon the critic on any task
// («спроси критика», "ask the critic") or skip it («без критика», "no critic"). Until he decides, the
// main chat's plan, edits and work agents are held (`critic.gate`). Pure: Jev is asked through the
// function given in, no engine, no I/O, no clock; register.ts keeps the state in the store and wires.
//
// Why: the critique used to be one sentence in a Corpags brief: not classified, not enforced, and the
// owner never saw it. The owner's decisions (fixed): a separate subagent with a fresh context, a hard
// gate until he answers, Jev decides whether the critic is needed.

import type { JevAnswer, JevChoice, JevQuestions } from './jev.ts';
import { choice } from './jev.ts';
import { isShellEdit } from './shelledit.ts';
import { isLightMessage, ownerPart } from './taskturn.ts';
import { textOverlap } from './corpturn.ts';

/**
 * Share of common words from which a big task counts as the continuation of the idea the owner
 * already decided on. Stricter than the corporations' topic test (0.25): a new idea that shares a
 * few words with the last one must still reach the critic.
 */
export const SAME_TASK_OVERLAP = 0.5;

export type CriticWhy = 'new_project' | 'big_task' | 'pivot' | 'asked';

/** `critic` in the config. */
export type CriticConfig = { enabled: boolean; at: number; gate: boolean; model: string };

/** The critic in one chat, kept in the store (`critic-state:<session>`) so a resumed process keeps the gate. */
export type CriticState = {
  session: string;
  /** A critique was asked for and the owner has not decided yet: the gate holds. */
  pending: boolean;
  why: CriticWhy;
  /** The owner's text the critique is about (cut). */
  task: string;
  /** When the critique was asked for (ms). */
  since: number;
  /** The critic subagent of this pending period has run (an allowed `[critic]` Agent call completed). */
  criticRan: boolean;
  /** The last critiqued task (cut), for the continuation test. */
  lastTask: string;
  /** The last critiqued task's gate was released by the owner's decision (not by a skip or a switch). */
  decided: boolean;
  /** A denial of this pending period went to the journal (one entry per period, not per call). */
  denyLogged: boolean;
};

const TASK_MAX = 1_500;
/** The message as Jev sees it. */
const JEV_TEXT_MAX = 2_000;

export const newCriticState = (session = ''): CriticState => ({
  session,
  pending: false,
  why: 'asked',
  task: '',
  since: 0,
  criticRan: false,
  lastTask: '',
  decided: false,
  denyLogged: false,
});

const WHYS: readonly CriticWhy[] = ['new_project', 'big_task', 'pivot', 'asked'];

/** Reads what the store kept for a chat. */
export function readCriticState(raw: unknown, session: string): CriticState {
  const s = newCriticState(session);
  if (!raw || typeof raw !== 'object') return s;
  const r = raw as Record<string, unknown>;
  if (r.pending === true) s.pending = true;
  if (typeof r.why === 'string' && (WHYS as readonly string[]).includes(r.why)) s.why = r.why as CriticWhy;
  if (typeof r.task === 'string') s.task = r.task.slice(0, TASK_MAX);
  if (typeof r.since === 'number' && Number.isFinite(r.since)) s.since = r.since;
  if (r.criticRan === true) s.criticRan = true;
  if (typeof r.lastTask === 'string') s.lastTask = r.lastTask.slice(0, TASK_MAX);
  if (r.decided === true) s.decided = true;
  if (r.denyLogged === true) s.denyLogged = true;
  return s;
}

/** What goes to the store. */
export function criticRecord(s: CriticState): Omit<CriticState, 'session'> {
  const { session: _session, ...rest } = s;
  return rest;
}

// ------------------------------------------------------------- phrases --

/** The owner skips the critic: «без критика», «не надо критика», "skip the critic", "no critic". */
const SKIP = [
  /(?<![\p{L}\p{N}])без\s+критика(?![\p{L}])/iu,
  /(?<![\p{L}\p{N}])не\s+(?:надо|нужно|нужен|зови|вызывай|спрашивай)\s+(?:тут\s+|здесь\s+)?критика?(?![\p{L}])/iu,
  /\bskip\s+(?:the\s+)?critic\b/i,
  /\bno\s+critic\b/i,
  /\bwithout\s+(?:the\s+|a\s+)?critic\b/i,
  /\bdon'?t\s+(?:call|ask|summon|run)\s+(?:the\s+)?critic\b/i,
];

/**
 * The owner summons the critic. Imperatives and fixed turns only, so that a bare mention in a sentence
 * about something else ("критик нашёл баг в парсере", "the critic module is slow") does not fire.
 */
const SUMMON = [
  /(?<![\p{L}\p{N}])(?:уточни|спроси|позови|вызови|зови|подключи|запусти|включи|привлеки|покажи)(?:те)?\s+(?:это\s+|идею\s+|план\s+)?(?:у\s+|для\s+)?критик(?:а|у)(?![\p{L}])/iu,
  /(?<![\p{L}\p{N}])(?:что|как)\s+(?:скажет|думает|ответит|считает|видит)\s+критик(?![\p{L}])/iu,
  /(?<![\p{L}\p{N}])мнени[еяю]\s+критика(?![\p{L}])/iu,
  /(?<![\p{L}\p{N}])(?:пусть|дай(?:те)?)\s+критик(?:у)?\s+(?:посмотрит|оценит|проверит|скажет|разберёт|разберет|глянет|взглянет|посмотреть|оценить|проверить|разобрать|глянуть)/iu,
  /(?<![\p{L}\p{N}])нуж(?:ен|но\s+мнение)\s+критика?(?![\p{L}])/iu,
  /(?<![\p{L}\p{N}])(?:прогони|пропусти)(?:те)?\s+(?:это\s+|идею\s+|план\s+)?через\s+критика(?![\p{L}])/iu,
  /\bask\s+(?:the\s+)?critic\b/i,
  /\b(?:call|summon|run|bring\s+in|get|use)\s+(?:the|a)\s+critic\b/i,
  /\bcritic'?s\s+(?:view|opinion|take|verdict|review)\b/i,
  /\bwhat\s+(?:would|does|will|do)\s+(?:the\s+)?critic\s+(?:say|think)\b/i,
  /\blet\s+the\s+critic\s+(?:look|check|review|weigh)\b/i,
];

export function isSkipPhrase(text: string): boolean {
  return SKIP.some((re) => re.test(text));
}

export function isSummonPhrase(text: string): boolean {
  return SUMMON.some((re) => re.test(text));
}

/** The message is only the summon (no idea of its own): the critique is about the task under discussion. */
export function summonOnly(text: string): boolean {
  let rest = text;
  for (const re of SUMMON) rest = rest.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`), ' ');
  const words = rest
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3 && !FILLER.has(w));
  return words.length <= 2;
}

const FILLER = new Set(['пожалуйста', 'плз', 'давай', 'сначала', 'тоже', 'ещё', 'еще', 'это', 'эту', 'этот', 'про', 'please', 'first', 'too', 'also', 'this', 'that', 'now', 'here', 'about']);

// ------------------------------------------------------- Jev questions --

export const TASK_QUESTION = 'critic_kind';
export const REPLY_QUESTION = 'critic_reply';

/** Whether the owner's message needs the critic: one choice question. */
export function kindQuestion(): JevQuestions {
  return {
    [TASK_QUESTION]: {
      type: 'choice',
      instructions:
        "Classify the owner's message to an AI coding agent by what it starts. `message` is the owner's text; `last_critiqued_task`, when present, is the idea a critic already reviewed in this chat.",
      criteria: {
        new_project: 'Starts a new project, product, corporation or long goal, or proposes a new idea to build.',
        big_task: 'A large piece of work in an existing project: a large new feature, subsystem or redesign taking hours or several agents.',
        pivot: "A strong turn: changes a project's direction, architecture, goal or approach, or reverses an earlier decision.",
        routine:
          'A usual task inside an existing project: a fix, small feature, edit, question, check, test run, or a continuation or follow-up of work already agreed.',
      },
    },
  };
}

/** The Jev state for the kind question. */
export function kindState(message: string, lastTask: string): object {
  return { message: message.slice(0, JEV_TEXT_MAX), ...(lastTask ? { last_critiqued_task: lastTask.slice(0, JEV_TEXT_MAX) } : {}) };
}

/** Whether the owner's reply during the gate is his decision: one choice question. */
export function replyQuestion(): JevQuestions {
  return {
    [REPLY_QUESTION]: {
      type: 'choice',
      instructions:
        "A critic reviewed the owner's idea and the owner was asked to decide. `reply` is the owner's message now; `idea` is what was critiqued. Classify the reply.",
      criteria: {
        decision:
          "The owner decides: keeps his own idea, takes the critic's line, mixes them, drops the idea, or tells the agent to proceed.",
        discussion: 'The owner asks, argues, objects or wants more critique; no decision yet.',
      },
    },
  };
}

export function replyState(reply: string, idea: string): object {
  return { reply: reply.slice(0, JEV_TEXT_MAX), idea: idea.slice(0, JEV_TEXT_MAX) };
}

// ------------------------------------------------------- owner's turn --

/** Answers of one Jev request, or undefined (no key, Jev failed). */
export type Ask = (state: object, questions: JevQuestions) => Promise<Record<string, JevAnswer> | undefined>;

/** What one owner prompt decided. */
export type CriticTurn = {
  /** The block for the prompt's context, when one is added. */
  inject?: string;
  /** Fired: the toast says why. */
  fired?: CriticWhy;
  /** The gate was released (the owner decided, or skipped). */
  released?: boolean;
  /** For the journal: `fired`, `released`, `held`, `skipped:<reason>`; undefined: nothing to log (a light message). */
  log?: { event: string; why?: string; detail?: string };
  /** The state changed: save it. */
  changed: boolean;
};

const r2 = (n: number): number => Math.round(n * 100) / 100;

function fire(s: CriticState, why: CriticWhy, task: string, now: number): void {
  s.pending = true;
  s.why = why;
  s.task = task.slice(0, TASK_MAX);
  s.since = now;
  s.criticRan = false;
  s.decided = false;
  s.denyLogged = false;
  if (why !== 'asked' || task) s.lastTask = s.task;
}

/** The gate is released: by the owner's decision (`decided`) or by a skip or switch. */
export function release(s: CriticState, decided: boolean): void {
  s.pending = false;
  s.criticRan = false;
  s.denyLogged = false;
  s.decided = decided;
}

/**
 * One prompt the owner typed in the main chat (the caller has checked: mod active, not shadow, the
 * critic enabled and on for the chat). In order: the skip phrase, the summon phrase, the owner's
 * reply while the gate holds, then whether the message needs the critic. `s` is changed in place.
 */
export async function onOwnerPrompt(s: CriticState, text: string, cfg: CriticConfig, ask: Ask, now: number): Promise<CriticTurn> {
  const words = ownerPart(text);
  if (!words) return { changed: false };
  // a. The owner skips it.
  if (isSkipPhrase(words)) {
    const was = s.pending;
    if (was) release(s, false);
    return { released: was, log: { event: 'skipped:owner', ...(was ? { detail: 'gate released' } : {}) }, changed: was };
  }
  // b. The owner summons it.
  if (isSummonPhrase(words)) {
    const only = summonOnly(words);
    fire(s, 'asked', only ? '' : words, now);
    if (only && s.lastTask) s.task = s.lastTask;
    return { inject: criticBlock('asked', cfg.model, only), fired: 'asked', log: { event: 'fired', why: 'asked', ...(only ? { detail: 'summon only' } : {}) }, changed: true };
  }
  // c. The owner answers while the gate holds.
  if (s.pending) {
    const answers = await ask(replyState(words, s.task), replyQuestion());
    const c = answers ? choice(answers, REPLY_QUESTION) : undefined;
    if (!c) {
      release(s, true);
      return { released: true, inject: DECIDED_NOTE, log: { event: 'released', why: 'no-jev' }, changed: true };
    }
    if (c.choice === 'decision' && c.confidence >= cfg.at) {
      release(s, true);
      return { released: true, inject: DECIDED_NOTE, log: { event: 'released', why: 'decision', detail: `p ${r2(c.confidence)}` }, changed: true };
    }
    return { inject: HOLD_NOTE, log: { event: 'held', why: c.choice === 'decision' ? 'low-confidence' : 'discussion', detail: `${c.choice} ${r2(c.confidence)}` }, changed: false };
  }
  // d. Whether the message needs the critic.
  if (isLightMessage(words)) return { changed: false };
  const answers = await ask(kindState(words, s.lastTask), kindQuestion());
  const verdict = decideKind(s, words, answers ? choice(answers, TASK_QUESTION) : undefined, cfg);
  if (!verdict.fire) return { log: { event: verdict.why, ...(verdict.detail ? { detail: verdict.detail } : {}) }, changed: false };
  fire(s, verdict.kind, words, now);
  return { inject: criticBlock(verdict.kind, cfg.model, false), fired: verdict.kind, log: { event: 'fired', why: verdict.kind, detail: verdict.detail }, changed: true };
}

export type KindVerdict = { fire: true; kind: Exclude<CriticWhy, 'asked'>; detail: string } | { fire: false; why: `skipped:${string}`; detail?: string };

/** A message of up to this many words is as short as a reply button: the kinds' weights are not summed for it. */
export const SHORT_WORDS = 4;

/** The kinds that call the critic. */
const FIRING = ['new_project', 'big_task', 'pivot'] as const;
type Firing = (typeof FIRING)[number];
const isFiring = (kind: string): kind is Firing => (FIRING as readonly string[]).includes(kind);

/**
 * How sure Jev is that a message is not routine, and which firing kind it is. The three firing kinds
 * overlap ("turn this script into a product" is a new project, a big task and a turn at once), so
 * Jev splits its weight between them and the top kind alone stays under the bar while routine is
 * nearly excluded: the weight that counts is the three together. Without per-kind numbers it is the
 * top choice's confidence.
 */
export function firingWeight(c: JevChoice): { kind: Firing | undefined; p: number } {
  const given = FIRING.map((k) => ({ k, p: c.probabilities[k] })).filter((x): x is { k: Firing; p: number } => typeof x.p === 'number' && Number.isFinite(x.p) && x.p > 0);
  const own = isFiring(c.choice) ? c.choice : undefined;
  const top = [...given].sort((x, y) => y.p - x.p)[0]?.k;
  const sum = Math.min(1, given.reduce((n, x) => n + x.p, 0));
  return { kind: own ?? top, p: Math.max(sum, own ? c.confidence : 0) };
}

/**
 * Jev's answer to the kind question: fire when the message is `new_project`, `big_task` or `pivot`
 * with a weight of `critic.at` or more for the three together (see `firingWeight`), unless it is a
 * big task that continues the last critiqued idea whose gate the owner's decision released (a new
 * project or a pivot fires even when it shares words with that idea). A message as short as a reply
 * button (`SHORT_WORDS`) gives Jev too little to weigh, and is most often the owner's answer to the
 * agent's own question: only Jev's own choice counts for it, at `critic.at` alone. No answer: no fire.
 */
export function decideKind(s: CriticState, words: string, c: JevChoice | undefined, cfg: CriticConfig): KindVerdict {
  if (!c) return { fire: false, why: 'skipped:no-jev' };
  const short = words.trim().split(/\s+/).filter(Boolean).length <= SHORT_WORDS;
  const { kind, p } = short ? { kind: isFiring(c.choice) ? c.choice : undefined, p: c.confidence } : firingWeight(c);
  const own = `${c.choice} ${r2(c.confidence)}`;
  const detail = short ? `${own}, short message` : kind && r2(p) !== r2(c.confidence) ? `${own}, not routine ${r2(p)}` : own;
  if (!kind || p < cfg.at) return { fire: false, why: isFiring(c.choice) ? 'skipped:low-confidence' : 'skipped:routine', detail };
  if (kind === 'big_task' && s.decided && s.lastTask) {
    const overlap = textOverlap(words, s.lastTask);
    if (overlap >= SAME_TASK_OVERLAP) return { fire: false, why: 'skipped:same-task', detail: `${detail}, overlap ${r2(overlap)}` };
  }
  return { fire: true, kind, detail };
}

// ------------------------------------------------------------- texts --

export const CRITIC_TITLE = '## Critic first (jev-governor)';
/** The first line of the critic subagent's prompt. */
export const CRITIC_TAG = '[critic]';
export const DISCUSS_RU = 'Обсудить ещё';
export const DISCUSS_EN = 'Discuss more';

const WHY_TEXT: Record<CriticWhy, string> = {
  new_project: 'the owner starts a new project or idea',
  big_task: 'the owner sets a big task',
  pivot: "the owner turns a project's direction or reverses an earlier decision",
  asked: 'the owner asked for the critic',
};

/** Why, for the owner's toast. */
export const WHY_LABEL: Record<CriticWhy, { ru: string; en: string }> = {
  new_project: { ru: 'новый проект или идея', en: 'a new project or idea' },
  big_task: { ru: 'большая задача', en: 'a big task' },
  pivot: { ru: 'резкий поворот', en: 'a strong turn' },
  asked: { ru: 'вы попросили', en: 'you asked for it' },
};

/** The block for the main agent when the critic fires. `only`: the summon came without an idea of its own. */
export function criticBlock(why: CriticWhy, model: string, only: boolean): string {
  const idea = only
    ? "the idea or plan under discussion in this chat (the owner's message only summoned the critic): state it in the owner's own words as far as the chat has them"
    : "the owner's message, word for word";
  const scope = why === 'new_project' ? 'for a new project or idea, ' : 'when the idea is a new product or tool, ';
  return [
    CRITIC_TITLE,
    `Why: ${WHY_TEXT[why]}.`,
    '',
    `Before any plan or work, start ONE subagent as the critic with the Agent tool (subagent_type general-purpose, model \`${model}\`, a fresh context, not a fork). The FIRST line of its prompt must be exactly \`${CRITIC_TAG}\`.`,
    `Give it ${idea}, presented as someone else's idea, plus only the neutral facts it needs (the project, what exists); none of your own opinion.`,
    'The critic must return:',
    '- the real weak points (never invented ones);',
    '- what the idea may run into;',
    '- whether anyone needs it;',
    `- ${scope}2-3 proven ready alternatives or strong competitors found on the web, with links (web search is mandatory there);`,
    "- the owner's own overlapping projects, when it can see them;",
    "- a better solution when the owner's one is weak, and how to strengthen it;",
    '- a verdict: support / strengthen / replace / drop.',
    'With no serious remarks it says so in one line.',
    '',
    "Then post in the chat, in the owner's language, a block titled «Критик» (\"Critic\" for an English-speaking owner) with its remarks unsoftened; your own disagreement with the critic, if any, goes after it, marked as yours.",
    `Then a poll (the question tool with buttons when you have one) with the options: keep the owner's idea / take the critic's line / mix them / «${DISCUSS_RU}» (${DISCUSS_EN}).`,
    'Until the owner decides, plans, file edits and work agents are locked by the mod; reading, search and the web are open. After he decides, follow his decision.',
  ].join('\n');
}

/** The owner answered the critic: the gate is released. */
export const DECIDED_NOTE = [
  '## Critic: the owner decided (jev-governor)',
  "The owner answered the critic in this message: follow his decision. Record it with its reason as a decision fact (Corpags `report`, role director) when that tool exists. The mod's gate is released.",
].join('\n');

/** The owner is still discussing: the gate holds. */
export const HOLD_NOTE =
  "Critic gate (jev-governor): the gate still holds and the critic's discussion continues: answer the owner (run the critic again if he wants more critique) and wait for his decision before any plan, edits or work agents.";

/** Why a tool call is refused while the gate holds. */
export const GATE_REASON =
  "The critic goes first (jev-governor): show the owner the critic's block and the poll, and wait for his decision before plans, edits or work agents (the owner can say «без критика» to skip it).";

// --------------------------------------------------------------- gate --

/** Tools the gate refuses outright. */
const GATED = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'ExitPlanMode', 'Workflow', 'mcp__ccd_session__start_session', 'mcp__corpags__delegate', 'mcp__corpags__ladder']);
/** Subagent types that only read. */
const READ_ONLY_AGENTS = new Set(['explore', 'web-fetch', 'claude-code-guide']);
const AGENT_TOOLS = new Set(['Agent', 'Task']);

const GIT_WORK = /\bgit\s+(?:-C\s+\S+\s+)?(?:commit|push|merge)\b/;
const IN_PLACE = /(?:^|[\s;&|(])(?:sed|perl)\s+(?:-\S*\s+)*?-[a-zA-Z]*i\b/;
/** Output sent to a file: `>`/`>>` not into /dev/null or a descriptor, `tee`, and the file movers. */
const REDIRECT = /(?:^|[^<>&0-9])>>?\s*(?!&|\/dev\/null\b)["']?[\w~./$-]/;
const FILE_CMD = /(?:^|[\s;&|(])(?:tee|rm|mv|cp|touch|mkdir|rmdir|ln|truncate|install|patch)\s/;
const QUOTED = /'[^'\n]*'|"(?:[^"\\\n]|\\.)*"/g;

/** Whether a shell command edits files or commits/pushes. */
export function shellWrites(command: string): boolean {
  if (typeof command !== 'string' || command.trim() === '') return false;
  if (isShellEdit(command) || GIT_WORK.test(command)) return true;
  const bare = command.replace(QUOTED, ' Q ');
  return IN_PLACE.test(bare) || REDIRECT.test(bare) || FILE_CMD.test(bare);
}

/** An Agent call the gate lets through: the critic itself, or a subagent type that only reads. */
export function isCriticCall(input: Record<string, unknown>): boolean {
  const prompt = typeof input.prompt === 'string' ? input.prompt : '';
  return (prompt.trimStart().split('\n')[0] ?? '').trim() === CRITIC_TAG;
}

function readOnlyAgent(input: Record<string, unknown>): boolean {
  const type = typeof input.subagent_type === 'string' ? input.subagent_type.trim() : '';
  return READ_ONLY_AGENTS.has(type.toLowerCase()) || type.endsWith(':scout');
}

/** Whether the gate refuses this main-chat call while a critique is pending. */
export function gateDenies(tool: string, input: Record<string, unknown>): boolean {
  if (GATED.has(tool)) return true;
  if (tool === 'Bash') return shellWrites(typeof input.command === 'string' ? input.command : '');
  if (AGENT_TOOLS.has(tool)) return !isCriticCall(input) && !readOnlyAgent(input);
  return false;
}

/**
 * A finished main-chat call while the gate holds: a `[critic]` Agent call marks the critic as run; a
 * poll (`AskUserQuestion`) answered after it without «Обсудить ещё» is the owner's decision. Returns
 * what changed: `ran`, `released`, or undefined. `output`: for a poll, its `pollAnswer`.
 */
export function afterGateCall(s: CriticState, tool: string, input: Record<string, unknown>, output: string, failed: boolean): 'ran' | 'released' | undefined {
  if (!s.pending || failed) return undefined;
  if (AGENT_TOOLS.has(tool) && isCriticCall(input)) {
    if (s.criticRan) return undefined;
    s.criticRan = true;
    return 'ran';
  }
  if (tool === 'AskUserQuestion' && s.criticRan && output.trim() !== '' && !pollWantsMore(output)) {
    release(s, true);
    return 'released';
  }
  return undefined;
}

/**
 * The owner's answer in an `AskUserQuestion` result: the chosen answers and any free text, never the
 * question's own option labels (which list «Обсудить ещё» on every poll). Empty: he answered nothing.
 */
export function pollAnswer(result: unknown): string {
  if (typeof result === 'string') return result;
  if (!result || typeof result !== 'object') return '';
  const r = result as { answers?: unknown; response?: unknown };
  const parts: string[] = [];
  if (r.answers && typeof r.answers === 'object') for (const v of Object.values(r.answers as Record<string, unknown>)) if (typeof v === 'string') parts.push(v);
  if (typeof r.response === 'string') parts.push(r.response);
  return parts.join('\n');
}

/** The poll's answer asks to discuss more. */
export function pollWantsMore(output: string): boolean {
  return output.toLowerCase().includes(DISCUSS_RU.toLowerCase()) || /discuss more/i.test(output) || /обсудить\s+ещ[её]/iu.test(output);
}

/** `/jevg critic <arg>`: undefined when the word is none of these. */
export function parseCriticArg(arg: string): 'show' | 'on' | 'off' | undefined {
  const word = arg.trim().toLowerCase();
  if (word === '' || word === 'status') return 'show';
  return word === 'on' || word === 'off' ? word : undefined;
}
