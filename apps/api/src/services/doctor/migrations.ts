import { sql } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import type { CheckOutcome } from "./status";

/** A `_prisma_migrations` row; timestamps arrive as Date (or string) over the wire. */
export interface AppliedMigrationRow {
  migration_name: string;
  finished_at: Date | string | null;
  rolled_back_at: Date | string | null;
}

const isApplied = (row: AppliedMigrationRow) =>
  row.finished_at !== null && row.rolled_back_at === null;

/**
 * Pure: compares applied rows with the shipped migration directories so the
 * doctor can name exactly which migrations are pending, rolled back, or failed.
 */
export function compareMigrations(
  rows: readonly AppliedMigrationRow[],
  migrationDirs: readonly string[],
): CheckOutcome {
  const finished = new Set(rows.filter(isApplied).map((r) => r.migration_name));
  const pending = migrationDirs.filter((dir) => !finished.has(dir));
  // A `migrate resolve --rolled-back` leaves the old row behind even after a
  // redeploy adds a finished one; a name with a finished row is healthy.
  const rolledBackOrFailed = [
    ...new Set(
      rows
        .filter((row) => !isApplied(row) && !finished.has(row.migration_name))
        .map((row) => row.migration_name),
    ),
  ];

  if (pending.length === 0 && rolledBackOrFailed.length === 0) {
    return {
      status: "ok",
      summary: `All ${migrationDirs.length} migrations are applied.`,
      fix: null,
    };
  }

  const parts: string[] = [];
  if (pending.length > 0) {
    parts.push(`${pending.length} pending (${pending.join(", ")})`);
  }
  if (rolledBackOrFailed.length > 0) {
    parts.push(
      `${rolledBackOrFailed.length} rolled back or unfinished (${rolledBackOrFailed.join(", ")})`,
    );
  }
  return {
    status: "warn",
    summary: `Migrations need attention: ${parts.join("; ")}.`,
    fix: "Restart the container: it applies pending migrations on startup, and its log names one that fails.",
  };
}

/** Applied migration rows, in the table Prisma introduced and `db/migrate.ts` keeps. */
export async function readAppliedMigrationRows(): Promise<
  AppliedMigrationRow[]
> {
  const { rows } = await sql<AppliedMigrationRow>`
    SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations
  `.execute(db);
  return rows;
}
