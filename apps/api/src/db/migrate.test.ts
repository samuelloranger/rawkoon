import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate, migrationClient } from "./migrate";

const base = process.env.DATABASE_URL;

/** Each test gets a schema of its own inside the test database. */
describe.skipIf(!base)("migrate", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  async function setup(files: Record<string, string>) {
    const schema = `migrate_test_${crypto.randomUUID().replaceAll("-", "")}`;
    const url = new URL(base!);
    url.searchParams.set("schema", schema);
    const client = migrationClient(url.toString());
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    cleanups.push(async () => {
      await client.query(`DROP SCHEMA ${schema} CASCADE`);
      await client.end();
    });
    const dir = await mkdtemp(join(tmpdir(), "migrate-"));
    const write = async (name: string, sql: string) => {
      await mkdir(join(dir, name), { recursive: true });
      await writeFile(join(dir, name, "migration.sql"), sql);
    };
    for (const [name, sql] of Object.entries(files)) await write(name, sql);
    return {
      write,
      run: () => migrate(url.toString(), { dir, log: () => {} }),
      query: async (sql: string) => (await client.query(sql)).rows,
    };
  }
  const record =
    "SELECT migration_name AS name, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back, logs FROM _prisma_migrations ORDER BY started_at";
  const init = "CREATE TABLE users (id int); CREATE TABLE books (id int);";

  test("applies files in name order, once, and tolerates records without a file", async () => {
    const t = await setup({
      "2_add": "ALTER TABLE users ADD COLUMN name text",
      "0_init": init,
    });
    expect(await t.run()).toEqual(["0_init", "2_add"]);
    await t.query(
      "INSERT INTO _prisma_migrations (id, checksum, migration_name, finished_at) VALUES ('x', 'x', '1_squashed', now())",
    );
    expect(await t.run()).toEqual([]);
    await t.write("1_late", "ALTER TABLE books ADD COLUMN title text");
    expect(await t.run()).toEqual(["1_late"]);
  });

  test("a failed migration changes nothing, is recorded, and is retried", async () => {
    const t = await setup({
      "0_init": init,
      "1_bad": "ALTER TABLE users ADD COLUMN a int; SELECT 1/0;",
      "2_next": "ALTER TABLE users ADD COLUMN b int",
    });
    await expect(t.run()).rejects.toThrow("1_bad failed: division by zero");
    await t.run().catch(() => {});
    const columns =
      "SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'users' ORDER BY 1";
    expect(await t.query(columns)).toEqual([{ column_name: "id" }]);
    expect((await t.query(record)).at(-1)).toMatchObject({
      name: "1_bad",
      finished: false,
      rolled_back: false,
      logs: "division by zero",
    });

    await t.write("1_bad", "ALTER TABLE users ADD COLUMN a int");
    expect(await t.run()).toEqual(["1_bad", "2_next"]);
    const rows = await t.query(record);
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.finished && row.logs === null)).toBe(true);
  });

  test("tables without a record are taken as 0_init", async () => {
    const t = await setup({
      "0_init": init,
      "1_add": "ALTER TABLE users ADD COLUMN name text",
    });
    await t.query(init);
    expect(await t.run()).toEqual(["1_add"]);
    expect((await t.query(record)).map((row) => row.name)).toEqual([
      "0_init",
      "1_add",
    ]);
  });

  test("two containers starting together apply each file once", async () => {
    const t = await setup({
      "0_init": init,
      "1_add": "CREATE TABLE c (id int)",
    });
    const applied = await Promise.all([t.run(), t.run(), t.run()]);
    expect(applied.flat().sort()).toEqual(["0_init", "1_add"]);
    expect(await t.query(record)).toHaveLength(2);
  });
});
