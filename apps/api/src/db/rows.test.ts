import { describe, expect, it } from "bun:test";
import { fakeKysely } from "../../test/mocks/kysely";
import { camelRow, chunks, jsonb, toColumns } from "./rows";

describe("row names", () => {
  it("converts both ways and keeps values, including undefined", () => {
    const at = new Date();
    const row = { id: 1, tmdb_id: 2, ssim_avg: null, added_at: at };
    const camel = camelRow(row);
    expect(camel).toEqual({ id: 1, tmdbId: 2, ssimAvg: null, addedAt: at });
    expect(toColumns(camel)).toEqual(row);
    expect(camel.addedAt).toBe(at);
    expect(Object.keys(toColumns({ minSeeders: undefined }))).toEqual([
      "min_seeders",
    ]);
  });

  it("does not rename inside JSON values", () => {
    expect(camelRow({ config: { api_key: "x" } })).toEqual({
      config: { api_key: "x" },
    });
  });
});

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
      .updateTable("custom_formats")
      .set({ conditions: jsonb([{ a: 1 }]), updated_at: new Date() })
      .execute();
    expect(queries[0]!.sql).toContain('"conditions" = $1::jsonb');
    expect(queries[0]!.parameters[0]).toBe('[{"a":1}]');
  });
});
