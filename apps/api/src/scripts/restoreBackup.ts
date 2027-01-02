/**
 * Apply a database restore scheduled from Settings. Run by entrypoint.sh before
 * migrations; the marker is removed only after pg_restore succeeds.
 *
 * Env: DATABASE_URL (required), DB_BACKUP_DIR (default /app/data/backups).
 */
import { applyPendingRestore } from "@rawkoon/api/utils/databaseBackupFiles";

async function main(): Promise<void> {
  const dir = process.env.DB_BACKUP_DIR?.trim() || "/app/data/backups";
  const databaseUrl = process.env.DATABASE_URL ?? "";
  const restored = await applyPendingRestore({ dir, databaseUrl });
  if (restored) console.log(`Restored database from ${restored}.`);
}

if (import.meta.main) {
  try {
    await main();
  } catch (err) {
    console.error(
      `ERROR: database restore failed: ${err instanceof Error ? err.message : err}`,
    );
    process.exit(1);
  }
}
