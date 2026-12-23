import { beforeEach, describe, expect, it, mock } from "bun:test";
import { dbModule } from "./mocks/prisma";
import { recordingEffects } from "./mocks/outcomeEffects";
import { fakeDb } from "./mocks/prisma8";

const DH = {
  mediaId: 42 as number | null,
  episodeId: null as number | null,
  season: null,
  bookEditionId: null as number | null,
  isUpgrade: false,
  torrentHash: "ab".repeat(20),
  releaseTitle: "Some.Release",
  indexer: "Nimbus",
};

const state = {
  dh: { ...DH },
  rejected: [] as Array<{ id: number; kind: string; reason: string }>,
  reverted: [] as Array<{ model: string; data: unknown }>,
  processed: 0,
  files: null as string[] | null,
  result: {
    success: false,
    reason: "No video file found",
    rejectKind: "no_content",
  } as Record<string, unknown>,
};

const revert = (model: string) => async (data: unknown) => {
  state.reverted.push({ model, data });
  return 1;
};

const { db } = fakeDb({
  DownloadHistory: {
    first: async () => state.dh,
    updateFirst: async () => ({ id: 1 }),
  },
  MediaSettings: { first: async () => ({ blockedExtensions: ["exe"] }) },
  LibraryMedia: { updateAll: revert("media") },
  LibraryEpisode: { updateAll: revert("episode") },
  BookEdition: { updateAll: revert("edition") },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));
mock.module("@rawkoon/api/db", () => dbModule({ prisma: {} }));
mock.module("@rawkoon/api/services/postProcessor/postProcessorSingle", () => ({
  postProcess: async () => {
    state.processed += 1;
    return state.result;
  },
}));
mock.module(
  "@rawkoon/api/services/postProcessor/postProcessorBookDownload",
  () => ({
    postProcessBookDownload: async () => ({ success: false, reason: "unused" }),
  }),
);
mock.module("@rawkoon/api/services/downloadClient/registry", () => ({
  resolveActiveAdapter: async () => ({
    adapter: { listFiles: async () => state.files },
  }),
}));
mock.module("@rawkoon/api/services/downloads/downloadJanitor", () => ({
  rejectRelease: async (dh: { id: number }, kind: string, reason: string) => {
    state.rejected.push({ id: dh.id, kind, reason });
  },
  findBlockedFileInTorrent: async (
    _h: string,
    exts: string[],
    a: { listFiles: () => Promise<string[] | null> },
  ) => {
    const files = await a.listFiles();
    return files?.find((f) => exts.some((e) => f.endsWith(`.${e}`))) ?? null;
  },
}));
const { finishPostProcess } = await import(
  "@rawkoon/api/services/downloads/downloadOutcome"
);

let effects = recordingEffects();

beforeEach(() => {
  state.dh = { ...DH };
  state.rejected = [];
  state.reverted = [];
  state.processed = 0;
  effects = recordingEffects();
  state.files = ["Some/Some.mkv"];
  state.result = {
    success: false,
    reason: "No video file found",
    rejectKind: "no_content",
  };
});

describe("finishPostProcess rejects", () => {
  it("routes a content failure to rejectRelease instead of a post-process-failed notice", async () => {
    await finishPostProcess(1, effects);
    expect(state.rejected).toEqual([
      { id: 1, kind: "import_rejected", reason: "No video file found" },
    ]);
    expect(effects.named("importFailed")).toHaveLength(0);
  });

  it("keeps environmental failures retryable", async () => {
    state.result = {
      success: false,
      reason: "Movies library path not configured",
    };
    await finishPostProcess(1, effects);
    expect(state.rejected).toEqual([]);
    expect(effects.named("importFailed")).toHaveLength(1);
  });

  it("rejects a blocked file before importing anything", async () => {
    state.files = ["Some/Some.mkv", "Some/setup.exe"];
    const out = await finishPostProcess(1, effects);
    expect(out.success).toBe(false);
    expect(state.rejected[0]).toMatchObject({ kind: "malware" });
  });

  it("evaluates the seed release after a successful import", async () => {
    state.result = { success: true, destinationPath: "/m/Some.mkv" };
    await finishPostProcess(1, effects);
    expect(effects.named("seedReleaseCheck")).toEqual([["ab".repeat(20)]]);
  });

  it("sends a rejected, non-upgrade title back to wanted so search moves on", async () => {
    await finishPostProcess(1, effects);
    expect(state.reverted).toContainEqual({
      model: "media",
      data: { status: "wanted" },
    });
  });

  it("leaves an upgrade's title alone — its old file is still there", async () => {
    state.dh = { ...DH, isUpgrade: true };
    await finishPostProcess(1, effects);
    expect(state.reverted).toEqual([]);
  });

  it("skips a row whose library item was removed, without notifying", async () => {
    state.dh = { ...DH, mediaId: null };
    const out = await finishPostProcess(1, effects);
    expect(out.success).toBe(true);
    expect(state.processed).toBe(0);
    expect(effects.named("importFailed")).toHaveLength(0);
    expect(state.rejected).toEqual([]);
  });
});
