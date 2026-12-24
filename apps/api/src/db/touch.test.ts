import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { Glob } from "bun";
import { fakeKysely } from "../../test/mocks/kysely";
import { touch } from "./touch";

const SRC = join(import.meta.dir, "..");

/** Writes to a table with `updated_at` that leave it unchanged. */
function forgotten(source: string, tables: Set<string>): string[] {
  const updates = [
    ...source.matchAll(/\.updateTable\(\s*"(\w+)"[\s\S]*?(?=\.execute|;)/g),
    ...source.matchAll(
      /\.insertInto\(\s*"(\w+)"(?:(?!\.execute|;)[\s\S])*?(?=\.doUpdateSet)/g,
    ),
  ];
  return updates
    .filter((m) => tables.has(m[1]!))
    .filter((m) => {
      const isUpsert = m[0].startsWith(".insertInto");
      const rest = source.slice(m.index! + m[0].length);
      const set = isUpsert ? rest.slice(0, rest.search(/\.execute|;/)) : m[0];
      return !set.includes("updated_at");
    })
    .map((m) => m[1]!);
}

async function touchedTables(): Promise<Set<string>> {
  const types = await Bun.file(join(SRC, "db/types.ts")).text();
  const db = types.slice(types.indexOf("export interface DB "));
  const withColumn = new Set(
    [...types.matchAll(/^export interface (\w+) \{([\s\S]*?)^\}/gm)]
      .filter((m) => /^ {2}updated_at:/m.test(m[2]!))
      .map((m) => m[1]),
  );
  return new Set(
    [...db.matchAll(/^ {2}(\w+): (\w+);/gm)]
      .filter((m) => withColumn.has(m[2]))
      .map((m) => m[1]!),
  );
}

describe("touch", () => {
  it("sets updated_at next to the other columns", async () => {
    const { db, queries } = fakeKysely();
    await touch(db, "users")
      .set({ locale: "fr" })
      .where("id", "=", "u1")
      .execute();
    expect(queries[0]!.sql).toBe(
      'update "users" set "updated_at" = $1, "locale" = $2 where "id" = $3',
    );
    expect(queries[0]!.parameters[0]).toBeInstanceOf(Date);
  });
});

describe("updated_at", () => {
  it("is set by every update and upsert in the API", async () => {
    const tables = await touchedTables();
    expect(tables.has("users")).toBe(true);
    const found: string[] = [];
    for await (const path of new Glob("**/*.ts").scan(SRC)) {
      if (path.endsWith(".test.ts")) continue;
      const source = await Bun.file(join(SRC, path)).text();
      found.push(...forgotten(source, tables).map((t) => `${path}: ${t}`));
    }
    expect(found).toEqual([]);
  });

  it("is reported when a query forgets it", () => {
    const tables = new Set(["users"]);
    const check = (source: string) => forgotten(source, tables);
    expect(check('db.updateTable("users").set({ a }).execute()')).toEqual([
      "users",
    ]);
    expect(
      check('db.updateTable("users").set({ updated_at }).execute()'),
    ).toEqual([]);
    expect(check('db.updateTable("other").set({ a }).execute()')).toEqual([]);
    expect(
      check(
        'db.insertInto("users").values({ updated_at }).onConflict((c) => c.column("id").doUpdateSet({ a })).execute()',
      ),
    ).toEqual(["users"]);
    expect(
      check(
        'db.insertInto("users").values({ a }).onConflict((c) => c.column("id").doUpdateSet({ updated_at })).execute()',
      ),
    ).toEqual([]);
  });
});
