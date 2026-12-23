import { afterAll, describe, expect, it, mock } from "bun:test";
import { fakeDb, type FakeQuery } from "./mocks/prisma8";

// TMDB numbers movies and shows separately, so adding a movie must not touch
// a show that happens to share its TMDB id.
const realDb = { ...(await import("@rawkoon/api/db/client")) };
const realHelpers = {
  ...(await import("@rawkoon/api/utils/medias/libraryHelpers")),
};
const realTitles = {
  ...(await import("@rawkoon/api/services/localizedTitleSync")),
};

type Row = { id: number; tmdbId: number; type: string; title: string };
let rows: Row[] = [];

// Matches the rows whose fields equal the given ones, as the unique key would.
const findBy = (eq: Record<string, unknown>) =>
  rows.find((r) =>
    Object.entries(eq).every(
      ([k, v]) => (r as Record<string, unknown>)[k] === v,
    ),
  ) ?? null;

const { db } = fakeDb(
  {
    LibraryMedia: {
      first: (q: FakeQuery) => findBy(q.eq),
      upsert: (a: {
        conflictOn: string[];
        create: Omit<Row, "id">;
        update: Partial<Row>;
      }) => {
        const key = Object.fromEntries(
          a.conflictOn.map((k) => [
            k,
            (a.create as Record<string, unknown>)[k],
          ]),
        );
        const existing = findBy(key);
        if (existing) return Object.assign(existing, a.update);
        const row = { id: rows.length + 1, ...a.create };
        rows.push(row);
        return row;
      },
    },
  },
  { execute: async () => 0 },
);
mock.module("@rawkoon/api/db/client", () => ({ db }));
mock.module("@rawkoon/api/utils/medias/libraryHelpers", () => ({
  ...realHelpers,
  getLibraryTmdbApiKey: async () => "key",
  tmdbDetailsFetch: async (path: string) =>
    path.startsWith("movie/")
      ? { title: "A Movie", release_date: "2020-01-01", overview: "" }
      : { name: "A Show", first_air_date: "2020-01-01", overview: "" },
  tmdbApiFetch: async () => ({ results: [] }),
  upsertLibraryShowEpisodesFromTmdb: async () => {},
}));
mock.module("@rawkoon/api/services/localizedTitleSync", () => ({
  ...realTitles,
  writeLocalizedTitles: async () => {},
}));

const { addOrUpdateLibraryFromTmdb } = await import(
  "@rawkoon/api/services/libraryFromTmdb"
);

afterAll(() => {
  mock.module("@rawkoon/api/db/client", () => realDb);
  mock.module("@rawkoon/api/utils/medias/libraryHelpers", () => realHelpers);
  mock.module("@rawkoon/api/services/localizedTitleSync", () => realTitles);
});

describe("addOrUpdateLibraryFromTmdb with a TMDB id shared by a movie and a show", () => {
  it("adds the movie as its own row and leaves the show untouched", async () => {
    rows = [{ id: 1, tmdbId: 42, type: "show", title: "Existing Show" }];
    const movie = await addOrUpdateLibraryFromTmdb({
      tmdb_id: 42,
      type: "movie",
      qualityProfileId: null,
    });

    expect(movie).toMatchObject({
      tmdbId: 42,
      type: "movie",
      title: "A Movie",
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      id: 1,
      tmdbId: 42,
      type: "show",
      title: "Existing Show",
    });
  });

  it("adds the show as its own row and leaves the movie untouched", async () => {
    rows = [{ id: 1, tmdbId: 42, type: "movie", title: "Existing Movie" }];
    const show = await addOrUpdateLibraryFromTmdb({
      tmdb_id: 42,
      type: "show",
      qualityProfileId: null,
    });

    expect(show).toMatchObject({ tmdbId: 42, type: "show", title: "A Show" });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      id: 1,
      tmdbId: 42,
      type: "movie",
      title: "Existing Movie",
    });
  });
});
