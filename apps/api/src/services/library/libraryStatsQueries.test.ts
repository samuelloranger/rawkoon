import { describe, expect, it, mock } from "bun:test";
import { fakeDb } from "../../../test/mocks/prisma8";

const groupBy = mock(async (fields: string[]) =>
  fields.includes("status")
    ? [
        { type: "movie", status: "downloaded", tmdbStatus: null, n: 4 },
        { type: "movie", status: "wanted", tmdbStatus: null, n: 2 },
        { type: "show", status: "downloaded", tmdbStatus: "Ended", n: 3 },
        {
          type: "show",
          status: "downloaded",
          tmdbStatus: "Returning Series",
          n: 5,
        },
        {
          type: "show",
          status: "downloaded",
          tmdbStatus: "In Production",
          n: 1,
        },
        {
          type: "show",
          status: "downloaded",
          tmdbStatus: "Returning Series",
          n: 0,
        },
        {
          type: "show",
          status: "wanted",
          tmdbStatus: "Returning Series",
          n: 6,
        },
      ]
    : [{ tmdbStatus: "Returning Series", n: 11 }],
);

const { db } = fakeDb({
  LibraryMedia: { groupBy },
  MediaSettings: { first: async () => null },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));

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
