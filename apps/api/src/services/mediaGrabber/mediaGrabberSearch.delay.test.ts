import { beforeEach, describe, expect, it, mock } from "bun:test";
import { fakeKysely } from "../../../test/mocks/kysely";
import { dbModule } from "../../../test/mocks/prisma";

let profile: Record<string, unknown> | null = null;
// Only the search's own reads answer; pending_releases writes are counted, not stored.
const { db, queries } = fakeKysely(({ sql }) => {
  if (sql.includes('"library_media"'))
    return [
      {
        title: "Show",
        year: 2020,
        type: "tv",
        searchTitle: null,
        originalTitle: null,
      },
    ];
  if (sql.includes('"library_episodes"')) return [{ season: 2, episode: 5 }];
  if (sql.includes('"quality_profiles"')) return profile ? [profile] : [];
  return [];
});
const pendingWrites = (verb: "insert into" | "delete from") =>
  queries.filter((q) => q.sql.startsWith(`${verb} "pending_releases"`));
mock.module("@rawkoon/api/db/kysely", () => ({ db }));
mock.module("@rawkoon/api/db", () => dbModule({ prisma: {} }));

const recent = new Date(Date.now() - 5 * 60_000).toISOString();
const releaseAt = (res: number, publishedAt: string | null) => ({
  guid: `g${res}`,
  title: `Show.S02E05.${res}p.WEB-DL-GRP`,
  magnetUrl: `magnet:?xt=${res}`,
  downloadUrl: null,
  sizeBytes: 1e9,
  seeders: 10,
  indexer: "idx",
  rejected: false,
  freeleech: false,
  publishedAt,
});

let searchReleases = [releaseAt(720, recent)];
mock.module("@rawkoon/api/services/indexerManager", () => ({
  getActiveIndexerManager: async () => ({
    search: async () => ({ releases: searchReleases }),
  }),
}));

const grabRelease = mock(
  async (_o: unknown) =>
    ({ grabbed: true, releaseTitle: "x" }) as
      | { grabbed: true; releaseTitle: string }
      | { grabbed: false; reason: string },
);
mock.module("@rawkoon/api/services/mediaGrabber/mediaGrabberGrab", () => ({
  grabRelease,
}));
mock.module("@rawkoon/api/services/aiProvider/client", () => ({
  pickReleaseWithAi: mock(async () => null),
  loadEnabledAiProviderConfig: mock(async () => null),
}));

const { searchAndGrab } = await import("./mediaGrabberSearch");

const profileRow = (over: Record<string, unknown> = {}) => ({
  minResolution: 720,
  cutoffResolution: null,
  preferredSources: [],
  preferredCodecs: [],
  preferredLanguages: [],
  prioritizedTrackers: [],
  preferTrackerOverQuality: false,
  maxSizeGb: null,
  requireHdr: false,
  preferHdr: false,
  minSeeders: 0,
  customFormats: [],
  grabDelayMinutes: 60,
  bypassDelayIfCutoffMet: true,
  ...over,
});

const base = {
  mediaId: 1,
  episodeId: 7,
  mediaType: "tv" as const,
  searchQuery: "Show S02E05",
  qualityProfileId: 1,
};

beforeEach(() => {
  grabRelease.mockClear();
  queries.length = 0;
  profile = profileRow();
  searchReleases = [releaseAt(720, recent)];
});

describe("searchAndGrab grab delay", () => {
  it("holds a scheduled grab inside the window and stores it as pending", async () => {
    const r = await searchAndGrab({ ...base, trigger: "scheduled" });
    expect(r).toMatchObject({ grabbed: false, delayed: true });
    expect(grabRelease).not.toHaveBeenCalled();
    expect(pendingWrites("insert into")).toHaveLength(1);
  });

  it("grabs at once when the profile delay is 0", async () => {
    profile = profileRow({ grabDelayMinutes: 0 });
    const r = await searchAndGrab({ ...base, trigger: "scheduled" });
    expect(r.grabbed).toBe(true);
    expect(pendingWrites("insert into")).toHaveLength(0);
    expect(pendingWrites("delete from")).toHaveLength(0);
  });

  it("never delays a manual search", async () => {
    const r = await searchAndGrab({ ...base, trigger: "manual_search" });
    expect(r.grabbed).toBe(true);
    expect(pendingWrites("insert into")).toHaveLength(0);
  });

  it("never delays an upgrade search", async () => {
    const r = await searchAndGrab({
      ...base,
      trigger: "scheduled",
      isUpgrade: true,
    });
    expect(r.grabbed).toBe(true);
  });

  it("bypasses the delay when the release meets the cutoff", async () => {
    profile = profileRow({ cutoffResolution: 720 });
    const r = await searchAndGrab({ ...base, trigger: "scheduled" });
    expect(r.grabbed).toBe(true);
    expect(pendingWrites("insert into")).toHaveLength(0);
  });

  it("grabs once the release is older than the window", async () => {
    searchReleases = [
      releaseAt(720, new Date(Date.now() - 120 * 60_000).toISOString()),
    ];
    const r = await searchAndGrab({ ...base, trigger: "scheduled" });
    expect(r.grabbed).toBe(true);
    expect(pendingWrites("delete from")).toHaveLength(1);
  });
});
