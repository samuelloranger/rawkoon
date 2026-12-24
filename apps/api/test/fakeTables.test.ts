import { describe, expect, it, mock } from "bun:test";
import { type FakeQuery, fakeTables } from "./mocks/kysely";

describe("fakeTables", () => {
  const seen = mock((_q: FakeQuery): object[] => [{ id: "a" }, { id: "b" }]);
  const { db } = fakeTables({
    "insert users": seen,
    "update users": seen,
    "delete ba_sessions": seen,
  });
  const last = () => seen.mock.calls.at(-1)![0];

  it("reads the columns and conditions of a query", async () => {
    const at = new Date();
    await db
      .insertInto("users")
      .values({ id: "a", email: "a@x.test", updated_at: at })
      .execute();
    expect(last().values).toEqual({
      id: "a",
      email: "a@x.test",
      updated_at: at,
    });

    await db
      .updateTable("users")
      .set({ locale: "fr", updated_at: at })
      .where("id", "=", "a")
      .where("avatar_url", "is", null)
      .execute();
    expect(last().values).toEqual({ locale: "fr", updated_at: at });
    expect(last().where).toEqual({ id: "a", "avatar_url is": null });
  });

  it("counts the returned rows as changed rows", async () => {
    const result = await db
      .deleteFrom("ba_sessions")
      .where("user_id", "in", ["a", "b"])
      .where("id", "!=", "c")
      .executeTakeFirstOrThrow();
    expect(result.numDeletedRows).toBe(2n);
    expect(last().where).toEqual({ "user_id in": ["a", "b"], "id !=": "c" });
  });

  it("names a query by its own table, not a nested one", async () => {
    const outer = fakeTables({ "select users": () => ({ n: 1 }) });
    const rows = await outer.db
      .selectFrom("users")
      .select((eb) =>
        eb
          .selectFrom("ba_sessions")
          .select((s) => s.fn.countAll().as("n"))
          .where("user_id", "=", "x")
          .as("n"),
      )
      .execute();
    expect(rows).toEqual([{ n: 1 }] as never);
  });

  it("answers with no rows when a table has no handler", async () => {
    expect(await db.selectFrom("shelves").select("id").execute()).toEqual([]);
  });
});
