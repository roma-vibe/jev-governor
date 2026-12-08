// Long-run checkpoint: a chat that runs for hours with dozens of subagents and never shows the owner
// anything he can try ends in the wrong goal (one project, 5-6 December 2026: ~36 h, dozens of Opus
// subagents, "used all the limits and made something else"). The mod counts, per session, the time
// and the subagent launches since the owner last wrote; past `afterMinutes` or `afterSpawns` the
// main chat's next tool call carries a note: stop starting new work, show a concrete result, ask if
// the direction is right. Pure: no engine, no I/O; the caller passes the time.
//
// Tuned in the next version on a replay of 22 owner sessions (82 notes, about half noise): after the first note
// of a silent stretch only the clock brings the next, `repeatMinutes` later; launches count only from
// `spawnQuietMinutes` after the owner wrote (a fan-out he just ordered is no surprise); and after he
// said he is away ("я спать", "начинай без меня") the note for `awayHours` tells the chat not to wait
// for him but to leave a hand-over, instead of asking him and stopping.

export type CheckpointConfig = {
  enabled: boolean;
  /** The first note of a stretch the owner is silent: minutes since he wrote (0: off). */
  afterMinutes: number;
  /** The first note by launches since he wrote (0: off). */
  afterSpawns: number;
  /** A later note of the same stretch: minutes since the last note (0: no repeats). */
  repeatMinutes: number;
  /** Launches within this many minutes of his message do not bring a note. */
  spawnQuietMinutes: number;
  /** After a message that says he is away, notes use the away wording this long (0: never). */
  awayHours: number;
};

/** `since`: the start of the interval (the owner's last message, or the last note). */
export type CheckpointState = {
  since: number;
  /** Launches since the owner last wrote. */
  spawns: number;
  notes: number;
  /** When the owner last wrote. */
  lastOwner: number;
  /** Notes given since the owner last wrote. */
  stretchNotes: number;
  /** When he last said he is away; undefined when he has not, or wrote again without saying so. */
  awaySince?: number;
};

/** Words of a message that says the owner is stepping away or not to be asked. Cyrillic word edges by hand. */
const AWAY: readonly RegExp[] = [
  /(?<![а-яё])(отойти|отойду|отхожу|ухожу|спать|сплю|засыпаю)(?![а-яё])/i,
  /(?<![а-яё])не\s+спрашивай/i,
  /(?<![а-яё])без\s+меня(?![а-яё])/i,
  /(?<![а-яё])(тебе\s+доверяю|доверяю\s+тебе)(?![а-яё])/i,
  /\b(i'?m|i\s+am)\s+away\b/i,
  /\bgoing\s+to\s+(sleep|bed)\b/i,
  /\bdon'?t\s+ask\b/i,
];

/** Whether a message of the owner says he is away (and not to be waited for). */
export function saysAway(text: string): boolean {
  return typeof text === 'string' && AWAY.some((re) => re.test(text));
}

export function newCheckpoint(now: number): CheckpointState {
  return { since: now, spawns: 0, notes: 0, lastOwner: now, stretchNotes: 0 };
}

/** The owner wrote: the interval starts over; a message that says he is away starts the away window. */
export function noteOwnerMessage(state: CheckpointState, now: number, text = ''): void {
  state.since = now;
  state.spawns = 0;
  state.lastOwner = now;
  state.stretchNotes = 0;
  state.awaySince = saysAway(text) ? now : undefined;
}

/** A subagent was launched, by any loop. */
export function noteSpawn(state: CheckpointState): void {
  state.spawns += 1;
}

const MIN = 60_000;

/** Whether the interval is over, by the clock or by the launches. A limit of 0 turns that one off. */
export function checkpointDue(state: CheckpointState, now: number, cfg: CheckpointConfig): boolean {
  if (!cfg.enabled) return false;
  if (state.stretchNotes > 0) return cfg.repeatMinutes > 0 && now - state.since >= cfg.repeatMinutes * MIN;
  if (cfg.afterMinutes > 0 && now - state.since >= cfg.afterMinutes * MIN) return true;
  return cfg.afterSpawns > 0 && state.spawns >= cfg.afterSpawns && now - state.lastOwner >= cfg.spawnQuietMinutes * MIN;
}

/** Whether the owner said he is away within the away window. */
export function ownerAway(state: CheckpointState, now: number, cfg: CheckpointConfig): boolean {
  return state.awaySince !== undefined && cfg.awayHours > 0 && now - state.awaySince < cfg.awayHours * 60 * MIN;
}

function span(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / MIN));
  return minutes >= 120 ? `${Math.round(minutes / 60)} hours` : `${minutes} minutes`;
}

function noteText(minutes: string, spawns: number): string {
  return `<checkpoint-note>${minutes} and ${spawns} subagent launches have passed since the owner last wrote, and he has been shown nothing he can try. Do not start new work or new subagents now. Show the owner one concrete result he can open or run (a link, a running page, a video, a screen, or a plain answer in chat, whatever fits the task; for a UI, look at it in a browser first), say in two or three lines what it is and what is still missing, and ask whether this is the direction he wants. Go on only after he answers. If he was already shown such a result a moment ago, just carry on.</checkpoint-note>`;
}

function awayText(minutes: string, spawns: number): string {
  return `<checkpoint-note>${minutes} and ${spawns} subagent launches have passed since the owner last wrote, and he said he is away: do not wait for an answer and do not stop. Save an interim result now where the project keeps its work, with a short hand-over note: what is done, where it is, how to try it, what is still missing. Keep to the scope he agreed; do not widen it, and start no new direction he has not seen.</checkpoint-note>`;
}

/** The note when an interval is over (and a new one starts at once, by the clock only); else undefined. */
export function takeCheckpoint(state: CheckpointState, now: number, cfg: CheckpointConfig): string | undefined {
  if (!checkpointDue(state, now, cfg)) return undefined;
  const text = (ownerAway(state, now, cfg) ? awayText : noteText)(span(now - state.lastOwner), state.spawns);
  state.since = now;
  state.notes += 1;
  state.stretchNotes += 1;
  return text;
}
