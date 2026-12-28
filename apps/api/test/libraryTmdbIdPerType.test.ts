import { afterAll, describe, expect, it, mock } from "bun:test";
import { fakeTables } from "./mocks/kysely";

// TMDB numbers movies and shows separately, so adding a movie must not touch
// a show that happens to share its TMDB id.
const realDb = { ...(await import("@rawkoon/api/db/kysely")) };
const realHelpers = {
  ...(await import("@rawkoon/api/utils/medias/libraryHelpers")),
};
const realTitles = {
  ...(await import("@rawkoon/api/services/localizedTitleSync")),
};

type Row = { id: number; tmdbId: number; type: string; title: string };
let rows: Row[] = [];
const inserts: string[] = [];

// Resolves a unique lookup the way Postgres would: by tmdb_id and type, or by id.
type Lookup = { tmdb_id?: number; type?: string; id?: number };
const find = (where: Lookup) =>
  rows.find(
    (r) =>
      (where.tmdb_id === undefined || r.tmdbId === where.tmdb_id) &&
      (where.type === undefined || r.type === where.type) &&
      (where.id === undefined || r.id === where.id),
  ) ?? null;

const { db } = fakeTables({
  "select library_media": (q) => find(q.where as Lookup),
  "insert library_media": (q) => {
    inserts.push(q.sql);
    const existing = find({
      tmdb_id: q.values.tmdb_id as number,
      type: q.values.type as string,
    });
    if (existing) return { id: existing.id };
    const row = {
      id: rows.length + 1,
      tmdbId: q.values.tmdb_id as number,
      type: q.values.type as string,
      title: q.values.title as string,
    };
    rows.push(row);
    return { id: row.id };
  },
});
mock.module("@rawkoon/api/db/kysely", () => ({ db }));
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
  mock.module("@rawkoon/api/db/kysely", () => realDb);
  mock.module("@rawkoon/api/utils/medias/libraryHelpers", () => realHelpers);
  mock.module("@rawkoon/api/services/localizedTitleSync", () => realTitles);
});

/** Postgres picks the row to update from these columns; tmdb_id alone would hit the other type. */
const expectConflictOnType = () =>
  expect(inserts.at(-1)).toContain('on conflict ("tmdb_id", "type")');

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
    expectConflictOnType();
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
    expectConflictOnType();
  });
});
