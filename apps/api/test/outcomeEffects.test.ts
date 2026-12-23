import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { fakeDb, type FakeQuery } from "./mocks/prisma8";

// The production adapter picks the book or media failure notice by row target.
const calls: { name: string; args: unknown[] }[] = [];
const record =
  (name: string) =>
  async (...args: unknown[]) => {
    calls.push({ name, args });
  };

mock.module("@rawkoon/api/workers/notifyBookEvents", () => ({
  notifyAdminsBookImportFailed: record("bookImportFailed"),
  notifyAdminsBookDownloaded: record("bookDownloaded"),
}));
mock.module("@rawkoon/api/workers/notifyLibraryEvents", () => ({
  notifyAdminsPostProcessFailed: record("postProcessFailed"),
  notifyAdminsLibraryDownloadFailed: record("libraryDownloadFailed"),
}));

const looked: Array<{ model: string; id: unknown }> = [];
let mediaRow: Record<string, unknown> | null = null;
const { db } = fakeDb({
  LibraryMedia: {
    first: async (q: FakeQuery) => {
      looked.push({ model: "LibraryMedia", id: q.eq.id });
      return mediaRow;
    },
  },
  LibraryEpisode: {
    first: async (q: FakeQuery) => {
      looked.push({ model: "LibraryEpisode", id: q.eq.id });
      return { season: 2, episode: 5 };
    },
  },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));

const { productionOutcomeEffects } = await import(
  "@rawkoon/api/services/downloads/outcomeEffects"
);
const { libraryEventBus } = await import("@rawkoon/api/services/libraryEvents");

afterAll(() => {
  mock.restore();
});

beforeEach(() => {
  calls.length = 0;
  looked.length = 0;
  mediaRow = null;
});

describe("productionOutcomeEffects.importFailed", () => {
  it("sends the book notice for a book row", async () => {
    await productionOutcomeEffects.importFailed({
      downloadHistoryId: 1,
      reason: "bad file",
      mediaId: null,
      episodeId: null,
      bookEditionId: 9,
      isUpgrade: true,
    });
    expect(calls).toEqual([
      { name: "bookImportFailed", args: [9, "bad file", true, 1] },
    ]);
  });

  it("sends the media notice for a media row", async () => {
    await productionOutcomeEffects.importFailed({
      downloadHistoryId: 1,
      reason: "bad file",
      mediaId: 4,
      episodeId: 7,
      bookEditionId: null,
      isUpgrade: false,
    });
    expect(calls).toEqual([
      { name: "postProcessFailed", args: [1, "bad file", 4, 7] },
    ]);
  });
});

describe("productionOutcomeEffects.importLanded", () => {
  it("announces the show title from the overrides and the episode's own season", async () => {
    mediaRow = {
      title: "Show",
      type: "show",
      posterUrl: null,
      overrides: { title: "Override" },
    };
    const landed: unknown[] = [];
    const onLanded = (ev: unknown) => landed.push(ev);
    libraryEventBus.on("landed", onLanded);
    try {
      await productionOutcomeEffects.importLanded({
        mediaId: 4,
        episodeId: 7,
        season: 9,
        episodeCount: null,
      });
    } finally {
      libraryEventBus.off("landed", onLanded);
    }
    expect(looked).toEqual([
      { model: "LibraryMedia", id: 4 },
      { model: "LibraryEpisode", id: 7 },
    ]);
    expect(landed).toEqual([
      expect.objectContaining({
        mediaId: 4,
        mediaType: "tv",
        title: "Override",
        posterUrl: null,
        season: 2,
        episode: 5,
        episodeCount: null,
      }),
    ]);
  });

  it("announces nothing when the library item is gone", async () => {
    mediaRow = null;
    const landed: unknown[] = [];
    const onLanded = (ev: unknown) => landed.push(ev);
    libraryEventBus.on("landed", onLanded);
    try {
      await productionOutcomeEffects.importLanded({
        mediaId: 4,
        episodeId: 7,
        season: null,
        episodeCount: null,
      });
    } finally {
      libraryEventBus.off("landed", onLanded);
    }
    expect(looked).toEqual([{ model: "LibraryMedia", id: 4 }]);
    expect(landed).toEqual([]);
  });
});
