import { beforeEach, describe, expect, it, mock } from "bun:test";
import { fakeTables } from "./mocks/kysely";
import { recordingEffects } from "./mocks/outcomeEffects";

// Every book outcome of finishPostProcess must tell the notifier whether the
// grab was an upgrade, including the path where post-processing throws.

const state = {
  dh: {
    media_id: null as number | null,
    episode_id: null as number | null,
    season: null,
    book_edition_id: 11 as number | null,
    is_upgrade: true,
    torrent_hash: null as string | null,
    release_title: "Some.Release.M4B",
    indexer: "Nimbus",
  },
  bookResult: { success: true } as Record<string, unknown> | Error,
};

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select download_history": () => state.dh,
    "update download_history": () => ({ id: 1 }),
    "select media_settings": () => ({ blocked_extensions: [] }),
  }).db,
}));
mock.module("@rawkoon/api/services/postProcessor/postProcessorSingle", () => ({
  postProcess: async () => ({ success: false, reason: "unused" }),
}));
mock.module(
  "@rawkoon/api/services/postProcessor/postProcessorBookDownload",
  () => ({
    postProcessBookDownload: async () => {
      if (state.bookResult instanceof Error) throw state.bookResult;
      return state.bookResult;
    },
  }),
);
mock.module("@rawkoon/api/services/downloadClient/registry", () => ({
  resolveActiveAdapter: async () => null,
}));
const { finishPostProcess } = await import(
  "@rawkoon/api/services/downloads/downloadOutcome"
);

let effects = recordingEffects();

beforeEach(() => {
  state.dh.is_upgrade = true;
  state.bookResult = { success: true };
  effects = recordingEffects();
});

describe("finishPostProcess book upgrade notices", () => {
  it("flags a successful upgrade import", async () => {
    await finishPostProcess(1, effects);
    expect(effects.named("bookDownloaded")).toEqual([[11, true, 1]]);
  });

  it("flags an upgrade whose import failed", async () => {
    state.bookResult = {
      success: false,
      reason: "Every candidate file failed to import",
    };
    await finishPostProcess(1, effects);
    expect(effects.named("importFailed")).toEqual([
      [
        {
          downloadHistoryId: 1,
          reason: "Every candidate file failed to import",
          mediaId: null,
          episodeId: null,
          bookEditionId: 11,
          isUpgrade: true,
        },
      ],
    ]);
  });

  it("flags an upgrade whose post-processing threw", async () => {
    state.bookResult = new Error("disk unavailable");
    await finishPostProcess(1, effects);
    expect(effects.named("importFailed")).toEqual([
      [
        {
          downloadHistoryId: 1,
          reason: "disk unavailable",
          mediaId: null,
          episodeId: null,
          bookEditionId: 11,
          isUpgrade: true,
        },
      ],
    ]);
  });

  it("leaves a first grab unflagged", async () => {
    state.dh.is_upgrade = false;
    await finishPostProcess(1, effects);
    expect(effects.named("bookDownloaded")).toEqual([[11, false, 1]]);
  });
});
