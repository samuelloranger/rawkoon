import { describe, expect, test } from "bun:test";
import {
  isForeignKeyViolation,
  isRecordNotFound,
  isUniqueViolation,
  requireRow,
} from "./errors";

describe("database error checks", () => {
  test("recognise both client versions", () => {
    expect(isUniqueViolation({ code: "P2002" })).toBe(true);
    expect(isUniqueViolation({ sqlState: "23505" })).toBe(true);
    expect(isForeignKeyViolation({ code: "P2003" })).toBe(true);
    expect(isForeignKeyViolation({ sqlState: "23503" })).toBe(true);
    expect(isUniqueViolation({ sqlState: "23503" })).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
  });

  test("requireRow throws what isRecordNotFound recognises", () => {
    expect(requireRow({ id: 1 })).toEqual({ id: 1 });
    let error: unknown;
    try {
      requireRow(null);
    } catch (e) {
      error = e;
    }
    expect(isRecordNotFound(error)).toBe(true);
    expect(isRecordNotFound({ code: "P2025" })).toBe(true);
  });
});
