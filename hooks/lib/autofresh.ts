/**
 * Auto fresh: `/jevg fresh` without the person typing it. When a message arrives on a large chat
 * whose prompt cache went cold during a pause, and Jev judges it a new task, the chat is cleared and
 * the work goes on in the same window with a capsule. The next turn would have rewritten the whole
 * context anyway, so clearing first costs nothing and every later step reads ~14k instead of it.
 *
 * Pure decisions only; register.ts runs them.
 */

export type AutoFreshSettings = {
  /** `handoff.autoFresh`. */
  enabled: boolean;
  /** `handoff.autoFreshAtTokens`: the smallest context worth clearing. */
  atTokens: number;
  /** `handoff.autoFreshAt`: Jev's `new_topic` probability needed. */
  at: number;
};

export type AutoFreshFacts = {
  /** The person's own message (composer, Remote Control, the desktop app), not a plugin's or a notification. */
  typed: boolean;
  text: string;
  /** Held prompts are resent as text: attachments would be lost. */
  attachments: boolean;
  /** The mod is on in this chat and not in shadow mode, handoff is on. */
  active: boolean;
  /** A handoff, a clear or an auto fresh is already under way. */
  busy: boolean;
  /** The main loop's prompt cache is still warm: clearing now would throw away a cheap context. */
  cacheWarm: boolean;
  /** The chat's context as the engine reports it; undefined before its first response. */
  contextTokens: number | undefined;
  /** Milliseconds since the last auto fresh in this process (Infinity when none). */
  sinceLast: number;
  /** `/clear` already failed in this process: the engine does not allow it here. */
  clearBroken: boolean;
  /** The message is a bare "go on": it needs the conversation by definition. */
  followUp: boolean;
  /** The message carries a capsule reference or the handoff brief's marker. */
  handoffText: boolean;
};

/** Do not clear twice within this window (the resent message itself arrives right after a clear). */
export const AUTO_FRESH_COOLDOWN_MS = 10 * 60_000;

/**
 * Why the message does not go to Jev at all, or undefined when it is a candidate. Cheap checks
 * only: Jev is asked solely for a message on a large, cold chat.
 */
export function autoFreshSkip(s: AutoFreshSettings, f: AutoFreshFacts): string | undefined {
  if (!s.enabled) return 'off';
  if (!f.active) return 'mod inactive';
  if (!f.typed) return 'not typed by the person';
  if (f.busy) return 'handoff under way';
  if (f.clearBroken) return '/clear unavailable';
  const text = f.text.trim();
  if (!text) return 'empty';
  if (text.startsWith('/')) return 'command';
  if (f.handoffText) return 'handoff text';
  if (f.attachments) return 'attachments';
  if (f.followUp) return 'short follow-up';
  if (f.cacheWarm) return 'cache warm';
  if (f.sinceLast < AUTO_FRESH_COOLDOWN_MS) return 'cooldown';
  if (f.contextTokens === undefined || f.contextTokens < s.atTokens) return 'context small';
  return undefined;
}

/** Jev's answer decides: a new task at the configured confidence. */
export function autoFreshGo(s: AutoFreshSettings, newTopic: number | undefined): boolean {
  return newTopic !== undefined && Number.isFinite(newTopic) && newTopic >= s.at;
}
