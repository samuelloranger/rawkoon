import type { ExpressionBuilder } from "kysely";
import type { DB } from "./types";
import { join } from "node:path";
import { Glob } from "bun";
import { describe, expect, it } from "bun:test";
import { fakeKysely } from "../../test/mocks/kysely";
import { jsonArrayFrom, jsonObjectFrom } from "./nested";

const { db } = fakeKysely();
const files = (eb: ExpressionBuilder<DB, "libraryMedia">) =>
  eb
    .selectFrom("mediaFiles as f")
    .select(["f.id", "f.filePath", "f.sizeBytes as size_bytes"])
    .whereRef("f.mediaId", "=", "libraryMedia.id");

describe("nested rows", () => {
  it("keep the selected names as JSON keys and read snake_case columns", () => {
    const { sql } = db
      .selectFrom("libraryMedia")
      .select((eb) => [
        jsonArrayFrom(files(eb)).as("files"),
        jsonObjectFrom(files(eb)).as("file"),
      ])
      .compile();
    const row = `json_build_object('id', "agg"."id", 'filePath', "agg"."file_path", 'size_bytes', "agg"."size_bytes")`;
    expect(sql).toContain(`coalesce(json_agg(${row}), '[]')`);
    expect(sql).toContain(`(select ${row} from (select "f"."id"`);
  });

  it("are built from eb everywhere in the API", async () => {
    const src = join(import.meta.dir, "..");
    const found: string[] = [];
    for await (const path of new Glob("**/*.ts").scan(src)) {
      if (path.startsWith("db/")) continue;
      const source = await Bun.file(join(src, path)).text();
      for (const [, start] of source.matchAll(
        /json(?:Array|Object)From\(\s*(\w+)/g,
      ))
        if (start !== "eb") found.push(`${path}: ${start}`);
    }
    expect(found).toEqual([]);
  });

  it("refuse a query whose columns have no names", () => {
    expect(() =>
      jsonArrayFrom(db.selectFrom("mediaFiles").selectAll()),
    ).toThrow("named columns");
  });
});

describe("rows", () => {
  it("arrive in camelCase with stored JSON untouched", async () => {
    const fake = fakeKysely(() => [
      { poster_url: "x", overrides: { poster_url: "y", tags: [{ a_b: 1 }] } },
    ]);
    const row = await fake.db
      .selectFrom("libraryMedia")
      .select(["posterUrl", "overrides"])
      .executeTakeFirst();
    expect(row).toEqual({
      posterUrl: "x",
      overrides: { poster_url: "y", tags: [{ a_b: 1 }] },
    });
  });
});
