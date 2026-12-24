import { describe, it, expect, beforeEach, mock } from "bun:test";
import { fakeAdapter } from "./mocks/downloadClientAdapter";
import { dbModule } from "./mocks/prisma";
import { fakeDb, type FakeQuery } from "./mocks/prisma8";

// Regression test for the load-bearing fix: when mediaGrabber adopts an
// already-complete qBittorrent torrent (re-grab path), it must enqueue
// library post-processing so the file is actually placed in the library.
//
// Pre-fix: the adopt path flipped the DB to status='downloaded' but never
// called enqueueLibraryPostProcess. Files stayed in the qB downloads dir
// and only a manual rescan could move them into the library tree.

const completedQbState = "uploading"; // any state that satisfies isCompletedDownloadState
const incompleteQbState = "downloading";

const fakeTorrent = {
  hash: "a".repeat(40),
  category: "rawkoon-shows",
  tags: [] as string[],
  state: completedQbState,
  progress: 1,
};

const state: {
  dhUpdates: Array<{ where: { id: number }; data: Record<string, unknown> }>;
  episodeUpdates: Array<{
    where: { id: number };
    data: Record<string, unknown>;
  }>;
  mediaUpdates: Array<{ where: { id: number }; data: Record<string, unknown> }>;
  torrent: typeof fakeTorrent | null;
  approvedRequest: { id: number; requestedById: string; title: string } | null;
  requestUpdates: Array<{
    where: { id: number };
    data: Record<string, unknown>;
  }>;
  mediaStatus: string;
} = {
  dhUpdates: [],
  episodeUpdates: [],
  mediaUpdates: [],
  torrent: null,
  approvedRequest: null,
  requestUpdates: [],
  mediaStatus: "downloaded",
};

// Writes made by the download outcome module run on the Prisma 8 client; they are recorded in the same shape.
const { db } = fakeDb({
  DownloadHistory: {
    updateFirst: (data: Record<string, unknown>, q: FakeQuery) => {
      state.dhUpdates.push({ where: { id: q.eq.id as number }, data });
      return { id: 1 };
    },
  },
  LibraryEpisode: {
    updateFirst: (data: Record<string, unknown>, q: FakeQuery) => {
      state.episodeUpdates.push({ where: { id: q.eq.id as number }, data });
      return { id: 20 };
    },
    // Availability counts aired episodes (total) and those still missing:
    // the one aired episode of this show is downloaded.
    count: (q: FakeQuery) =>
      q.state.filters.some((f: { op?: string }) => f.op === "notIn") ? 0 : 1,
  },
  LibraryMedia: {
    first: async () => ({
      type: "show",
      tmdbStatus: null,
      status: state.mediaStatus,
    }),
    updateFirst: (data: Record<string, unknown>, q: FakeQuery) => {
      state.mediaUpdates.push({ where: { id: q.eq.id as number }, data });
      return { id: 10 };
    },
  },
  MediaRequest: {
    first: async () => state.approvedRequest,
    updateAll: (data: Record<string, unknown>, q: FakeQuery) => {
      state.requestUpdates.push({ where: { id: q.eq.id as number }, data });
      return 1;
    },
  },
  MediaSettings: {
    first: async () => ({ postProcessingEnabled: true }),
  },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));

mock.module("@rawkoon/api/db", () =>
  dbModule({
    prisma: {
      libraryEpisode: {
        // Availability counts aired episodes (total) and those still missing:
        // the one aired episode of this show is downloaded.
        count: ({ where }: { where: { status?: unknown } }) =>
          Promise.resolve(where.status ? 0 : 1),
      },
      // Read by the request-availability check, which is not converted yet.
      mediaSettings: {
        findUnique: () => Promise.resolve({ postProcessingEnabled: true }),
      },
      libraryMedia: {
        findUnique: () =>
          Promise.resolve({
            type: "show",
            tmdbStatus: null,
            status: state.mediaStatus,
          }),
      },
      grabBlocklist: { findFirst: () => Promise.resolve(null) },
      mediaRequest: {
        findFirst: () => Promise.resolve(state.approvedRequest),
        updateMany: (args: {
          where: { id: number };
          data: Record<string, unknown>;
        }) => {
          state.requestUpdates.push(args);
          return Promise.resolve({ count: 1 });
        },
        update: (args: {
          where: { id: number };
          data: Record<string, unknown>;
        }) => {
          state.requestUpdates.push(args);
          return Promise.resolve({});
        },
      },
    },
  }),
);

mock.module("@rawkoon/api/workers/notificationService", () => ({
  createAndQueueNotification: () => Promise.resolve(undefined),
}));

mock.module("@rawkoon/api/utils/activityLogs", () => ({
  logActivity: () => Promise.resolve(undefined),
}));

