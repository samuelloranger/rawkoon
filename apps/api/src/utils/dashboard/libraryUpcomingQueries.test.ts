import { describe, expect, it, mock } from "bun:test";
import type { DashboardUpcomingItem } from "@rawkoon/api/types/dashboardUpcoming";
import { fakeDb, type FakeQuery } from "../../../test/mocks/prisma8";

const episodeRows = [
  {
    season: 1,
    episode: 1,
    mediaId: 7,
    airDate: "2026-01-05",
    monitored: true,
    media: {
      tmdbId: 42,
      id: 7,
      title: "Show",
      posterUrl: null,
      overview: null,
    },
  },
  {
    season: 1,
    episode: 2,
    mediaId: 7,
    airDate: "2026-01-05",
    monitored: true,
    media: {
      tmdbId: 42,
      id: 7,
      title: "Show",
      posterUrl: null,
      overview: null,
    },
  },
];

const movieRows = [
  {
    id: 3,
    tmdbId: 100,
    type: "movie",
    title: "In window",
    posterUrl: null,
    overview: null,
    monitored: true,
    digitalReleaseDate: new Date("2026-01-10T12:00:00.000Z"),
  },
  {
    id: 4,
    tmdbId: 101,
    type: "movie",
    title: "After window",
    posterUrl: null,
    overview: null,
    monitored: true,
    digitalReleaseDate: new Date("2026-03-01T00:00:00.000Z"),
  },
];

const { db } = fakeDb({
  LibraryEpisode: {
    all: (q: FakeQuery) => {
      expect(q.orderBy).toEqual([{ field: "airDate", dir: "asc" }]);
      expect(q.include).toEqual(["media"]);
      return episodeRows;
    },
  },
  LibraryMedia: {
    all: (q: FakeQuery) => movieRows.filter(q.matches),
  },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));

const { attachLibraryIds, collectLibraryUpcoming } = await import(
  "./libraryUpcoming"
);

describe("collectLibraryUpcoming on Prisma 8", () => {
  it("keys episodes by their string air date and merges one show's day", async () => {
    const items = await collectLibraryUpcoming("2026-01-01", "2026-01-31");
    const tv = items.filter((i) => i.media_type === "tv");
    expect(tv).toHaveLength(1);
    expect(tv[0]).toMatchObject({
      id: "tv-42-2026-01-05",
      release_date: "2026-01-05",
      season_number: 1,
      episode_number: 1,
      episode_number_end: 2,
      episode_count: 2,
    });
  });

  it("keeps only movies whose digital release falls in the window", async () => {
    const items = await collectLibraryUpcoming("2026-01-01", "2026-01-31");
    expect(items.filter((i) => i.media_type === "movie")).toEqual([
      expect.objectContaining({
        id: "movie-100",
        release_date: "2026-01-10",
        title: "In window",
      }),
    ]);
  });
});

describe("attachLibraryIds on Prisma 8", () => {
  it("fills library_id for matching tmdb ids and leaves the rest", async () => {
    const item = (id: string): DashboardUpcomingItem => ({
      id,
      title: id,
      media_type: "movie",
      release_date: null,
      poster_url: null,
      backdrop_url: null,
      overview: null,
      tmdb_url: "",
      providers: [],
      library_id: null,
      season_number: null,
      episode_number: null,
    });
    const out = await attachLibraryIds([item("movie-100"), item("movie-999")]);
    expect(out.map((i) => i.library_id)).toEqual([3, null]);
  });
});
