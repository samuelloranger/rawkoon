import { describe, it, expect, beforeEach, mock } from "bun:test";
import { dbModule } from "./mocks/prisma";
import { recordingEffects } from "./mocks/outcomeEffects";
import { fakeDb } from "./mocks/prisma8";

/**
 * A fresh, non-upgrade import emits a `landed` event for Home; a skip, an
 * upgrade or a failing lookup does not, and never breaks the import.
 */

const state: {
  dh: Record<string, unknown>;
  skipped: boolean;
  mediaThrows: boolean;
  overrides: Record<string, unknown> | null;
  landed: Record<string, unknown>[];
} = {
  dh: {},
  skipped: false,
  mediaThrows: false,
  overrides: null,
  landed: [],
};

mock.module("@rawkoon/api/db", () => dbModule({ prisma: {} }));

// The post-process queries and the landed lookups run on the Prisma 8 client.
const { db } = fakeDb({
  DownloadHistory: {
    first: async () => state.dh,
    updateFirst: async () => ({ id: 1 }),
  },
  MediaSettings: { first: async () => null },
  LibraryMedia: {
    first: async () => {
      if (state.mediaThrows) throw new Error("db down");
      return {
        title: "Some Show",
        year: 2024,
        type: "show",
        posterUrl: "/p.jpg",
        overrides: state.overrides,
      };
    },
  },
  LibraryEpisode: {
    first: async () => ({ season: 1, episode: 4 }),
  },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));

mock.module("@rawkoon/api/services/postProcessor/postProcessorSingle", () => ({
  postProcess: async () => ({
    success: true,
    destinationPath: "/tv/Some Show/S01E04.mkv",
    skipped: state.skipped,
  }),
}));

mock.module(
  "@rawkoon/api/services/postProcessor/postProcessorBookDownload",
  () => ({
    postProcessBookDownload: async () => ({ success: false, reason: "unused" }),
  }),
);

mock.module("@rawkoon/api/services/libraryEvents", () => ({
  emitLibraryUpdate: () => {},
  emitBookUpdate: () => {},
  emitSeedState: () => {},
  emitLibraryLanded: (arrival: Record<string, unknown>) => {
    state.landed.push(arrival);
  },
}));

mock.module("@rawkoon/api/services/downloads/downloadJanitor", () => ({
  rejectRelease: async () => {},
  findBlockedFileInTorrent: async () => null,
}));
mock.module("@rawkoon/api/services/downloadClient/registry", () => ({
  resolveActiveAdapter: async () => null,
}));

const { finishPostProcess } = await import(
  "@rawkoon/api/services/downloads/downloadOutcome"
);
const { productionOutcomeEffects } = await import(
  "@rawkoon/api/services/downloads/outcomeEffects"
);

let effects = recordingEffects();

beforeEach(() => {
  state.dh = {
    mediaId: 42,
    episodeId: 7,
    season: 1,
    bookEditionId: null,
    isUpgrade: false,
  };
  state.skipped = false;
  state.mediaThrows = false;
  state.overrides = null;
  state.landed = [];
  effects = recordingEffects();
});

describe("finishPostProcess landed event", () => {
  it("asks for an episode arrival of the imported row", async () => {
    await finishPostProcess(1, effects);
    expect(effects.named("importLanded")).toEqual([
      [{ mediaId: 42, episodeId: 7, season: 1, episodeCount: undefined }],
    ]);
  });

  it("re-checks the title's request after a successful import, skipped or not", async () => {
    await finishPostProcess(1, effects);
    state.skipped = true;
    await finishPostProcess(1, effects);
    expect(effects.named("requestAvailable")).toEqual([[42], [42]]);
  });

  it("finishes the import when the request re-check rejects", async () => {
    effects.requestAvailable = async () => {
      throw new Error("queue down");
    };
    const result = await finishPostProcess(1, effects);
    expect(result.success).toBe(true);
    expect(effects.named("mediaDownloaded")).toHaveLength(1);
  });

  it("emits nothing for a skipped import or an upgrade", async () => {
    state.skipped = true;
    await finishPostProcess(1, effects);
    state.skipped = false;
    state.dh = { ...state.dh, isUpgrade: true };
    await finishPostProcess(1, effects);
    expect(effects.named("importLanded")).toHaveLength(0);
  });

  it("finishes the import when the landed event rejects", async () => {
    effects.importLanded = async () => {
      throw new Error("events down");
    };
    const result = await finishPostProcess(1, effects);
    expect(result.success).toBe(true);
    expect(effects.named("mediaDownloaded")).toHaveLength(1);
    expect(effects.named("libraryScan")).toHaveLength(1);
  });

  it("still rescans the library when the seed check rejects", async () => {
    state.dh = { ...state.dh, torrentHash: "abc" };
    effects.seedReleaseCheck = async () => {
      throw new Error("client down");
    };
    const result = await finishPostProcess(1, effects);
    expect(result.success).toBe(true);
    expect(effects.named("libraryScan")).toHaveLength(1);
  });
});

describe("production landed adapter", () => {
  const ask = { mediaId: 42, episodeId: 7, season: 1, episodeCount: null };

  it("emits an episode arrival with its label and numbers", async () => {
    await productionOutcomeEffects.importLanded(ask);
    expect(state.landed).toEqual([
      {
        mediaId: 42,
        mediaType: "tv",
        title: "Some Show",
        posterUrl: "/p.jpg",
        season: 1,
        episode: 4,
        episodeCount: null,
      },
    ]);
  });

  it("uses the title and poster overrides when set", async () => {
    state.overrides = { title: "Custom", poster_url: "/custom.jpg" };
    await productionOutcomeEffects.importLanded(ask);
    expect(state.landed[0]).toMatchObject({
      title: "Custom",
      posterUrl: "/custom.jpg",
    });
  });

  it("never throws when the lookup fails", async () => {
    state.mediaThrows = true;
    await productionOutcomeEffects.importLanded(ask);
    expect(state.landed).toHaveLength(0);
  });
});
