import { beforeEach, describe, expect, it, mock } from "bun:test";
import { fakeTables, type FakeQuery } from "./mocks/kysely";
import { recordingEffects } from "./mocks/outcomeEffects";

const DH = {
  media_id: 42 as number | null,
  episode_id: null as number | null,
  season: null,
  book_edition_id: null as number | null,
  is_upgrade: false,
  torrent_hash: "ab".repeat(20),
  release_title: "Some.Release",
  indexer: "Nimbus",
};

const state = {
  dh: { ...DH },
  rejected: [] as Array<{ id: number; kind: string; reason: string }>,
  reverted: [] as Array<{ model: string; data: unknown }>,
  processed: 0,
  files: null as string[] | null,
  mediaType: "movie",
  showHasFile: false,
  throws: false,
  result: {
    success: false,
    reason: "No video file found",
    rejectKind: "no_content",
  } as Record<string, unknown>,
};

// The status each revert wrote; updated_at is set by every write and left out.
const revert = (model: string) => (q: FakeQuery) => {
  state.reverted.push({ model, data: { status: q.values.status } });
  return { id: 1 };
};

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select download_history": () => state.dh,
    "update download_history": () => ({ id: 1 }),
    "select library_media": () => ({ id: 42, type: state.mediaType }),
    "select media_files": ({ where }) =>
      state.showHasFile && where.media_id === 42 ? { id: 7 } : null,
    "select media_settings": () => ({ blocked_extensions: ["exe"] }),
    "update library_media": revert("media"),
    "update library_episodes": revert("episode"),
    "update book_editions": revert("edition"),
  }).db,
}));
mock.module("@rawkoon/api/services/postProcessor/postProcessorSingle", () => ({
  postProcess: async () => {
    state.processed += 1;
    if (state.throws) throw new Error("disk full");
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
  state.mediaType = "movie";
  state.showHasFile = false;
  state.throws = false;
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
    state.dh = { ...DH, is_upgrade: true };
    await finishPostProcess(1, effects);
    expect(state.reverted).toEqual([]);
  });

  it("skips a row whose library item was removed, without notifying", async () => {
    state.dh = { ...DH, media_id: null };
    const out = await finishPostProcess(1, effects);
    expect(out.success).toBe(true);
    expect(state.processed).toBe(0);
    expect(effects.named("importFailed")).toHaveLength(0);
    expect(state.rejected).toEqual([]);
  });
});

describe("finishPostProcess on a season pack that imports nothing", () => {
  const refused = { success: false, reason: "Season pack numbering mismatch" };
  const toWanted = { model: "media", data: { status: "wanted" } };

  beforeEach(() => {
    state.mediaType = "show";
    state.result = refused;
  });

  it("takes a show with no file back to wanted", async () => {
    await finishPostProcess(1, effects);
    expect(state.reverted).toEqual([toWanted]);
    expect(effects.named("importFailed")).toHaveLength(1);
  });

  it("does the same when the import throws", async () => {
    state.throws = true;
    await finishPostProcess(1, effects);
    expect(state.reverted).toEqual([toWanted]);
  });

  it("keeps a show that already holds episodes downloaded", async () => {
    state.showHasFile = true;
    await finishPostProcess(1, effects);
    expect(state.reverted).toEqual([]);
  });

  it("keeps it downloaded on a rejected release too", async () => {
    state.showHasFile = true;
    state.result = { ...refused, rejectKind: "no_content" };
    await finishPostProcess(1, effects);
    expect(state.reverted).toEqual([]);
  });

  it("applies to a show whose pack held a blocked file", async () => {
    state.files = ["Some/setup.exe"];
    await finishPostProcess(1, effects);
    expect(state.reverted).toEqual([toWanted]);
  });

  it("leaves a movie alone on a retryable failure", async () => {
    state.mediaType = "movie";
    await finishPostProcess(1, effects);
    expect(state.reverted).toEqual([]);
  });
});
