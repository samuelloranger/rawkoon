/** An ILIKE pattern that matches `value` ignoring case and nothing else: backslash, `%` and `_` are escaped. */
export const ilikeExactPattern = (value: string): string =>
  value.replace(/[\\%_]/g, "\\$&");
