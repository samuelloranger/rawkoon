import { Hono } from "hono";
import {
  badRequest,
  conflict,
  loggedServerError,
  notFound,
  ok,
} from "@rawkoon/api/errors";
import type { Env } from "@rawkoon/api/honoEnv";
import {
  cancelDatabaseRestore,
  createDatabaseBackup,
  getPendingDatabaseRestore,
  listDatabaseBackups,
  resolveDatabaseBackupDownload,
  scheduleDatabaseRestore,
} from "@rawkoon/api/services/admin/databaseBackups";
import {
  BackupInProgressError,
  BackupInvalidNameError,
  BackupNotFoundError,
  isBackupFileName,
} from "@rawkoon/api/utils/databaseBackupFiles";
import type {
  CreateDatabaseBackupResponse,
  DatabaseBackupsResponse,
  RestoreDatabaseBackupResponse,
} from "@rawkoon/shared/types";

// Mounted under /api/admin; requireAdmin is applied at the admin parent.
export const adminBackupRoutes = new Hono<Env>()
  .get("/backups", async () => {
    try {
      const [backups, pendingRestore] = await Promise.all([
        listDatabaseBackups(),
        getPendingDatabaseRestore(),
      ]);
      const body: DatabaseBackupsResponse = {
        backups,
        pending_restore: pendingRestore,
      };
      return ok(body);
    } catch (error) {
      return loggedServerError("Failed to list database backups", error);
    }
  })

  .post("/backups", async () => {
    try {
      const backup = await createDatabaseBackup();
      const body: CreateDatabaseBackupResponse = { backup };
      return ok(body);
    } catch (error) {
      if (error instanceof BackupInProgressError) {
        return conflict(error.message);
      }
      return loggedServerError("Failed to create database backup", error);
    }
  })

  .get("/backups/:name/download", async (c) => {
    const name = c.req.param("name");
    if (!isBackupFileName(name)) return badRequest("Invalid backup name");
    try {
      const path = await resolveDatabaseBackupDownload(name);
      const file = Bun.file(path);
      return new Response(file, {
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename="${name}"`,
          "Content-Length": String(file.size),
        },
      });
    } catch (error) {
      if (error instanceof BackupInvalidNameError) {
        return badRequest("Invalid backup name");
      }
      if (error instanceof BackupNotFoundError) {
        return notFound("Backup not found");
      }
      return loggedServerError("Failed to download database backup", error);
    }
  })

  .post("/backups/:name/restore", async (c) => {
    const name = c.req.param("name");
    if (!isBackupFileName(name)) return badRequest("Invalid backup name");
    try {
      await scheduleDatabaseRestore(name);
      const body: RestoreDatabaseBackupResponse = {
        scheduled: true,
        backup: name,
      };
      return ok(body);
    } catch (error) {
      if (error instanceof BackupInvalidNameError) {
        return badRequest("Invalid backup name");
      }
      if (error instanceof BackupNotFoundError) {
        return notFound("Backup not found");
      }
      return loggedServerError("Failed to schedule database restore", error);
    }
  })

  .delete("/backups/restore", async () => {
    try {
      const cancelled = await cancelDatabaseRestore();
      return ok({ cancelled });
    } catch (error) {
      return loggedServerError("Failed to cancel database restore", error);
    }
  });
