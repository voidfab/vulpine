// "a word this build does not know". A gateway newer than the
// frontend's build can send a closed word (a phase, a state, a severity, a reason) that the build's tables lack. A
// reader never throws on one, never drops the row it sits on, never prints "undefined" and never shows the raw word:
// it looks the word up here and says NOT_UNDERSTOOD (or the caller's fallback) for one it does not know.

/** What a frontend shows where it cannot read a gateway's word. */
export const NOT_UNDERSTOOD = 'not understood by this build';

const own = (table: object, key: string) =>
  table !== null && typeof table === 'object' && Object.prototype.hasOwnProperty.call(table, key);

/** The closed-word shape every gateway word keeps: 1 to 32 bytes of `a-z`, `0-9`, `_` and `-` (admin_markers'
 * `is_word_shape`). A value outside it is not a word at all (prose, a path), so a reader drops it, never shows it. */
export function isWordShape(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9_-]{1,32}$/.test(value);
}

/** `value` when it is one of `table`'s own keys, else null (a newer word, an inherited key such as `toString`, or no
 * string at all). */
export function knownWord<W extends string>(table: Readonly<Record<W, unknown>>, value: unknown): W | null {
  if (typeof value !== 'string' || !own(table, value)) return null;
  // SAFETY: own(table, value) verifies value is an own key of Readonly<Record<W, unknown>>.
  return value as W;
}

/** `table[value]` for a word this build knows, else `fallback`. */
export function readWord<W extends string, V>(table: Readonly<Record<W, V>>, value: unknown, fallback: V): V {
  const word = knownWord(table, value);
  return word === null ? fallback : table[word];
}
