/** Database error checks that hold for both Prisma 7 codes and Prisma 8 SQL states. */
const has = (e: unknown, key: "code" | "sqlState", value: string): boolean =>
  typeof e === "object" &&
  e !== null &&
  (e as Record<string, unknown>)[key] === value;

export const isUniqueViolation = (e: unknown): boolean =>
  has(e, "code", "P2002") || has(e, "sqlState", "23505");

export const isForeignKeyViolation = (e: unknown): boolean =>
  has(e, "code", "P2003") || has(e, "sqlState", "23503");

export const isRecordNotFound = (e: unknown): boolean =>
  has(e, "code", "P2025") || has(e, "code", "RUNTIME.NO_ROWS");

/**
 * Prisma 8 `updateFirst`/`deleteFirst` return null when no row matches, where
 * Prisma 7 `update`/`delete` threw. Wrap them to keep the throw (a 404 in routes).
 */
export function requireRow<T>(row: T | null): T {
  if (row === null) {
    throw Object.assign(new Error("Record not found"), {
      code: "RUNTIME.NO_ROWS",
    });
  }
  return row;
}
