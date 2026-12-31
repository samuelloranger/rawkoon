import { describe, it, expect, mock, beforeEach } from "bun:test";
import { fakeTables } from "../../../test/mocks/kysely";

const findUniqueMedia = mock(async () => ({
  title: "Show",
  year: 2020 as number | null,
  type: "tv",
  searchTitle: null,
  originalTitle: null,
}));
const findUniqueEpisode = mock(async () => ({ season: 2, episode: 5 }));
const findManyBlocklist = mock(async () => [] as { releaseTitle: string }[]);

const { db } = fakeTables({
  "select library_media": () => findUniqueMedia(),
  "select library_episodes": () => findUniqueEpisode(),
  "select grab_blocklist": async () =>
    (await findManyBlocklist()).map((r) => ({ release_title: r.releaseTitle })),
});
mock.module("@rawkoon/api/db/kysely", () => ({ db }));
const release = (n: number, seeders: number) => ({
  title: `Show.S02E05.${n}.1080p.WEB-DL-GRP`,
  magnetUrl: `magnet:?xt=${n}`,
  downloadUrl: null,
  sizeBytes: 1e9,
  seeders,
  indexer: "idx",
  rejected: false,
  freeleech: false,
});

let searchReleases = [release(1, 50), release(2, 10)];
mock.module("@rawkoon/api/services/indexerManager", () => ({
  getActiveIndexerManager: async () => ({
    search: async () => ({ releases: searchReleases }),
  }),
}));

const grabRelease = mock(
  async (_o: {
    releaseTitle: string;
    aiPicked?: boolean;
    indexer?: string | null;
  }) =>
    ({ grabbed: true }) as
      | { grabbed: true; releaseTitle?: string }
      | { grabbed: false; reason: string },
);
mock.module("@rawkoon/api/services/mediaGrabber/mediaGrabberGrab", () => ({
  grabRelease,
}));

const aiConfig = { base_url: "http://x", model: "m" };
const pickReleaseWithAi = mock(
  async (..._a: unknown[]) => null as { release_key: string } | null,
);
const loadEnabledAiProviderConfig = mock(async () => aiConfig as unknown);
mock.module("@rawkoon/api/services/aiProvider/client", () => ({
  pickReleaseWithAi,
  loadEnabledAiProviderConfig,
}));

const { searchAndGrab } = await import("./mediaGrabberSearch");

const base = {
  mediaId: 1,
  episodeId: 7,
  mediaType: "tv" as const,
  searchQuery: "Show S02E05",
  qualityProfileId: null,
};

