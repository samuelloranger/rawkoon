import { beforeEach, describe, expect, it, mock } from "bun:test";
import { fakeDb, type FakeQuery } from "../../../test/mocks/prisma8";

let files: Array<{ filePath: string }> = [];
const mediaUpdate = mock(async (_arg: unknown) => ({}));
const mediaUpdateMany = mock(async (_arg: unknown) => ({ count: 2 }));
const episodeUpdate = mock(async (_arg: unknown) => ({}));
const episodeUpdateMany = mock(async (_arg: unknown) => ({ count: 1 }));
// The revert and sync-heal paths moved to the Prisma 8 client; their updates are recorded as { where, data }.
const revertMediaUpdate = mock(
  async (_arg: { where: FakeQuery; data: { status: string } }) => 1,
);
const revertEpisodeUpdate = mock(
  async (_arg: { where: FakeQuery; data: { status: string } }) => 1,
);

const { db } = fakeDb({
  DownloadHistory: { count: () => 0 },
  MediaFile: { all: () => files },
  LibraryMedia: {
    all: () => [{ id: 1 }],
    updateFirst: (data: { status: string }, q: FakeQuery) =>
      mediaUpdate({ where: q, data }),
    updateAll: (data: { status: string }, q: FakeQuery) =>
      revertMediaUpdate({ where: q, data }),
  },
  LibraryEpisode: {
    all: () => [{ id: 7, mediaId: 1 }],
    updateFirst: (data: { status: string }, q: FakeQuery) =>
      episodeUpdate({ where: q, data }),
    updateAll: (data: { status: string }, q: FakeQuery) =>
      revertEpisodeUpdate({ where: q, data }),
  },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));

mock.module("@rawkoon/api/db", () => ({
  prisma: {
    mediaFile: { findMany: async () => files },
    libraryMedia: {
      update: mediaUpdate,
      updateMany: mediaUpdateMany,
      findMany: async () => [{ id: 1 }],
    },
    libraryEpisode: {
      update: episodeUpdate,
      updateMany: episodeUpdateMany,
      findMany: async () => [{ id: 7, mediaId: 1 }],
    },
  },
}));
mock.module("@rawkoon/api/services/queueService", () => ({
  addJob: async () => {},
  QUEUE_NAMES: {},
  SCHEDULED_JOB_NAMES: {},
}));

const {
  resetMovieForManualSearch,
  resetEpisodeForManualSearch,
  retrySkippedEpisodes,
} = await import("./libraryGrabQueries");
const { updateLibraryStatus, setEpisodeStatus } = await import(
  "./libraryMetaMutations"
);
const { revertToWantedIfNoActiveGrabs } = await import(
  "@rawkoon/api/services/downloads/downloadOutcome"
);
const { healWantedWithFiles } = await import("./healWantedWithFiles");

// stat() succeeds for the test runner's own entry point.
const onDisk = [{ filePath: import.meta.path }];
const statusOf = (m: { mock: { calls: unknown[][] } }) =>
  (m.mock.calls[0]![0] as { data: { status: string } }).data.status;
const fileCheck = (q: FakeQuery) =>
  q.state.filters.find((f: { kind: string }) => f.kind === "exists") as
    | { notExists?: boolean }
    | undefined;

beforeEach(() => {
  files = [];
  for (const m of [
    mediaUpdate,
    mediaUpdateMany,
    episodeUpdate,
    episodeUpdateMany,
    revertMediaUpdate,
    revertEpisodeUpdate,
  ]) {
    m.mockClear();
  }
});

