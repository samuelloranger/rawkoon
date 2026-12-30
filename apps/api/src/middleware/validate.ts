import { sValidator } from "@hono/standard-validator";
import { z } from "zod";
import { badRequest } from "@rawkoon/api/errors";

/**
 * Validator wrappers that preserve the API's error contract.
 *
 * Hono's `sValidator` returns the raw StandardSchema result as `400 { ... }` on
 * failure — a different body than the rest of the API. These wrappers supply a
 * failure hook that returns the neutral `badRequest` helper instead, so an
 * invalid request still answers `400 { error: <message> }`, the same shape as
 * every other error.
 */

// Standard Schema reports failures as a flat `readonly Issue[]`; a path segment
// is a key or `{ key }`.
type Issue = {
  message?: string;
  path?: ReadonlyArray<PropertyKey | { key: PropertyKey }>;
};

const issuePath = (issue: Issue): string =>
  (issue.path ?? [])
    .map((seg) => String(typeof seg === "object" ? seg.key : seg))
    .join(".");

// `error` stays the bare first message because the web shows it in toasts;
// `issues` carries every failure with its field path for API callers.
export const validationFailure = (issues: ReadonlyArray<Issue>) => {
  const list = issues.map((i) => ({
    path: issuePath(i),
    message: i.message ?? "Invalid request",
  }));
  return badRequest(list[0]?.message ?? "Invalid request", { issues: list });
};

/** A database id: a positive integer that fits a 32-bit column. */
export const dbId = z.int32().positive();

/** The same id read from a path or query string. */
export const dbIdParam = z.coerce.number().pipe(dbId);

// Postgres text and jsonb cannot hold NUL, so refuse it before it fails at the write.
const hasNul = (input: unknown): boolean => {
  const pending = [input];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === "string") {
      if (value.includes("\0")) return true;
    } else if (typeof value === "object" && value !== null) {
      for (const [key, child] of Object.entries(value)) {
        pending.push(key, child);
      }
    }
  }
  return false;
};

const check = (
  result:
    | { success: true; data: unknown }
    | { success: false; error: ReadonlyArray<Issue> },
) => {
  if (!result.success) return validationFailure(result.error);
  if (hasNul(result.data)) {
    return badRequest("Text must not contain NUL characters");
  }
};

export const jsonV = <T extends z.ZodType>(schema: T) =>
  sValidator("json", schema, check);

export const queryV = <T extends z.ZodType>(schema: T) =>
  sValidator("query", schema, check);

export const paramV = <T extends z.ZodType>(schema: T) =>
  sValidator("param", schema, check);
