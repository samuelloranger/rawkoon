import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dbModule } from "./mocks/prisma";
import { fakeTables, type FakeQuery } from "./mocks/kysely";
import { makeNotifyLibraryEventsMock } from "./mocks/notifyLibraryEvents";

const dir = mkdtempSync(join(tmpdir(), "grab-existing-"));
const onDisk = join(dir, "Movie (2024).mkv");
writeFileSync(onDisk, "x");

let mediaType = "movie";
let files: { filePath: string }[] = [];
const historyCreate = mock((_q: FakeQuery) => undefined);
const mediaUpdate = mock((_q: FakeQuery) => undefined);
const mediaFileFindMany = mock(async (..._: unknown[]) => files);
const { db } = fakeTables({
  "select media_files": () => mediaFileFindMany(),
  "select library_media": () => ({ type: mediaType }),
  "insert download_history": (q) => {
    historyCreate(q);
    return { id: 7 };
  },
  "update library_media": (q) => {
    mediaUpdate(q);
    return { id: 1 };
  },
  "update download_history": () => ({ id: 7 }),
});
mock.module("@rawkoon/api/db/kysely", () => ({ db }));

mock.module("@rawkoon/api/workers/notifyLibraryEvents", () =>
  makeNotifyLibraryEventsMock(),
);
mock.module("@rawkoon/api/db", () => dbModule({ prisma: {} }));
mock.module("@rawkoon/api/services/downloadClient/registry", () => ({
  buildAdapter: (type: string) => ({ type }),
  resolveActiveAdapter: async () => ({
    adapter: {
      type: "transmission",
      addTorrent: async () => ({ hash: "h" }),
      listTorrents: async () => [],
      getTorrent: async () => null,
      pause: async () => {},
      resume: async () => {},
      remove: async () => {},
      testConnection: async () => ({ ok: true }),
    },
    label: "rawkoon",
  }),
}));
mock.module("@rawkoon/api/services/mediaGrabber/mediaGrabberHelpers", () => ({
  checkBlocklist: async () => null,
  infoHashFromTorrentBuffer: () => null,
  prowlarrHeadersForTorrentUrl: async () => ({}),
  qbCategoryForLibraryType: () => "rawkoon-movies",
  qualityJsonValue: () => null,
}));
mock.module("@rawkoon/api/utils/activityLogs", () => ({
  logActivity: async () => {},
}));

const MAGNET = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567";

async function grab(extra: Record<string, unknown> = {}) {
  const { grabRelease } = await import(
    "@rawkoon/api/services/mediaGrabber/mediaGrabberGrab"
  );
  const result = await grabRelease({
    mediaId: 1,
    downloadUrl: MAGNET,
    releaseTitle: "Movie 2024 2160p",
    ...extra,
  });
  expect(result.grabbed).toBe(true);
  const isUpgrade = historyCreate.mock.calls[0]?.[0]?.values.is_upgrade;
  const status = mediaUpdate.mock.calls.at(-1)?.[0]?.values.status;
  return { isUpgrade, status };
}

describe("grabRelease over an existing library file", () => {
  beforeEach(() => {
    mediaType = "movie";
    files = [];
    historyCreate.mockClear();
    mediaUpdate.mockClear();
    mediaFileFindMany.mockClear();
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("flags a movie grab as an upgrade when its file is on disk", async () => {
    files = [{ filePath: onDisk }];
    expect(await grab()).toEqual({ isUpgrade: true, status: "upgrading" });
  });

  it("leaves it a plain grab when the recorded file is gone from disk", async () => {
    files = [{ filePath: join(dir, "missing.mkv") }];
    expect(await grab()).toEqual({ isUpgrade: false, status: "downloading" });
  });

  it("keeps an explicit upgrade without looking for files", async () => {
    expect(await grab({ isUpgrade: true })).toEqual({
      isUpgrade: true,
      status: "upgrading",
    });
    expect(mediaFileFindMany).not.toHaveBeenCalled();
  });

  it("never flags a season pack, which imports per episode", async () => {
    mediaType = "show";
    files = [{ filePath: onDisk }];
    const { isUpgrade } = await grab({
      season: 1,
      releaseTitle: "Show S01 2160p",
    });
    expect(isUpgrade).toBe(false);
    expect(mediaFileFindMany).not.toHaveBeenCalled();
  });
});
