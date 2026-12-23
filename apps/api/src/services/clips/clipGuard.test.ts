import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type FakeQuery, fakeDb } from "../../../test/mocks/prisma8";

const base = await mkdtemp(join(tmpdir(), "clipguard-"));
Bun.env.IMAGE_STORAGE_DIR = join(base, "data", "images");
const root = join(base, "data", "clips");
await mkdir(root, { recursive: true });

let settingsRow: Record<string, unknown> | null = null;
let fileHits: string[] = []; // tracked media file paths
let rawHit = false;
const { db } = fakeDb(
  {
    MediaSettings: { first: () => settingsRow },
    MediaFile: {
      first: (q: FakeQuery) =>
        fileHits.some((p) => q.matches({ filePath: p })) ? { id: 1 } : null,
    },
  },
  { query: () => (rawHit ? [{ id: 1 }] : []) },
);
mock.module("@rawkoon/api/db/client", () => ({ db }));

const { assertClipsRootSafe, ClipSafetyError } = await import(
  "@rawkoon/api/services/clips/clipGuard"
);

afterAll(() => rm(base, { recursive: true, force: true }));
beforeEach(() => {
  settingsRow = { id: 1, moviesLibraryPath: join(base, "media", "movies") };
  fileHits = [];
  rawHit = false;
  for (const k of ["MEDIA_PATH_FROM", "MEDIA_PATH_TO", "MEDIA_PATH_REMAP"])
    delete Bun.env[k];
});

const refuses = () =>
  expect(assertClipsRootSafe()).rejects.toBeInstanceOf(ClipSafetyError);

describe("assertClipsRootSafe", () => {
  it("passes for a clips folder away from every media location", async () => {
    await mkdir(join(base, "media", "movies"), { recursive: true });
    await expect(assertClipsRootSafe()).resolves.toBeUndefined();
  });

  it("covers every media-settings column whose name contains Path", async () => {
    const schema = await readFile(
      join(import.meta.dir, "../../../prisma/schema.prisma"),
      "utf8",
    );
    const block =
      /model MediaSettings \{([\s\S]*?)\n\}/.exec(schema)?.[1] ?? "";
    const columns = [...block.matchAll(/^\s+(\w*Path\w*)\s/gm)].map(
      (m) => m[1] as string,
    );
    expect(columns.length).toBeGreaterThanOrEqual(5);
    for (const column of columns) {
      for (const overlap of [root, join(root, "sub"), join(base, "data")]) {
        settingsRow = { id: 1, [column]: overlap };
        await refuses();
      }
    }
  });

  it("refuses the filesystem root and top-level directories", async () => {
    Bun.env.IMAGE_STORAGE_DIR = "/images";
    await refuses();
    Bun.env.IMAGE_STORAGE_DIR = join(base, "data", "images");
  });

  it("refuses MEDIA_PATH env roots, including remap pairs", async () => {
    Bun.env.MEDIA_PATH_TO = join(base, "data");
    await refuses();
    delete Bun.env.MEDIA_PATH_TO;
    Bun.env.MEDIA_PATH_REMAP = `/x:${root}`;
    await refuses();
  });

  it("refuses the transcode temp dir and its ancestors", async () => {
    Bun.env.IMAGE_STORAGE_DIR = join(tmpdir(), "rawkoon-transcode", "images");
    await refuses();
    Bun.env.IMAGE_STORAGE_DIR = join(base, "data", "images");
  });

  it("sees through a symlinked library path (realpath and inode)", async () => {
    const link = join(base, "linked-library");
    await symlink(root, link);
    settingsRow = { id: 1, moviesLibraryPath: link };
    await refuses();
  });

  it("refuses when a tracked media file is inside the clips folder", async () => {
    fileHits = [join(root, "clip.mkv")];
    await refuses();
  });

  it("reads _ and % in the folder name literally, not as LIKE wildcards", async () => {
    Bun.env.IMAGE_STORAGE_DIR = join(base, "data_x", "images");
    try {
      fileHits = [join(base, "dataXx", "clips", "a.mkv")];
      await expect(assertClipsRootSafe()).resolves.toBeUndefined();
      fileHits = [join(base, "data_x", "clips", "a.mkv")];
      await refuses();
    } finally {
      Bun.env.IMAGE_STORAGE_DIR = join(base, "data", "images");
    }
  });

  it("refuses when a tracked media file sits directly in a directory above", async () => {
    rawHit = true;
    await refuses();
  });
});
