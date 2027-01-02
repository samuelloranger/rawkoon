import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseBackup } from "@rawkoon/shared/types";

let current: { id: string; is_admin: boolean } | null = null;
mock.module("@rawkoon/api/middleware/auth", () => ({
  resolveUser: async () => current,
}));

const PRE: DatabaseBackup = {
  name: "rawkoon-pre-migrate-20261118T010203Z-v1.2.3.dump",
  kind: "pre-migrate",
  version: "v1.2.3",
  size_bytes: 12,
  created_at: "2026-11-18T01:02:03Z",
};
const MANUAL: DatabaseBackup = {
  name: "rawkoon-manual-20261119T040506Z-v1.3.0.dump",
  kind: "manual",
  version: "v1.3.0",
  size_bytes: 5,
  created_at: "2026-11-19T04:05:06Z",
};

const listDatabaseBackups = mock(
  async (): Promise<DatabaseBackup[]> => [MANUAL, PRE],
);
const getPendingDatabaseRestore = mock(
  async (): Promise<string | null> => null,
);
const createDatabaseBackup = mock(async (): Promise<DatabaseBackup> => MANUAL);
const resolveDatabaseBackupDownload = mock(
  async (name: string) => `/tmp/${name}`,
);
const scheduleDatabaseRestore = mock(async (_name: string) => {});
const cancelDatabaseRestore = mock(async () => true);

mock.module("@rawkoon/api/services/admin/databaseBackups", () => ({
  listDatabaseBackups,
  getPendingDatabaseRestore,
  createDatabaseBackup,
  resolveDatabaseBackupDownload,
  scheduleDatabaseRestore,
  cancelDatabaseRestore,
}));

const { Hono } = await import("hono");
const { adminBackupRoutes } = await import("./adminBackupRoutes");
const { requireAdmin } = await import("@rawkoon/api/middleware/hono/auth");
const { BackupInProgressError, BackupNotFoundError } = await import(
  "@rawkoon/api/utils/databaseBackupFiles"
);

const app = new Hono().use("*", requireAdmin).route("/", adminBackupRoutes);

const base = "http://localhost";
const req = (path: string, init?: RequestInit) =>
  app.fetch(new Request(`${base}${path}`, init));

let tempDir = "";

describe("admin database backup routes", () => {
  beforeEach(async () => {
    current = { id: "admin", is_admin: true };
    listDatabaseBackups.mockClear();
    getPendingDatabaseRestore.mockClear();
    createDatabaseBackup.mockClear();
    resolveDatabaseBackupDownload.mockClear();
    resolveDatabaseBackupDownload.mockImplementation(
      async (name: string) => `${tempDir}/${name}`,
    );
    scheduleDatabaseRestore.mockClear();
    cancelDatabaseRestore.mockClear();
    listDatabaseBackups.mockImplementation(async () => [MANUAL, PRE]);
    getPendingDatabaseRestore.mockImplementation(async () => null);
    createDatabaseBackup.mockImplementation(async () => MANUAL);
    scheduleDatabaseRestore.mockImplementation(async () => {});
    cancelDatabaseRestore.mockImplementation(async () => true);
    if (!tempDir) {
      tempDir = await mkdtemp(join(tmpdir(), "rawkoon-backup-routes-"));
      await writeFile(join(tempDir, MANUAL.name), "hello");
    }
  });

  afterAll(async () => {
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  it("is 403 for a non-admin and 401 when signed out", async () => {
    current = { id: "member", is_admin: false };
    expect((await req("/backups")).status).toBe(403);
    expect(listDatabaseBackups).not.toHaveBeenCalled();
    current = null;
    expect((await req("/backups")).status).toBe(401);
    expect((await req("/backups", { method: "POST" })).status).toBe(401);
  });

  it("lists backups and the pending restore", async () => {
    getPendingDatabaseRestore.mockImplementation(async () => MANUAL.name);
    const res = await req("/backups");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      backups: [MANUAL, PRE],
      pending_restore: MANUAL.name,
    });
  });

  it("creates a manual backup and maps an in-flight backup to 409", async () => {
    const res = await req("/backups", { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ backup: MANUAL });

    createDatabaseBackup.mockImplementationOnce(async () => {
      throw new BackupInProgressError();
    });
    const busy = await req("/backups", { method: "POST" });
    expect(busy.status).toBe(409);
  });

  it("downloads a valid backup with attachment headers", async () => {
    const res = await req(`/backups/${MANUAL.name}/download`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toBe(
      `attachment; filename="${MANUAL.name}"`,
    );
    expect(await res.text()).toBe("hello");
  });

  it("rejects invalid backup names and missing backups on download", async () => {
    const invalid = await req("/backups/..%2Fetc%2Fpasswd/download");
    expect(invalid.status).toBe(400);
    expect(resolveDatabaseBackupDownload).not.toHaveBeenCalled();

    resolveDatabaseBackupDownload.mockImplementationOnce(async () => {
      throw new BackupNotFoundError(MANUAL.name);
    });
    const missing = await req(`/backups/${MANUAL.name}/download`);
    expect(missing.status).toBe(404);
  });

  it("schedules, cancels and validates restores", async () => {
    const ok = await req(`/backups/${MANUAL.name}/restore`, { method: "POST" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ scheduled: true, backup: MANUAL.name });
    expect(scheduleDatabaseRestore).toHaveBeenCalledWith(MANUAL.name);

    const invalid = await req("/backups/not-a-dump/restore", {
      method: "POST",
    });
    expect(invalid.status).toBe(400);

    scheduleDatabaseRestore.mockImplementationOnce(async () => {
      throw new BackupNotFoundError(MANUAL.name);
    });
    const missing = await req(`/backups/${MANUAL.name}/restore`, {
      method: "POST",
    });
    expect(missing.status).toBe(404);

    const cancelled = await req("/backups/restore", { method: "DELETE" });
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toEqual({ cancelled: true });
  });
});
