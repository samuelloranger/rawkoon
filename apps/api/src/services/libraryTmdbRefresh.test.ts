import { beforeEach, describe, expect, it, mock } from "bun:test";
import { fakeDb, type FakeQuery } from "../../test/mocks/prisma8";

type MediaRow = {
  id: number;
  type: string;
  tmdbId: number;
  status: string;
  downloadedEpisodeCount: number | null;
};

let mediaRow: MediaRow;
let pendingShowLevelGrabs = 0;

const update = mock(
  async (_q: FakeQuery, _data: Record<string, unknown>): Promise<unknown> => ({
    id: 675,
  }),
);
const executeRaw = mock(async (_sql: string, _params: unknown[]) => 1);
const dhCount = mock(async (_q: FakeQuery) => pendingShowLevelGrabs);

const { db } = fakeDb(
  {
    LibraryMedia: {
      first: () => mediaRow,
      updateFirst: (data, q) => update(q, data),
    },
    DownloadHistory: { count: (q) => dhCount(q) },
  },
  { execute: (sql, params) => executeRaw(sql, params) },
);

mock.module("@rawkoon/api/db/client", () => ({ db }));

const recheckRequestAvailable = mock(async (_mediaId: number) => {});
mock.module("@rawkoon/api/services/mediaRequestNotifications", () => ({
  recheckRequestAvailable,
}));

const realHelpers = await import("@rawkoon/api/utils/medias/libraryHelpers");

mock.module("@rawkoon/api/utils/medias/libraryHelpers", () => ({
  ...realHelpers,
  getLibraryTmdbApiKey: mock(async () => "tmdb-key"),
  tmdbApiFetch: mock(async () => ({ status: "Returning Series" })),
  upsertLibraryShowEpisodesFromTmdb: mock(async () => {}),
}));

const { syncLibraryShowEpisodes } = await import(
  "@rawkoon/api/services/libraryTmdbRefresh"
);

function tmdbStatusWritten(): string | undefined {
  const data = update.mock.calls.at(-1)?.[1] as
    | { tmdbStatus?: string }
    | undefined;
  return data?.tmdbStatus;
}

function statusWritten(): string | undefined {
  const data = update.mock.calls.at(-1)?.[1] as { status?: string } | undefined;
  return data?.status;
}

describe("syncLibraryShowEpisodes status reconciliation", () => {
  beforeEach(() => {
    update.mockClear();
    recheckRequestAvailable.mockClear();
    dhCount.mockClear();
    pendingShowLevelGrabs = 0;
    mediaRow = {
      id: 675,
      type: "show",
      tmdbId: 202555,
      status: "downloaded",
      downloadedEpisodeCount: 17,
    };
  });

  it("keeps a downloaded show downloaded and records its airing state in tmdbStatus", async () => {
    await syncLibraryShowEpisodes(675);
    expect(statusWritten()).toBeUndefined();
    expect(tmdbStatusWritten()).toBe("Returning Series");
  });

  it("heals a show latched on 'downloading' with no show-level grab in flight", async () => {
    mediaRow.status = "downloading";
    await syncLibraryShowEpisodes(675);
    expect(statusWritten()).toBe("downloaded");
    expect(tmdbStatusWritten()).toBe("Returning Series");
  });

  it("heals a latched show with no downloaded episodes back to 'wanted'", async () => {
    mediaRow.status = "downloading";
    mediaRow.downloadedEpisodeCount = 0;
    await syncLibraryShowEpisodes(675);
    expect(statusWritten()).toBe("wanted");
  });

  it("leaves 'downloading' alone while a show-level grab is still pending", async () => {
    mediaRow.status = "downloading";
    pendingShowLevelGrabs = 1;
    await syncLibraryShowEpisodes(675);
    expect(statusWritten()).toBeUndefined();
  });

  it("leaves 'upgrading' alone while a show-level grab is still pending", async () => {
    mediaRow.status = "upgrading";
    pendingShowLevelGrabs = 1;
    await syncLibraryShowEpisodes(675);
    expect(statusWritten()).toBeUndefined();
  });

  it("does not count episode-level grabs as a show-level grab", async () => {
    mediaRow.status = "downloading";
    await syncLibraryShowEpisodes(675);
    const arg = dhCount.mock.calls.at(-1)?.[0] as FakeQuery;
    expect(arg.eq.episodeId).toBeNull();
    expect(arg.eq.failed).toBe(false);
    expect(arg.eq.completedAt).toBeNull();
  });

  it("re-checks the show's request after the refresh", async () => {
    await syncLibraryShowEpisodes(675);
    expect(recheckRequestAvailable.mock.calls).toEqual([[675]]);
  });
});
