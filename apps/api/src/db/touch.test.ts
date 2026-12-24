import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { Glob } from "bun";
import { fakeKysely } from "../../test/mocks/kysely";
import { touch } from "./touch";

const SRC = join(import.meta.dir, "..");

/** Text between the parenthesis at `open` and the one that closes it. */
function argumentAt(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "(") depth++;
    if (source[i] === ")" && --depth === 0) return source.slice(open + 1, i);
  }
  return source.slice(open);
}

/** Writes to a table with `updated_at` whose `set` leaves it out. */
function forgotten(source: string, tables: Set<string>): string[] {
  const found: string[] = [];
  const writes =
    /\.(updateTable|insertInto)\(\s*(?:"(\w+)[^"]*"|([^)]*))\s*\)/g;
  for (const write of source.matchAll(writes)) {
    const [text, method, table, variable] = write;
    // Only touch() may update a table it is given.
    if (method === "updateTable" && variable) found.push(variable);
    if (!table || !tables.has(table)) continue;
    const start = write.index + text.length;
    const statement = source.slice(start).split(/\.execute|;/)[0]!;
    const setter = method === "updateTable" ? ".set(" : ".doUpdateSet(";
    const sets: string[] = [];
    for (let i = statement.indexOf(setter); i !== -1; ) {
      const open = i + setter.length - 1;
      sets.push(argumentAt(statement, open));
      i = statement.indexOf(setter, open);
    }
    const writesRow = method === "updateTable" || sets.length > 0;
    if (writesRow && !sets.some((set) => /\bupdated_at\b/.test(set)))
      found.push(table);
  }
  return found;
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
      if (path.endsWith(".test.ts") || path === "db/touch.ts") continue;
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
    // Mentioning the column elsewhere is not setting it.
    for (const source of [
      'db.updateTable("users").set({ a }).where("updated_at", "<", d).execute()',
      'db.updateTable("users").set({ a: f(b) }).returning("updated_at").execute()',
      'db.updateTable("users as u").set({ a }).execute()',
    ])
      expect(check(source)).toEqual(["users"]);
    expect(check("db.updateTable(table).set({ a }).execute()")).toEqual([
      "table",
    ]);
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
