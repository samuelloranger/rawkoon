import { beforeEach, describe, expect, it, mock } from "bun:test";
import { dbModule } from "./mocks/prisma";
import { fakeTables, type FakeQuery } from "./mocks/kysely";
import { makeNotifyLibraryEventsMock } from "./mocks/notifyLibraryEvents";

const addTorrent = mock(async () => ({ hash: "resolvedhash" }));
const downloadHistoryUpdate = mock((_q: FakeQuery) => undefined);

const { db } = fakeTables({
  "select library_media": () => ({ type: "movie" }),
  // No active grab for this target: the duplicate-grab guard sees no rows.
  "insert download_history": () => ({ id: 123 }),
  "update download_history": (q) => {
    downloadHistoryUpdate(q);
    return { id: 123 };
  },
  "update library_media": () => ({ id: 1 }),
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
      addTorrent,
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

describe("grabRelease via adapter", () => {
  beforeEach(() => {
    addTorrent.mockClear();
    downloadHistoryUpdate.mockClear();
  });

  it("adds a magnet with the download-history tag and stores returned hash", async () => {
    const { grabRelease } = await import(
      "@rawkoon/api/services/mediaGrabber/mediaGrabberGrab"
    );

    const result = await grabRelease({
      mediaId: 1,
      downloadUrl:
        "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
      releaseTitle: "Movie 2024 1080p",
    });

    expect(result).toEqual({
      grabbed: true,
      releaseTitle: "Movie 2024 1080p",
    });
    expect(addTorrent).toHaveBeenCalledTimes(1);
    expect(addTorrent.mock.calls[0]?.[0]).toMatchObject({
      tag: "rawkoon-dh-123",
      category: "rawkoon-movies",
      magnetOrUrl:
        "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
    });
    const hashWrite = downloadHistoryUpdate.mock.calls[0]?.[0];
    expect(hashWrite?.where).toMatchObject({ id: 123 });
    expect(hashWrite?.values).toEqual({ torrent_hash: "resolvedhash" });
  });
});
