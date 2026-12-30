import { beforeEach, describe, expect, it, mock } from "bun:test";
import { libraryEventBus } from "@rawkoon/api/services/libraryEvents";
import { fakeTables, type FakeQuery } from "./mocks/kysely";
import { makeNotifyLibraryEventsMock } from "./mocks/notifyLibraryEvents";

const addTorrent = mock(async () => ({ hash: "resolvedhash" }));
const downloadHistoryUpdate = mock((_q: FakeQuery) => undefined);
const holdsDropped = mock((_q: FakeQuery) => undefined);
const mediaUpdate = mock((_q: FakeQuery) => undefined);
let mediaType = "movie";

const { db } = fakeTables({
  "select library_media": () => ({ type: mediaType }),
  "delete pending_releases": (q) => {
    holdsDropped(q);
    return null;
  },
  // No active grab for this target: the duplicate-grab guard sees no rows.
  "insert download_history": () => ({ id: 123 }),
  "update download_history": (q) => {
    downloadHistoryUpdate(q);
    return { id: 123 };
  },
  "update library_media": (q) => {
    mediaUpdate(q);
    return { id: 1 };
  },
});
mock.module("@rawkoon/api/db/kysely", () => ({ db }));

mock.module("@rawkoon/api/workers/notifyLibraryEvents", () =>
  makeNotifyLibraryEventsMock(),
);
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
    holdsDropped.mockClear();
    mediaType = "movie";
  });

  it.each([
    ["show", "Show Complete Series 1080p", 1],
    ["show", "Show S01 1080p", 1],
    ["show", "Show S01E02 1080p", 0],
    ["movie", "Movie 2024 1080p", 0],
  ])("drops a held release for a %s grab of %s", async (type, title, count) => {
    mediaType = type;
    const { grabRelease } = await import(
      "@rawkoon/api/services/mediaGrabber/mediaGrabberGrab"
    );
    const result = await grabRelease({
      mediaId: 1,
      episodeId: title.includes("E02") ? 5 : undefined,
      downloadUrl:
        "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
      releaseTitle: title,
    });
    expect(result.grabbed).toBe(true);
    expect(holdsDropped).toHaveBeenCalledTimes(count);
    if (count > 0) {
      expect(holdsDropped.mock.calls[0]?.[0].where).toEqual({
        target_key: "m:1",
      });
    }
  });

  it("keeps the held release when the grab fails", async () => {
    mediaType = "show";
    addTorrent.mockImplementationOnce(async () => {
      throw new Error("client down");
    });
    const { grabRelease } = await import(
      "@rawkoon/api/services/mediaGrabber/mediaGrabberGrab"
    );
    const result = await grabRelease({
      mediaId: 1,
      downloadUrl:
        "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
      releaseTitle: "Show Complete Series 1080p",
    });
    expect(result.grabbed).toBe(false);
    expect(holdsDropped).not.toHaveBeenCalled();
  });

  it("ends a pending upgrade when the grab fails", async () => {
    mediaUpdate.mockClear();
    addTorrent.mockImplementationOnce(async () => {
      throw new Error("client down");
    });
    const { grabRelease } = await import(
      "@rawkoon/api/services/mediaGrabber/mediaGrabberGrab"
    );
    await grabRelease({
      mediaId: 1,
      downloadUrl:
        "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
      releaseTitle: "Movie 2024 1080p",
    });

    expect(mediaUpdate).toHaveBeenCalledTimes(1);
    expect(mediaUpdate.mock.calls[0]?.[0].values).toMatchObject({
      status: "downloaded",
    });
  });

  it("tells open pages that a download started", async () => {
    const updated: number[] = [];
    const listen = (e: { mediaId: number }) => updated.push(e.mediaId);
    libraryEventBus.on("update", listen);
    const { grabRelease } = await import(
      "@rawkoon/api/services/mediaGrabber/mediaGrabberGrab"
    );
    await grabRelease({
      mediaId: 1,
      downloadUrl:
        "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
      releaseTitle: "Movie 2024 1080p",
    });
    libraryEventBus.off("update", listen);
    expect(updated).toEqual([1]);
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
