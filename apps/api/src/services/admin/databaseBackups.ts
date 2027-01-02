import { loadConfig } from "@rawkoon/api/config";
import { getAppVersion } from "@rawkoon/api/services/versionService";
import {
  BackupInProgressError,
  cancelPendingRestore as cancelPendingRestoreFile,
  createBackupFile,
  getPendingRestore,
  listBackupFiles,
  requireBackupFile,
  schedulePendingRestore,
} from "@rawkoon/api/utils/databaseBackupFiles";
import type { DatabaseBackup } from "@rawkoon/shared/types";

function backupDir(): string {
  return loadConfig().DB_BACKUP_DIR;
}

export async function listDatabaseBackups(): Promise<DatabaseBackup[]> {
  return listBackupFiles(backupDir());
}

export async function getPendingDatabaseRestore(): Promise<string | null> {
  return getPendingRestore(backupDir());
}

export async function resolveDatabaseBackupDownload(
  name: string,
): Promise<string> {
  return requireBackupFile(backupDir(), name);
}

let backupInFlight = false;

export async function createDatabaseBackup(): Promise<DatabaseBackup> {
  if (backupInFlight) throw new BackupInProgressError();
  backupInFlight = true;
  try {
    const { DATABASE_URL } = loadConfig();
    if (!DATABASE_URL) throw new Error("DATABASE_URL is not set");
    return await createBackupFile({
      dir: backupDir(),
      databaseUrl: DATABASE_URL,
      version: getAppVersion(),
    });
  } finally {
    backupInFlight = false;
  }
}

export async function scheduleDatabaseRestore(name: string): Promise<void> {
  await schedulePendingRestore(backupDir(), name);
}

export async function cancelDatabaseRestore(): Promise<boolean> {
  return cancelPendingRestoreFile(backupDir());
}
