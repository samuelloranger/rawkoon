import { afterEach, describe, expect, it } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyPendingRestore,
  BackupInvalidNameError,
  BackupNotFoundError,
  cancelPendingRestore,
  createBackupFile,
  describeBackupFile,
  getPendingRestore,
  isBackupFileName,
  listBackupFiles,
  manualBackupFileName,
  PENDING_RESTORE_FILE,
  resolveBackupPath,
  schedulePendingRestore,
} from "./databaseBackupFiles";

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "rawkoon-backup-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

const PRE = "rawkoon-pre-migrate-20261118T010203Z-v1.2.3+1-main.4.dump";
const MANUAL = "rawkoon-manual-20261119T040506Z-v1.3.0.dump";

describe("backup file names", () => {
  it("accepts pre-migrate and manual dumps and rejects anything else", () => {
    expect(isBackupFileName(PRE)).toBe(true);
    expect(isBackupFileName(MANUAL)).toBe(true);
    expect(isBackupFileName("../rawkoon-manual-20261119T040506Z-v1.dump")).toBe(
      false,
    );
    expect(isBackupFileName("rawkoon-other-20261119T040506Z-v1.dump")).toBe(
      false,
    );
    expect(
      isBackupFileName("rawkoon-manual-20261119T040506Z-v1.dump.partial"),
    ).toBe(false);
    expect(isBackupFileName("notes.txt")).toBe(false);
  });

  it("describes the kind, version and UTC timestamp", () => {
    expect(describeBackupFile(PRE, 42)).toEqual({
      name: PRE,
      kind: "pre-migrate",
      version: "v1.2.3+1-main.4",
      size_bytes: 42,
      created_at: "2026-11-18T01:02:03Z",
    });
    expect(describeBackupFile(MANUAL, 7)?.kind).toBe("manual");
    expect(describeBackupFile("nope.dump", 7)).toBeNull();
  });

  it("builds a UTC, filesystem-safe manual file name", () => {
    expect(
      manualBackupFileName(
        new Date("2026-11-18T01:02:03.456Z"),
        "v1.2.3+1-main.4",
      ),
    ).toBe("rawkoon-manual-20261118T010203Z-v1.2.3+1-main.4.dump");
    expect(manualBackupFileName(new Date(0), "a/b c")).toBe(
      "rawkoon-manual-19700101T000000Z-a_b_c.dump",
    );
  });

  it("resolves only names inside the backup directory", () => {
    expect(resolveBackupPath("/backups", MANUAL)).toBe(`/backups/${MANUAL}`);
    expect(() => resolveBackupPath("/backups", "../etc/passwd")).toThrow(
      BackupInvalidNameError,
    );
  });
});

describe("listBackupFiles", () => {
  it("returns an empty list when the directory does not exist", async () => {
    expect(await listBackupFiles("/definitely/not/a/real/dir")).toEqual([]);
  });

  it("lists only valid dump files, newest first", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, PRE), "old");
    await writeFile(join(dir, MANUAL), "newer");
    await writeFile(join(dir, "random.txt"), "ignore");
    await mkdir(join(dir, "rawkoon-manual-20261120T000000Z-v9.dump"));

    const backups = await listBackupFiles(dir);
    expect(backups.map((b) => b.name)).toEqual([MANUAL, PRE]);
    expect(backups[0].size_bytes).toBe(5);
    expect(backups[1].version).toBe("v1.2.3+1-main.4");
  });
});

