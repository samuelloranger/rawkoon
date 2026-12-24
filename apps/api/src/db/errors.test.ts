import { describe, expect, it } from "bun:test";
import { fakeKysely } from "../../test/mocks/kysely";
import {
  isForeignKeyViolation,
  isRecordNotFound,
  isUniqueViolation,
} from "./errors";

describe("database error helpers", () => {
  it("recognises Postgres and Prisma codes, and nothing else", () => {
    for (const code of ["23505", "P2002"])
      expect(isUniqueViolation({ code })).toBe(true);
    for (const code of ["23503", "P2003"])
      expect(isForeignKeyViolation({ code })).toBe(true);
    for (const other of [null, undefined, "23505", new Error("x"), {}]) {
      expect(isUniqueViolation(other)).toBe(false);
      expect(isForeignKeyViolation(other)).toBe(false);
      expect(isRecordNotFound(other)).toBe(false);
    }
  });

  it("recognises a missing row from executeTakeFirstOrThrow", async () => {
    const { db } = fakeKysely();
    const error = await db
      .selectFrom("users")
      .select("id")
      .executeTakeFirstOrThrow()
      .catch((e: unknown) => e);
    expect(isRecordNotFound(error)).toBe(true);
  });
});
