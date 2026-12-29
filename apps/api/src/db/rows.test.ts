import { describe, expect, it } from "bun:test";
import { fakeKysely } from "../../test/mocks/kysely";
import { chunks, jsonb } from "./rows";

describe("chunks", () => {
  it("splits rows in order and keeps the short tail", () => {
    expect([...chunks([1, 2, 3, 4, 5], 2)]).toEqual([[1, 2], [3, 4], [5]]);
    expect([...chunks([])]).toEqual([]);
  });
});

describe("queries", () => {
  it("matches nothing for an empty list and everything for its negation", async () => {
    const { db, queries } = fakeKysely();
    await db
      .selectFrom("users")
      .select("id")
      .where("id", "in", [])
      .where("id", "not in", [])
      .execute();
    expect(queries[0]!.sql).toBe(
      'select "id" from "users" where 1 = 0 and 1 = 1',
    );
  });

  it("sends jsonb as text", async () => {
    const { db, queries } = fakeKysely();
    await db
      .updateTable("customFormats")
      .set({ conditions: jsonb([{ a: 1 }]), updatedAt: new Date() })
      .execute();
    expect(queries[0]!.sql).toContain('"conditions" = $1::jsonb');
    expect(queries[0]!.parameters[0]).toBe('[{"a":1}]');
  });
});
