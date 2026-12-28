import { describe, expect, it, mock } from "bun:test";
import { fakeTables } from "../../../test/mocks/kysely";

const byTypeStatus = [
  { type: "movie", status: "downloaded", tmdbStatus: null, count: 4 },
  { type: "movie", status: "wanted", tmdbStatus: null, count: 2 },
  { type: "show", status: "downloaded", tmdbStatus: "Ended", count: 3 },
  {
    type: "show",
    status: "downloaded",
    tmdbStatus: "Returning Series",
    count: 5,
  },
  {
    type: "show",
    status: "downloaded",
    tmdbStatus: "In Production",
    count: 1,
  },
  {
    type: "show",
    status: "downloaded",
    tmdbStatus: "Returning Series",
    count: 0,
  },
  {
    type: "show",
    status: "wanted",
    tmdbStatus: "Returning Series",
    count: 6,
  },
];

const { db } = fakeTables({
  // The first query groups every row; the second counts only shows.
  "select library_media": (q) =>
    q.where.type === "show"
      ? [{ tmdbStatus: "Returning Series", count: 11 }]
      : byTypeStatus,
});
mock.module("@rawkoon/api/db/kysely", () => ({ db }));

const { getLibraryStatsWithDisk } = await import("./libraryStatsQueries");

describe("getLibraryStatsWithDisk", () => {
  it("groups by stored status and airing state", async () => {
    const stats = await getLibraryStatsWithDisk();
    const byKey = Object.fromEntries(
      stats.counts_by_status_type.map((r) => [
        `${r.type}:${r.status}:${r.airing_state}`,
        r.count,
      ]),
    );
    expect(byKey).toEqual({
      "movie:downloaded:null": 4,
      "movie:wanted:null": 2,
      "show:downloaded:ended": 3,
      "show:downloaded:returning": 5,
      "show:downloaded:in_production": 1,
      "show:wanted:returning": 6,
    });
  });

  it("counts every downloaded item, airing shows included", async () => {
    const stats = await getLibraryStatsWithDisk();
    expect(stats.downloaded).toBe(13);
    expect(stats.wanted).toBe(8);
    expect(stats.total_movies).toBe(6);
    expect(stats.total_shows).toBe(15);
    expect(stats.returning_series).toBe(11);
  });
});
