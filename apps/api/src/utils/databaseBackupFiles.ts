import { spawn } from "node:child_process";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { pgEnvFromUrl } from "@rawkoon/api/scripts/preMigrateBackup";
import type { DatabaseBackup, DatabaseBackupKind } from "@rawkoon/shared/types";

export const BACKUP_FILE_PATTERN =
  /^rawkoon-(pre-migrate|manual)-(\d{8}T\d{6}Z)-([A-Za-z0-9._+-]+)\.dump$/;
export const PENDING_RESTORE_FILE = ".restore-pending";

export class BackupInvalidNameError extends Error {
  constructor(name: string) {
    super(`Invalid backup name: ${name}`);
    this.name = "BackupInvalidNameError";
  }
}

export class BackupNotFoundError extends Error {
  constructor(name: string) {
    super(`Backup not found: ${name}`);
    this.name = "BackupNotFoundError";
  }
}

export class BackupInProgressError extends Error {
  constructor() {
    super("A database backup is already running");
    this.name = "BackupInProgressError";
  }
}

export type CommandRunner = (
  command: string,
  args: string[],
  env: Record<string, string>,
) => Promise<void>;

function defaultRunner(
  command: string,
  args: string[],
  pgEnv: Record<string, string>,
): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, ...pgEnv },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (err) => {
      reject(new Error(`${command} could not run: ${err.message}`));
    });
    child.on("close", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${command} exited ${code}: ${stderr.trim()}`));
    });
  });
}

export function isBackupFileName(name: string): boolean {
  return BACKUP_FILE_PATTERN.test(name);
}

function timestampFromStamp(stamp: string): string {
  return `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`;
}

export function describeBackupFile(
  name: string,
  sizeBytes: number,
): DatabaseBackup | null {
  const match = BACKUP_FILE_PATTERN.exec(name);
  if (!match) return null;
  return {
    name,
    kind: match[1] as DatabaseBackupKind,
    version: match[3],
    size_bytes: sizeBytes,
    created_at: timestampFromStamp(match[2]),
  };
}

export function manualBackupFileName(now: Date, version: string): string {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
  const safeVersion = version.replace(/[^A-Za-z0-9._+-]/g, "_") || "unknown";
  return `rawkoon-manual-${stamp}-${safeVersion}.dump`;
}

export function resolveBackupPath(dir: string, name: string): string {
  if (!isBackupFileName(name)) throw new BackupInvalidNameError(name);
  const root = resolve(dir);
  const path = resolve(root, name);
  if (!path.startsWith(`${root}${sep}`)) {
    throw new BackupInvalidNameError(name);
  }
  return path;
}

export async function requireBackupFile(
  dir: string,
  name: string,
): Promise<string> {
  const path = resolveBackupPath(dir, name);
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new BackupNotFoundError(name);
  } catch (err) {
    if (err instanceof BackupNotFoundError) throw err;
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new BackupNotFoundError(name);
    }
    throw err;
  }
  return path;
}

export async function listBackupFiles(dir: string): Promise<DatabaseBackup[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const backups: DatabaseBackup[] = [];
  for (const name of names) {
    if (!isBackupFileName(name)) continue;
    try {
      const info = await stat(join(dir, name));
      if (!info.isFile()) continue;
      const backup = describeBackupFile(name, info.size);
      if (backup) backups.push(backup);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
  }
  return backups.sort(
    (a, b) =>
      b.created_at.localeCompare(a.created_at) || b.name.localeCompare(a.name),
  );
}

export async function createBackupFile({
  dir,
  databaseUrl,
  version,
  now = new Date(),
  run = defaultRunner,
}: {
  dir: string;
  databaseUrl: string;
  version: string;
  now?: Date;
  run?: CommandRunner;
}): Promise<DatabaseBackup> {
  if (!databaseUrl) throw new Error("DATABASE_URL is not set");
  const name = manualBackupFileName(now, version);
  await mkdir(dir, { recursive: true });
  const target = resolveBackupPath(dir, name);
  const partial = `${target}.partial`;
  try {
    await run("pg_dump", ["-Fc", "-f", partial], pgEnvFromUrl(databaseUrl));
    await rename(partial, target);
  } catch (err) {
    await rm(partial, { force: true }).catch(() => {});
    throw err;
  }
  const info = await stat(target);
  const backup = describeBackupFile(name, info.size);
  if (!backup) throw new Error(`Unexpected backup file name: ${name}`);
  return backup;
}

function pendingRestorePath(dir: string): string {
  return join(resolve(dir), PENDING_RESTORE_FILE);
}

export async function getPendingRestore(dir: string): Promise<string | null> {
  let raw: string;
  try {
    raw = await readFile(pendingRestorePath(dir), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  const name = raw.trim();
  return isBackupFileName(name) ? name : null;
}

export async function schedulePendingRestore(
  dir: string,
  name: string,
): Promise<void> {
  await requireBackupFile(dir, name);
  await mkdir(dir, { recursive: true });
  const marker = pendingRestorePath(dir);
  const tmp = `${marker}.tmp`;
  await writeFile(tmp, `${name}\n`, { encoding: "utf8", mode: 0o600 });
  await rename(tmp, marker);
}

export async function cancelPendingRestore(dir: string): Promise<boolean> {
  try {
    await rm(pendingRestorePath(dir));
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}

export async function applyPendingRestore({
  dir,
  databaseUrl,
  run = defaultRunner,
}: {
  dir: string;
  databaseUrl: string;
  run?: CommandRunner;
}): Promise<string | null> {
  const name = await getPendingRestore(dir);
  if (!name) return null;
  const dumpPath = await requireBackupFile(dir, name);
  if (!databaseUrl) throw new Error("DATABASE_URL is not set");
  await run(
    "pg_restore",
    ["--clean", "--if-exists", "--no-owner", dumpPath],
    pgEnvFromUrl(databaseUrl),
  );
  await rm(pendingRestorePath(dir), { force: true });
  return name;
}
