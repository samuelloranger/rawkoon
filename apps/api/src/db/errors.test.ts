import { describe, expect, it } from "bun:test";
import { fakeKysely } from "../../test/mocks/kysely";
import {
  isForeignKeyViolation,
  isRecordNotFound,
  isUniqueViolation,
} from "./errors";

describe("database error helpers", () => {
  it("recognises Postgres codes, and nothing else", () => {
    expect(isUniqueViolation({ code: "23505" })).toBe(true);
    expect(isForeignKeyViolation({ code: "23503" })).toBe(true);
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
