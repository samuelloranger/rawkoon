import { beforeEach, describe, expect, it, mock } from "bun:test";
import { type FakeQuery, fakeTables } from "../../test/mocks/kysely";

type MediaRow = {
  id: number;
  type: string;
  tmdbId: number;
  status: string;
  downloadedEpisodeCount: number | null;
};

let mediaRow: MediaRow;
let pendingShowLevelGrabs = 0;

const writes: FakeQuery[] = [];
const grabCounts: FakeQuery[] = [];
const { db } = fakeTables({
  "select library_media": () => mediaRow,
  "select download_history": (q) => {
    grabCounts.push(q);
    return { n: pendingShowLevelGrabs };
  },
  "update library_media": (q) => {
    writes.push(q);
    return { id: 675 };
  },
});
mock.module("@rawkoon/api/db/kysely", () => ({ db }));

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
  return writes.at(-1)?.values.tmdb_status as string | undefined;
}

function statusWritten(): string | undefined {
  return writes.at(-1)?.values.status as string | undefined;
}

describe("syncLibraryShowEpisodes status reconciliation", () => {
  beforeEach(() => {
    writes.length = 0;
    grabCounts.length = 0;
    recheckRequestAvailable.mockClear();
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
    const where = grabCounts.at(-1)?.where;
    expect(where?.["episode_id is"]).toBeNull();
    expect(where?.failed).toBe(false);
    expect(where?.["completed_at is"]).toBeNull();
  });

  it("re-checks the show's request after the refresh", async () => {
    await syncLibraryShowEpisodes(675);
    expect(recheckRequestAvailable.mock.calls).toEqual([[675]]);
  });
});