describe("writers that reopen a movie or episode", () => {
  it("manual-search reset keeps a movie with a file downloaded", async () => {
    files = onDisk;
    await resetMovieForManualSearch(1);
    expect(statusOf(revertMediaUpdate)).toBe("downloaded");
  });

  it("manual-search reset makes a movie without a file wanted", async () => {
    await resetMovieForManualSearch(1);
    expect(statusOf(revertMediaUpdate)).toBe("wanted");
  });

  it("manual-search reset never overwrites an in-flight grab", async () => {
    await resetMovieForManualSearch(1);
    await resetEpisodeForManualSearch(1, 7);
    for (const [m, id] of [
      [revertMediaUpdate, 1],
      [revertEpisodeUpdate, 7],
    ] as const) {
      const where = m.mock.calls[0]![0].where;
      expect(where.matches({ id, status: "downloading" })).toBe(false);
      expect(where.matches({ id, status: "upgrading" })).toBe(false);
      expect(where.matches({ id, status: "wanted" })).toBe(true);
    }
  });

  it("manual-search reset keeps an episode with a file downloaded", async () => {
    files = onDisk;
    await resetEpisodeForManualSearch(1, 7);
    expect(statusOf(revertEpisodeUpdate)).toBe("downloaded");
  });

  it("manual status wanted on a movie or episode with a file stays downloaded", async () => {
    files = onDisk;
    await updateLibraryStatus(1, "wanted");
    await setEpisodeStatus(1, 7, "wanted");
    expect(statusOf(mediaUpdate)).toBe("downloaded");
    expect(statusOf(episodeUpdate)).toBe("downloaded");
  });

  it("manual status skipped is untouched by a file", async () => {
    files = onDisk;
    await updateLibraryStatus(1, "skipped");
    expect(statusOf(mediaUpdate)).toBe("skipped");
  });

  it("reverting a failed grab restores downloaded when a file exists", async () => {
    files = onDisk;
    await revertToWantedIfNoActiveGrabs({ id: 9, mediaId: 1, episodeId: null });
    expect(statusOf(revertMediaUpdate)).toBe("downloaded");
    await revertToWantedIfNoActiveGrabs({ id: 9, mediaId: 1, episodeId: 7 });
    expect(statusOf(revertEpisodeUpdate)).toBe("downloaded");
  });

  it("reverting a failed grab makes an empty target wanted", async () => {
    await revertToWantedIfNoActiveGrabs({ id: 9, mediaId: 1, episodeId: null });
    expect(statusOf(revertMediaUpdate)).toBe("wanted");
  });

  it("the sync heal flips wanted rows whose file is on disk", async () => {
    files = onDisk;
    revertMediaUpdate.mockImplementationOnce(async () => 2);
    expect(await healWantedWithFiles()).toBe(3);
    const movieWhere = revertMediaUpdate.mock.calls[0]![0].where;
    expect(movieWhere.matches({ id: 1, status: "wanted" })).toBe(true);
    expect(movieWhere.matches({ id: 2, status: "wanted" })).toBe(false);
    expect(revertMediaUpdate.mock.calls[0]![0].data.status).toBe("downloaded");
    expect(statusOf(revertEpisodeUpdate)).toBe("downloaded");
  });

  it("the sync heal leaves a wanted row whose file is gone from disk", async () => {
    files = [{ filePath: "/nonexistent/stale.mkv" }];
    await healWantedWithFiles();
    for (const m of [revertMediaUpdate, revertEpisodeUpdate]) {
      expect(
        m.mock.calls[0]![0].where.matches({ id: 1, status: "wanted" }),
      ).toBe(false);
    }
  });

  it("retrying skipped episodes sends ones with files to downloaded", async () => {
    expect(await retrySkippedEpisodes(1, 2)).toBe(2);
    const sent = revertEpisodeUpdate.mock.calls.map((c) => c[0]);
    expect(sent).toHaveLength(2);
    // The relation filter is an EXISTS on media_files: NOT EXISTS for "none", EXISTS for "some".
    const withoutFiles = sent.find((c) => fileCheck(c.where)?.notExists);
    const withFiles = sent.find(
      (c) => fileCheck(c.where) && !fileCheck(c.where)?.notExists,
    );
    expect(withoutFiles?.data.status).toBe("wanted");
    expect(withFiles?.data.status).toBe("downloaded");
  });
});