describe("createBackupFile", () => {
  it("dumps to a partial file then renames it into place", async () => {
    const dir = await tempDir();
    const calls: Array<{
      cmd: string;
      args: string[];
      env: Record<string, string>;
    }> = [];
    const backup = await createBackupFile({
      dir,
      databaseUrl: "postgresql://user:pass@db:5432/rawkoon",
      version: "v2.0.0",
      now: new Date("2026-11-18T01:02:03.456Z"),
      run: async (cmd, args, env) => {
        calls.push({ cmd, args, env });
        await writeFile(args[2], "dump bytes");
      },
    });

    expect(backup.name).toBe("rawkoon-manual-20261118T010203Z-v2.0.0.dump");
    expect(backup.size_bytes).toBe(10);
    expect(backup.kind).toBe("manual");
    expect(calls).toHaveLength(1);
    expect(calls[0].cmd).toBe("pg_dump");
    expect(calls[0].args.slice(0, 2)).toEqual(["-Fc", "-f"]);
    expect(calls[0].env.PGDATABASE).toBe("rawkoon");
    expect(await stat(join(dir, backup.name))).toBeDefined();
    expect((await stat(dir)).isDirectory()).toBe(true);
    await expect(stat(`${join(dir, backup.name)}.partial`)).rejects.toThrow();
  });

  it("removes the partial file and rethrows when pg_dump fails", async () => {
    const dir = await tempDir();
    await expect(
      createBackupFile({
        dir,
        databaseUrl: "postgresql://user:pass@db:5432/rawkoon",
        version: "v2.0.0",
        now: new Date("2026-11-18T01:02:03.456Z"),
        run: async (_cmd, args) => {
          await writeFile(args[2], "partial");
          throw new Error("disk full");
        },
      }),
    ).rejects.toThrow("disk full");
    await expect(
      stat(join(dir, "rawkoon-manual-20261118T010203Z-v2.0.0.dump")),
    ).rejects.toThrow();
    await expect(
      stat(join(dir, "rawkoon-manual-20261118T010203Z-v2.0.0.dump.partial")),
    ).rejects.toThrow();
  });
});

describe("pending restore marker", () => {
  it("schedules, reads and cancels a restore for an existing backup", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, MANUAL), "dump");

    expect(await getPendingRestore(dir)).toBeNull();
    await schedulePendingRestore(dir, MANUAL);
    expect(await getPendingRestore(dir)).toBe(MANUAL);
    expect(await readFile(join(dir, PENDING_RESTORE_FILE), "utf8")).toBe(
      `${MANUAL}\n`,
    );
    expect(await cancelPendingRestore(dir)).toBe(true);
    expect(await getPendingRestore(dir)).toBeNull();
    expect(await cancelPendingRestore(dir)).toBe(false);
  });

  it("refuses a missing or invalid backup", async () => {
    const dir = await tempDir();
    await expect(schedulePendingRestore(dir, MANUAL)).rejects.toBeInstanceOf(
      BackupNotFoundError,
    );
    await expect(
      schedulePendingRestore(dir, "../escape.dump"),
    ).rejects.toBeInstanceOf(BackupInvalidNameError);
  });

  it("ignores a corrupt marker", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, PENDING_RESTORE_FILE), "../escape.dump\n");
    expect(await getPendingRestore(dir)).toBeNull();
  });
});

describe("applyPendingRestore", () => {
  it("does nothing when no restore is scheduled", async () => {
    const dir = await tempDir();
    let called = false;
    const restored = await applyPendingRestore({
      dir,
      databaseUrl: "postgresql://user:pass@db:5432/rawkoon",
      run: async () => {
        called = true;
      },
    });
    expect(restored).toBeNull();
    expect(called).toBe(false);
  });

  it("restores the dump and clears the marker", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, MANUAL), "dump");
    await schedulePendingRestore(dir, MANUAL);
    const calls: Array<{ cmd: string; args: string[] }> = [];

    const restored = await applyPendingRestore({
      dir,
      databaseUrl: "postgresql://user:pass@db:5432/rawkoon",
      run: async (cmd, args) => {
        calls.push({ cmd, args });
      },
    });

    expect(restored).toBe(MANUAL);
    expect(calls).toHaveLength(1);
    expect(calls[0].cmd).toBe("pg_restore");
    expect(calls[0].args).toEqual([
      "--clean",
      "--if-exists",
      "--no-owner",
      join(dir, MANUAL),
    ]);
    expect(await getPendingRestore(dir)).toBeNull();
  });

  it("keeps the marker when pg_restore fails", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, MANUAL), "dump");
    await schedulePendingRestore(dir, MANUAL);

    await expect(
      applyPendingRestore({
        dir,
        databaseUrl: "postgresql://user:pass@db:5432/rawkoon",
        run: async () => {
          throw new Error("pg_restore exited 1: corrupt dump");
        },
      }),
    ).rejects.toThrow("corrupt dump");
    expect(await getPendingRestore(dir)).toBe(MANUAL);
  });
});
