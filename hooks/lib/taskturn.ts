// A "task turn": the owner sets new work (the session's first request, a long request, or one with
// several explicit requirements). It runs on the strong model at `router.taskMinEffort` or more,
// and while that task is in progress the cost model may not move the main chat down; a clearly
// light message ("ok", "да, делай", a status question) still may. Pure.
//
// Why: on 2026-12-07 an A/B ran the same written Rust specs (~2k chars, "keep every requirement",
// "extend the test") with and without the mod. Jev gave the first prompt P(opus) 0.26-0.29, the cold
// cache made the move to Sonnet "pay", and the arm ran the whole task on Sonnet at medium effort; a
// blind judge ranked it last for dropping an explicit required phrase.

import { ownerWords } from './factproof.ts';
import { capEffort, isShortFollowUp } from './router.ts';
import { EFFORTS, type Effort, type GovernorConfig, type Tier } from './types.ts';

/** A task in progress (kept in the session's route). */
export type TaskHold = { reason: string; turns: number };

/** What the session knows before a main turn. */
export type TaskMemory = { task?: TaskHold; ownerSeen?: boolean };

/** What one main turn is, for the router. */
export type TaskView = {
  /** This turn sets new work: why. */
  task?: string;
  /** A task is in progress and this turn is not clearly light: why the chat stays on the strong model. */
  hold?: string;
  /** The memory after this turn. */
  next: TaskMemory;
};

/** Lines that are list items: "1.", "2)", "-", "*", "•", "a)". */
export const LIST_ITEM = /^\s*(?:\d{1,2}[.)]|[-*•]|[a-z][)])\s+\S/u;