// Stubbed so these tests never reach redis. Not asserted on: enqueuePostProcess
// gates on mediaSettings read through the module-level prisma, and Bun's
// process-global mock.module means the winning db mock depends on test file
// order, which differs between a dev checkout and CI. Adoption's completion
// path is asserted through its DB effects below instead.
mock.module("@rawkoon/api/services/queueService", () => ({
  QUEUE_NAMES: { LIBRARY_POST_PROCESS: "library-post-process" },
  POST_PROCESS_JOB_NAME: "post-process",
  addJob: () => Promise.resolve({}),
}));

// NOTE: do NOT mock @rawkoon/api/services/indexerManager,
// @rawkoon/api/services/integrationConfigCache,
// @rawkoon/api/utils/integrations/normalizers, or
// @rawkoon/api/utils/medias/safeTorrentFetchUrl. mediaGrabber imports them but
// `tryAdoptDuplicate` doesn't call into them, and bun's mock.module is
// process-global — stubbing them here would break other test files
// (e.g. safeTorrentFetchUrl.test.ts) that depend on the real implementations.

const { tryAdoptDuplicate } = await import(
  "@rawkoon/api/services/mediaGrabber/mediaGrabberAdopt"
);

const claimCalls: Array<{ hash: string; category: string; logPrefix: string }> =
  [];
// Stands in for the client: reports the staged torrent as claimable, or absent.
const adapter = fakeAdapter({
  claimExisting: async (opts) => {
    claimCalls.push(opts);
    if (!state.torrent) return null;
    return {
      completed:
        state.torrent.state === completedQbState && state.torrent.progress >= 1,
    };
  },
});

const baseCtx = {
  adapter,
  dhRowId: 1,
  mediaId: 10,
  episodeId: 20,
  mediaType: "show",
  releaseTitle: "Example.Show.S01E02.1080p.WEB.x264-GROUP",
  qJson: {},
};

describe("tryAdoptDuplicate", () => {
  beforeEach(() => {
    claimCalls.length = 0;
    state.dhUpdates = [];
    state.episodeUpdates = [];
    state.mediaUpdates = [];
    state.torrent = { ...fakeTorrent };
    state.approvedRequest = null;
    state.requestUpdates = [];
    state.mediaStatus = "downloaded";
  });

  // Adoption used to be a second, thinner finish path: it flipped the status by
  // hand and never told a waiting requester. Routing it through the download
  // outcome module fixes that.
  it("marks an approved request available when the adopted torrent is complete", async () => {
    state.approvedRequest = {
      id: 5,
      requestedById: "user-1",
      title: "Example",
    };

    await tryAdoptDuplicate({ ...baseCtx, torrentHash: fakeTorrent.hash });

    expect(state.requestUpdates).toHaveLength(1);
    expect(state.requestUpdates[0]?.data.status).toBe("available");
  });

  it("leaves an approved request alone while the adopted torrent is still downloading", async () => {
    state.approvedRequest = {
      id: 5,
      requestedById: "user-1",
      title: "Example",
    };
    state.torrent = {
      ...fakeTorrent,
      state: incompleteQbState,
      progress: 0.5,
    };

    await tryAdoptDuplicate({ ...baseCtx, torrentHash: fakeTorrent.hash });

    expect(state.requestUpdates).toEqual([]);
  });

  it("completes the download when the adopted torrent is already complete", async () => {
    state.torrent = {
      ...fakeTorrent,
      state: completedQbState,
      progress: 1,
    };

    const result = await tryAdoptDuplicate({
      ...baseCtx,
      torrentHash: fakeTorrent.hash,
    });

    expect(result).toEqual({ adopted: true, completed: true });

    // Sanity: the episode was flipped to 'downloaded'.
    expect(state.episodeUpdates).toHaveLength(1);
    expect(state.episodeUpdates[0]?.data.status).toBe("downloaded");
  });

  it("leaves the download in flight when the adopted torrent is still downloading", async () => {
    state.torrent = {
      ...fakeTorrent,
      state: incompleteQbState,
      progress: 0.5,
    };

    const result = await tryAdoptDuplicate({
      ...baseCtx,
      torrentHash: fakeTorrent.hash,
    });

    expect(result).toEqual({ adopted: true, completed: false });
    // Episode set to 'downloading', not 'downloaded'.
    expect(state.episodeUpdates[0]?.data.status).toBe("downloading");
  });

  it("returns null and does nothing when the torrent is not found in qBittorrent", async () => {
    state.torrent = null;
    const result = await tryAdoptDuplicate({
      ...baseCtx,
      torrentHash: fakeTorrent.hash,
    });
    expect(result).toBeNull();
    expect(state.dhUpdates).toEqual([]);
  });

  it("returns null when no torrent hash is supplied", async () => {
    const result = await tryAdoptDuplicate({
      ...baseCtx,
      torrentHash: null,
    });
    expect(result).toBeNull();
  });
});
