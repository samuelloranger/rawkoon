/**
 * An ILIKE pattern matching rows that contain the typed text, literally.
 * `%`, `_` and `\` in the text are escaped so they cannot act as wildcards,
 * and surrounding spaces are trimmed. Returns null when nothing is left to
 * search for, so callers can skip the filter instead of matching everything.
 */
export function containsLikePattern(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  return `%${trimmed.replace(/[\\%_]/g, "\\$&")}%`;
}
