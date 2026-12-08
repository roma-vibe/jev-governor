/**
 * Hard bounds on what a tool result brings into the conversation (register.ts applies them on the
 * tool-result door, after lib/trim.ts). Pure.
 *
 * On 2026-12-03 one Bash result of 1.6 MB entered a chat (810k tokens, then a compaction): Claude
 * Code had already cut it to a 2 KB preview, and the trim of the saved full output put it back,
 * because the output was six lines, one of them a 1.6 MB line of `cargo metadata` JSON, and a trim
 * keeps whole lines. Its ledger row read charsBefore 2238, charsAfter 1632231, applied true. So:
 * - no single kept line is longer than MAX_LINE_CHARS (lib/trim.ts renders through `capLine`);
 * - a result past the cap (`trim.outputCapChars`) keeps its head and tail with a note;
 * - a trim that is longer than what would have entered without it is not applied (register.ts), so
 *   it is never logged as applied with a negative saving.
 */

/** Longest a line kept by a trim may be; past it the line keeps its head and tail. */
export const MAX_LINE_CHARS = 2_000;

/** The note left where a result was cut. */
export function cutNote(chars: number, path?: string): string {
  return `[cut ${chars} chars: rerun with a filter${path ? `, or grep ${path}` : ''}]`;
}

/** One line within `max` characters: its head and tail around a note of what was cut. */
export function capLine(line: string, max = MAX_LINE_CHARS): string {
  if (line.length <= max) return line;
  const head = Math.floor(max * 0.7);
  const tail = Math.max(0, max - head - 60);
  const cut = line.length - head - tail;
  return `${line.slice(0, head)} ${cutNote(cut)} ${tail > 0 ? line.slice(-tail) : ''}`.trimEnd();
}

export type Capped = { text: string; cut: number };

/**
 * A result over `limit` characters cut to its head (about two thirds of the limit) and tail, at
 * line ends where they are close, with the note between. Undefined when it is within the limit
 * or the limit is 0 (off).
 */
export function capOutput(text: string, limit: number, path?: string): Capped | undefined {
  if (limit <= 0 || text.length <= limit) return undefined;
  const note = `\n${cutNote(0, path)}\n`;
  const room = Math.max(0, limit - note.length - 20);
  let headEnd = Math.floor(room * 0.66);
  let tailStart = text.length - (room - headEnd);
  // Whole lines where a line end is near; a single huge line is cut where it falls.
  const nl = text.lastIndexOf('\n', headEnd);
  if (nl > headEnd * 0.8) headEnd = nl;
  const nl2 = text.indexOf('\n', tailStart);
  if (nl2 >= 0 && nl2 - tailStart < (text.length - tailStart) * 0.2) tailStart = nl2 + 1;
  const cut = tailStart - headEnd;
  return { text: `${text.slice(0, headEnd)}\n${cutNote(cut, path)}\n${text.slice(tailStart)}`, cut };
}
