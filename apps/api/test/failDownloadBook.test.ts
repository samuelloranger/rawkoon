import { beforeEach, describe, expect, it, mock } from "bun:test";
import { recordingEffects } from "./mocks/outcomeEffects";
import { fakeDb } from "./mocks/prisma8";

const { db } = fakeDb({
  DownloadHistory: {
    updateFirst: async () => ({ id: 5 }),
    count: async () => 0,
  },
  LibraryMedia: {
    updateAll: async () => 0,
    updateFirst: async () => ({ id: 42 }),
  },
  LibraryEpisode: {
    updateAll: async () => 0,
    updateFirst: async () => ({ id: 1 }),
  },
  BookEdition: {
    updateAll: async () => 1,
    first: async () => ({ bookId: 3 }),
  },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));
mock.module("@rawkoon/api/db", () => ({
  prisma: {
    mediaFile: { findMany: async () => [] },
  },
}));
mock.module("@rawkoon/api/services/downloads/downloadJanitor", () => ({
  rejectRelease: async () => {},
  findBlockedFileInTorrent: async () => null,
}));
mock.module("@rawkoon/api/services/downloadClient/registry", () => ({
  resolveActiveAdapter: async () => null,
}));

const { failDownload } = await import(
  "@rawkoon/api/services/downloads/downloadOutcome"
);

let effects = recordingEffects();
beforeEach(() => {
  effects = recordingEffects();
});

describe("failDownload for a book grab", () => {
  it("tells admins, keyed to the grab, so its notice never stays at Grabbed", async () => {
    await failDownload(
      {
        id: 5,
        mediaId: null,
        episodeId: null,
        bookEditionId: 11,
        isUpgrade: true,
      },
      "torrent missing from download client",
      effects,
    );

    expect(effects.named("importFailed")).toEqual([
      [
        {
          downloadHistoryId: 5,
          reason: "torrent missing from download client",
          mediaId: null,
          episodeId: null,
          bookEditionId: 11,
          isUpgrade: true,
        },
      ],
    ]);
    expect(effects.named("downloadFailed")).toHaveLength(0);
  });

  it("sends the media notice, not the book one, for a media grab", async () => {
    await failDownload(
      { id: 6, mediaId: 42, episodeId: null },
      "stalled",
      effects,
    );

    expect(effects.named("downloadFailed")).toEqual([
      [
        {
          mediaId: 42,
          downloadHistoryId: 6,
          episodeId: null,
          reason: "stalled",
        },
      ],
    ]);
    expect(effects.named("importFailed")).toHaveLength(0);
  });
});
