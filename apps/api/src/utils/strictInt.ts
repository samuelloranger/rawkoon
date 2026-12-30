/**
 * Parse a path segment as a whole number that fits a 32-bit column, or NaN. Unlike
 * parseInt, "12abc" and "1.5" are rejected; callers keep their `isFinite` guard.
 */
export function strictInt(raw: string | undefined, min = 1): number {
  // Digits only: Number() alone would take "0x10", "1e3" and "+5".
  if (!raw || !/^\d+$/.test(raw)) return Number.NaN;
  const n = Number(raw);
  return n >= min && n <= 2_147_483_647 ? n : Number.NaN;
}