describe("searchAndGrab AI judge", () => {
  beforeEach(() => {
    grabRelease.mockClear();
    pickReleaseWithAi.mockClear();
    findManyBlocklist.mockClear();
    grabRelease.mockImplementation(async () => ({ grabbed: true }));
    // The movie suite re-points this mock for good, so restore the tv row.
    findUniqueMedia.mockImplementation(async () => ({
      title: "Show",
      year: 2020,
      type: "tv",
      searchTitle: null,
      originalTitle: null,
    }));
    searchReleases = [release(1, 50), release(2, 10)];
  });

  it("grabs the AI pick first with aiPicked and passes the ledger ctx", async () => {
    pickReleaseWithAi.mockImplementationOnce(async () => ({
      release_key: "1",
    }));
    await searchAndGrab({
      ...base,
      trigger: "scheduled",
      aiConfig: aiConfig as never,
    });
    expect(grabRelease.mock.calls[0]![0]).toMatchObject({
      releaseTitle: expect.stringContaining(".2."),
      aiPicked: true,
    });
    const [, media, list, ctx] = pickReleaseWithAi.mock.calls[0]! as never[];
    expect(ctx).toMatchObject({
      feature: "release_pick_search",
      trigger: "scheduled",
      mediaId: 1,
      classicTitle: expect.stringContaining("S02E05"),
    });
    expect(media).toMatchObject({ season: 2, episode: 5 });
    expect((list as { seeders: number }[]).map((r) => r.seeders)).toEqual([
      50, 10,
    ]);
  });

  it("reports aiPicked in the grabbed result only for the AI pick", async () => {
    pickReleaseWithAi.mockImplementationOnce(async () => ({
      release_key: "1",
    }));
    const picked = await searchAndGrab({
      ...base,
      aiConfig: aiConfig as never,
    });
    expect(picked).toMatchObject({ grabbed: true, aiPicked: true });

    const classic = await searchAndGrab({
      ...base,
      aiConfig: aiConfig as never,
    });
    expect(classic).toMatchObject({ grabbed: true, aiPicked: false });
  });

  it("grabs the picked row when two results share a download URL", async () => {
    searchReleases = [
      release(1, 50),
      { ...release(2, 10), magnetUrl: "magnet:?xt=1" },
    ];
    pickReleaseWithAi.mockImplementationOnce(async () => ({
      release_key: "1",
    }));
    await searchAndGrab({ ...base, aiConfig: aiConfig as never });
    expect(grabRelease.mock.calls[0]![0]).toMatchObject({
      releaseTitle: expect.stringContaining(".2."),
      aiPicked: true,
    });
  });

  it("keeps the classic path when the AI returns null", async () => {
    await searchAndGrab({ ...base, aiConfig: aiConfig as never });
    expect(grabRelease).toHaveBeenCalledTimes(1);
    expect(grabRelease.mock.calls[0]![0].aiPicked).toBe(false);
    expect(grabRelease.mock.calls[0]![0].releaseTitle).toContain(".1.");
  });

  it("breaks a score tie by seeders", async () => {
    searchReleases = [release(1, 10), release(2, 50)];
    await searchAndGrab({ ...base, aiConfig: null });
    expect(grabRelease.mock.calls[0]![0].releaseTitle).toContain(".2.");
  });

  it("records the release's indexer on the grab", async () => {
    await searchAndGrab({ ...base, aiConfig: aiConfig as never });
    expect(grabRelease.mock.calls[0]![0].indexer).toBe("idx");
  });

  it("does not call the AI with a single viable candidate", async () => {
    findManyBlocklist.mockImplementationOnce(async () => [
      { releaseTitle: release(1, 50).title },
    ]);
    await searchAndGrab({ ...base, aiConfig: aiConfig as never });
    expect(pickReleaseWithAi).not.toHaveBeenCalled();
  });

  it("falls back to classic order when the AI pick is blocklisted", async () => {
    pickReleaseWithAi.mockImplementationOnce(async () => ({
      release_key: "1",
    }));
    grabRelease.mockImplementationOnce(async () => ({
      grabbed: false,
      reason: "Blocklisted: hash",
      refusal: "blocklisted" as const,
    }));
    await searchAndGrab({ ...base, aiConfig: aiConfig as never });
    expect(grabRelease).toHaveBeenCalledTimes(2);
    expect(grabRelease.mock.calls[1]![0]).toMatchObject({ aiPicked: false });
    expect(grabRelease.mock.calls[1]![0].releaseTitle).toContain(".1.");
  });
});

describe("searchAndGrab for a movie", () => {
  const movieRelease = (title: string) => ({ ...release(1, 50), title });
  const searchMovie = () =>
    searchAndGrab({
      mediaId: 1,
      mediaType: "movie",
      searchQuery: "Scream 2022",
      qualityProfileId: null,
    });

  beforeEach(() => {
    grabRelease.mockClear();
    grabRelease.mockImplementation(async () => ({ grabbed: true }));
    findUniqueMedia.mockImplementation(async () => ({
      title: "Scream",
      year: 2022,
      type: "movie",
      searchTitle: null,
      originalTitle: null,
    }));
  });

  it.each([
    "Scream.7.2026.MULTi.1080p.WEBRip",
    "Scream.1996.MULTi.1080p.BluRay",
    "Scream.S01E05.1080p.WEB",
  ])("rejects %s for Scream (2022)", async (title) => {
    searchReleases = [movieRelease(title)];
    expect((await searchMovie()).grabbed).toBe(false);
    expect(grabRelease).not.toHaveBeenCalled();
  });

  it.each([
    "Scream.2022.MULTi.1080p.WEB",
    "Scream.2021.MULTi.1080p.WEB",
    "Scream.MULTi.1080p.WEB",
    "Scream.2022.Remastered.2025.1080p.BluRay",
    "Scream.1920x1080.BluRay",
  ])("accepts %s for Scream (2022)", async (title) => {
    searchReleases = [movieRelease(title)];
    expect((await searchMovie()).grabbed).toBe(true);
  });

  it.each([
    ["Blade Runner 2049", 2017, "Blade.Runner.2049.1080p.BluRay"],
    ["Blade Runner 2049", 2017, "Blade.Runner.2049.2017.1080p.BluRay"],
    ["Wonder Woman 1984", 2020, "Wonder.Woman.1984.1080p.WEB"],
    ["1981", 2009, "1981.2009.VFQ.1080p.WEBRip"],
    ["Scream", null, "Scream.1996.MULTi.1080p.BluRay"],
  ])("accepts a release of %s (%p) named %s", async (movie, year, title) => {
    findUniqueMedia.mockImplementation(async () => ({
      title: movie,
      year,
      type: "movie",
      searchTitle: null,
      originalTitle: null,
    }));
    searchReleases = [movieRelease(title)];
    expect((await searchMovie()).grabbed).toBe(true);
  });
});