/** Words that ask for something to be done (English as whole words, Russian from a word start). */
export const DIRECTIVE_EN =
  /\b(?:must|should|keep|need|needs|add|implement|fix|ensure|extend|align|rename|remove|replace|update|write|return|document|support|handle|make sure|do not|don't|never)\b/i;
export const DIRECTIVE_RU =
  /(?<![\p{L}\p{N}])(?:добав|сдела|реализ|исправ|нужн|надо|должн|сохран|остав|убер|убра|замен|обнов|допиш|напиш|перепиш|расшир|верн|не меня|не трога|никогда)/iu;

/** Something code-like: a backtick span, a file path or name, an identifier, a code noun. */
const CODE_ISH = [
  /`[^`\n]+`/,
  /[\w.-]+\/[\w./-]+/,
  /\b[\w-]+\.(?:rs|ts|tsx|js|jsx|mjs|py|go|md|toml|json|ya?ml|vue|css|html|sql|sh|java|kt|swift|c|h|cpp)\b/,
  /\b[a-z][a-z0-9]*_[a-z0-9_]+\b/,
  /\b[a-z]+[A-Z][A-Za-z0-9]*\b/,
  /\b\w+\(\)/,
  /::/,
  /\b(?:tests?|function|method|struct|class|module|field|routes?|endpoint|api|config|schema|file|crate|type|enum|query|column|table|component|handler|command|flag)s?\b/i,
  /(?<![\p{L}\p{N}])(?:тест|функци|метод|структур|класс|модул|пол[еяю]|маршрут|роут|эндпоинт|конфиг|схем|файл|таблиц|колонк|компонент|команд|флаг)/iu,
];

/** Acknowledgements and greetings: chatter, never a task. */
const CHATTER = new Set([
  'спасибо', 'спс', 'благодарю', 'привет', 'понял', 'понятно', 'ясно', 'круто', 'класс', 'норм', 'отлично', 'хорошо', 'ок', 'окей',
  'ты', 'тут', 'здесь', 'thanks', 'thank', 'you', 'thx', 'hi', 'hello', 'hey', 'got', 'it', 'cool', 'nice', 'great', 'ok', 'okay', 'good', 'are', 'there',
]);

/** A question about where the work stands. */
const STATUS =
  /(?<![\p{L}\p{N}])(?:status|progress|how is it going|where are we|are you done|is it done|статус|прогресс|как дела|как там|что там|где мы|ну что|готово|сколько осталось|что сделано|на каком этапе)/iu;

export function codeIsh(text: string): boolean {
  return CODE_ISH.some((re) => re.test(text));
}

/** The owner's own words: tagged insertions (reminders, notifications) and quoted lines left out. */
export function ownerPart(text: string): string {
  return ownerWords(text).trim();
}

/**
 * Explicit requirements in a request: each list item, and each other sentence that asks for
 * something ("must", "keep", "добавь", "исправь" ...) about something code-like.
 */
export function requirementCount(text: string): number {
  let count = 0;
  for (const line of text.split('\n')) {
    if (LIST_ITEM.test(line)) {
      count++;
      continue;
    }
    for (const sentence of line.split(/[.;!?]\s+|[.;!?]$/)) {
      if ((DIRECTIVE_EN.test(sentence) || DIRECTIVE_RU.test(sentence)) && codeIsh(sentence)) count++;
    }
  }
  return count;
}

/** A clearly light message: a bare "go on", an acknowledgement, or a short question about status. */
export function isLightMessage(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (isShortFollowUp(t)) return true;
  if (t.length > 120 || requirementCount(t) > 0 || codeIsh(t)) return false;
  const words = t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  if (words.length <= 6 && words.every((w) => CHATTER.has(w))) return true;
  return STATUS.test(t);
}

/** Why the owner's message sets new work, or undefined. `first`: the session's first owner message. */
export function taskReason(text: string, first: boolean, config: GovernorConfig): string | undefined {
  const r = config.router;
  const words = ownerPart(text);
  if (!words || isLightMessage(words)) return undefined;
  const why: string[] = [];
  if (first) why.push('first request');
  if (words.length >= r.taskMinChars) why.push(`${words.length} chars`);
  const reqs = requirementCount(words);
  if (reqs >= r.taskMinRequirements) why.push(`${reqs} requirements`);
  return why.length > 0 ? why.join(', ') : undefined;
}

/**
 * One main turn of the task tracker. `owner`: the owner typed this message (not a notification or
 * a hand-back). A new task starts the hold over; a light owner message that is not a bare "go on"
 * (thanks, a status question) ends it; every main turn counts toward `router.taskHoldTurns`.
 */
export function viewTask(memory: TaskMemory, turn: { owner: boolean; text: string }, config: GovernorConfig): TaskView {
  const r = config.router;
  if (!r.taskTurns) return { next: {} };
  const ownerSeen = memory.ownerSeen === true || (turn.owner && ownerPart(turn.text) !== '');
  if (turn.owner) {
    const task = taskReason(turn.text, memory.ownerSeen !== true, config);
    if (task) return { task, next: { task: { reason: task, turns: 0 }, ownerSeen } };
  }
  const words = turn.owner ? ownerPart(turn.text) : '';
  const light = turn.owner && isLightMessage(words);
  // Thanks or a status question: the task is over. A bare "go on" carries it on, but is light itself.
  if (light && !isShortFollowUp(words) && words !== '') return { next: { ownerSeen } };
  const held = memory.task ? { ...memory.task, turns: memory.task.turns + 1 } : undefined;
  if (!held || held.turns > r.taskHoldTurns) return { next: { ownerSeen } };
  const hold = light ? undefined : `${held.reason}; ${held.turns} turn(s) ago`;
  return { ...(hold ? { hold } : {}), next: { task: held, ownerSeen } };
}

/**
 * A decision made without Jev (Jev down) on a task turn: the strong model (when the router picks
 * the main model) and at least `router.taskMinEffort`, within `router.maxEffort` (and Fable mode's).
 */
export function liftForTask<T extends { tier: Tier; effort: Effort; reasons: string[] }>(
  kept: T,
  task: string | undefined,
  config: GovernorConfig,
  modelFixed: boolean,
): T {
  if (!task) return kept;
  const r = config.router;
  const floor = capEffort(EFFORTS[Math.min(EFFORTS.indexOf(r.taskMinEffort), EFFORTS.indexOf(r.maxEffort))]!, config);
  const effort = EFFORTS.indexOf(kept.effort) < EFFORTS.indexOf(floor) ? floor : kept.effort;
  const tier: Tier = r.mainModel && !modelFixed ? 'strong' : kept.tier;
  if (effort === kept.effort && tier === kept.tier) return kept;
  return { ...kept, tier, effort, reasons: [...kept.reasons, `task turn (${task}): ${tier === 'strong' ? 'opus, ' : ''}effort ≥ ${floor}`] };
}
