/**
 * Applies the SQL files of `migrations/` that a database does not have yet.
 *
 *   bun src/db/migrate.ts              apply the pending migrations
 *   bun src/db/migrate.ts wait         wait until the database answers
 *   bun src/db/migrate.ts new <name>   create an empty migration
 *
 * The record is the `_prisma_migrations` table, in Prisma's own format: installs
 * from before this runner need no conversion, and an older image still starts
 * on a database this runner migrated.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "pg";

export const MIGRATIONS_DIR = join(import.meta.dir, "../../migrations");
const BASELINE = "0_init";
/** The lock Prisma takes, so an old and a new container never migrate together. */
const LOCK_KEY = 72_707_369;

const RECORD_TABLE = `CREATE TABLE IF NOT EXISTS _prisma_migrations (
  id VARCHAR(36) PRIMARY KEY NOT NULL,
  checksum VARCHAR(64) NOT NULL,
  finished_at TIMESTAMPTZ,
  migration_name VARCHAR(255) NOT NULL,
  logs TEXT,
  rolled_back_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  applied_steps_count INTEGER NOT NULL DEFAULT 0
)`;

type Log = (line: string) => void;

/** Migration directory names, oldest first. */
export async function readMigrationNames(
  dir = MIGRATIONS_DIR,
): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/** A connection to the schema named by `?schema=`, a parameter `pg` ignores. */
export function migrationClient(databaseUrl: string): Client {
  const schema = databaseUrl.match(/[?&]schema=([^&]*)/)?.[1];
  if (schema && !/^\w+$/.test(schema))
    throw new Error(`unsupported schema name in DATABASE_URL: "${schema}"`);
  return new Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 10_000,
    ...(schema ? { options: `-c search_path=${schema}` } : {}),
  });
}

/** Applies what is missing, in name order. Throws on the first migration that fails. */
export async function migrate(
  databaseUrl: string,
  { dir = MIGRATIONS_DIR, log = console.log as Log } = {},
): Promise<string[]> {
  const client = migrationClient(databaseUrl);
  await client.connect();
  try {
    // Held until the connection closes; a second container waits here.
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);
    const { rows: tables } = await client.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = current_schema()",
    );
    await client.query(RECORD_TABLE);
    const { rows: finished } = await client.query<{ migration_name: string }>(
      "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL",
    );
    const done = new Set(finished.map((row) => row.migration_name));
    const pending = (await readMigrationNames(dir)).filter((n) => !done.has(n));

    const hasSchema = tables.some((t) => t.tablename !== "_prisma_migrations");
    if (done.size === 0 && hasSchema && pending[0] === BASELINE) {
      log(
        `Tables exist without a migration record: marking ${BASELINE} as applied.`,
      );
      const { checksum } = await readMigration(dir, BASELINE);
      await client.query(
        "INSERT INTO _prisma_migrations (id, checksum, migration_name, finished_at) VALUES ($1, $2, $3, now())",
        [randomUUID(), checksum, BASELINE],
      );
      pending.shift();
    }

    for (const name of pending) {
      log(`Applying migration ${name}`);
      await apply(client, dir, name);
    }
    log(
      pending.length > 0
        ? `${pending.length} migration(s) applied.`
        : "No pending migrations.",
    );
    return pending;
  } finally {
    await client.end();
  }
}

async function readMigration(dir: string, name: string) {
  const sql = await readFile(join(dir, name, "migration.sql"), "utf8");
  return { sql, checksum: createHash("sha256").update(sql).digest("hex") };
}

/** One migration and its record succeed or fail together, so a failed one is safe to retry. */
async function apply(client: Client, dir: string, name: string): Promise<void> {
  const { sql, checksum } = await readMigration(dir, name);
  // A retry reuses the failed row, so a restarting container does not pile them up.
  const { rows } = await client.query<{ id: string }>(
    "UPDATE _prisma_migrations SET checksum = $2, started_at = now(), logs = NULL WHERE migration_name = $1 AND finished_at IS NULL AND rolled_back_at IS NULL RETURNING id",
    [name, checksum],
  );
  const id = rows[0]?.id ?? randomUUID();
  if (rows.length === 0)
    await client.query(
      "INSERT INTO _prisma_migrations (id, checksum, migration_name) VALUES ($1, $2, $3)",
      [id, checksum, name],
    );
  try {
    await client.query("BEGIN");
    await client.query(sql);
    await client.query(
      "UPDATE _prisma_migrations SET finished_at = now(), applied_steps_count = 1 WHERE id = $1",
      [id],
    );
    await client.query("COMMIT");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // The first error is the one to report, even when the connection is gone.
    await client
      .query("ROLLBACK")
      .then(() =>
        client.query("UPDATE _prisma_migrations SET logs = $2 WHERE id = $1", [
          id,
          reason,
        ]),
      )
      .catch(() => {});
    throw new Error(`migration ${name} failed: ${reason}`, { cause: error });
  }
}

async function waitForDatabase(databaseUrl: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const client = migrationClient(databaseUrl);
    try {
      await client.connect();
      await client.query("SELECT 1");
      return;
    } catch (error) {
      if (attempt === 60) throw error;
      console.log(`Database not ready (attempt ${attempt}/60): ${error}`);
      await Bun.sleep(2000);
    } finally {
      await client.end().catch(() => {});
    }
  }
}

async function createMigration(name: string | undefined): Promise<void> {
  if (!name || !/^[a-z0-9_]+$/.test(name))
    throw new Error("usage: db:migrate:new <name_in_snake_case>");
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
  const dir = join(MIGRATIONS_DIR, `${stamp}_${name}`);
  await mkdir(dir);
  await writeFile(join(dir, "migration.sql"), "");
  console.log(`Created ${join(dir, "migration.sql")}`);
}

if (import.meta.main) {
  const [command, name] = process.argv.slice(2);
  const databaseUrl = process.env.DATABASE_URL ?? "";
  try {
    if (command === "new") await createMigration(name);
    else if (!databaseUrl) throw new Error("DATABASE_URL is not set");
    else if (command === "wait") await waitForDatabase(databaseUrl);
    else await migrate(databaseUrl);
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
