import { NoResultError } from "kysely";

const code = (error: unknown) => (error as { code?: unknown } | null)?.code;

// The P20xx codes go away with the last Prisma query.
export const isUniqueViolation = (error: unknown): boolean =>
  code(error) === "23505" || code(error) === "P2002";

export const isForeignKeyViolation = (error: unknown): boolean =>
  code(error) === "23503" || code(error) === "P2003";

/** `executeTakeFirstOrThrow()` found no row. */
export const isRecordNotFound = (error: unknown): boolean =>
  error instanceof NoResultError || code(error) === "P2025";
