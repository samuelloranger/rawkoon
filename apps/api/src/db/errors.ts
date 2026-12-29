import { NoResultError } from "kysely";

const code = (error: unknown) => (error as { code?: unknown } | null)?.code;

export const isUniqueViolation = (error: unknown): boolean =>
  code(error) === "23505";

export const isForeignKeyViolation = (error: unknown): boolean =>
  code(error) === "23503";

/** `executeTakeFirstOrThrow()` found no row. */
export const isRecordNotFound = (error: unknown): boolean =>
  error instanceof NoResultError;
