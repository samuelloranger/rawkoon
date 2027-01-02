export type DatabaseBackupKind = "pre-migrate" | "manual";

export interface DatabaseBackup {
  name: string;
  kind: DatabaseBackupKind;
  version: string;
  size_bytes: number;
  created_at: string;
}

export interface DatabaseBackupsResponse {
  backups: DatabaseBackup[];
  pending_restore: string | null;
}

export interface CreateDatabaseBackupResponse {
  backup: DatabaseBackup;
}

export interface RestoreDatabaseBackupResponse {
  scheduled: boolean;
  backup: string;
}
