import { beforeEach, describe, expect, it, mock } from "bun:test";
import { fakeDb, type FakeQuery } from "../../../test/mocks/prisma8";

const findMany = mock(async (_q: FakeQuery) => [] as unknown[]);
const groupBy = mock(
  async (_fields: string[], _q: FakeQuery) => [] as unknown[],
);
const queryRaw = mock(async (_q: unknown) => [] as unknown[]);

const { db } = fakeDb({
  LibraryMedia: {
    all: (q: FakeQuery) => findMany(q),
    groupBy: (fields: string[], q: FakeQuery) => groupBy(fields, q),
  },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));
mock.module("@rawkoon/api/db", () => ({
  prisma: { $queryRaw: queryRaw },
}));

const { queryLibraryList } = await import("./libraryListQueries");

const base = { titleLanguage: "en" as const };

const lastFind = () => findMany.mock.calls.at(-1)?.[0] as FakeQuery;

describe("queryLibraryList status and airing filters", () => {
  beforeEach(() => {
    findMany.mockClear();
    groupBy.mockClear();
    queryRaw.mockClear();
  });

  it("filters the stored acquisition status as is", async () => {
    await queryLibraryList({ ...base, status: "downloaded" });
    expect(lastFind().eq).toEqual({ status: "downloaded" });
  });

  it("leaves an absent status out of the query", async () => {
    await queryLibraryList({ ...base });
    expect(lastFind().eq).toEqual({});
    expect(lastFind().state.filters).toEqual([]);
  });

  it("turns the airing param into a show and TMDB status condition for the list and counts", async () => {
    await queryLibraryList({ ...base, airing: "returning", type: "movie" });
    // The type filter must not overwrite the show condition from airing.
    const list = lastFind();
    expect(list.eq.type).toBe("movie");
    expect(list.matches({ type: "show", tmdbStatus: "Returning Series" })).toBe(
      false,
    );
    expect(
      list.matches({ type: "movie", tmdbStatus: "Returning Series" }),
    ).toBe(false);
    const count = groupBy.mock.calls[0]![1];
    expect(
      count.matches({ type: "show", tmdbStatus: "Returning Series" }),
    ).toBe(true);
    expect(count.matches({ type: "show", tmdbStatus: "Ended" })).toBe(false);
    expect(
      count.matches({ type: "movie", tmdbStatus: "Returning Series" }),
    ).toBe(false);
  });

  it("combines status and airing", async () => {
    await queryLibraryList({
      ...base,
      status: "downloaded",
      airing: "ended",
    });
    const list = lastFind();
    expect(list.eq.status).toBe("downloaded");
    expect(
      list.matches({ status: "downloaded", type: "show", tmdbStatus: "Ended" }),
    ).toBe(true);
    expect(
      list.matches({
        status: "downloaded",
        type: "show",
        tmdbStatus: "Canceled",
      }),
    ).toBe(true);
    expect(
      list.matches({
        status: "downloaded",
        type: "show",
        tmdbStatus: "Returning Series",
      }),
    ).toBe(false);
    expect(
      list.matches({ status: "wanted", type: "show", tmdbStatus: "Ended" }),
    ).toBe(false);
  });

  it("applies both filters on the localized SQL path", async () => {
    await queryLibraryList({
      titleLanguage: "fr",
      status: "downloaded",
      airing: "planned",
      page: 1,
    });
    const sql = queryRaw.mock.calls[0]?.[0] as {
      strings: string[];
      values: unknown[];
    };
    const text = sql.strings.join("?");
    expect(text).toContain('m."status" = ?');
    expect(text).toContain('m."tmdb_status" IN');
    expect(sql.values).toContain("downloaded");
    expect(sql.values).toContain("Planned");
  });
});

describe("queryLibraryList sorted by status", () => {
  beforeEach(() => {
    findMany.mockClear();
    queryRaw.mockClear();
  });

  it("sorts on the stored column in Prisma and pages with offset/limit", async () => {
    await queryLibraryList({
      ...base,
      page: 2,
      limit: 3,
      sort_by: "status",
      sort_dir: "desc",
    });
    const args = lastFind();
    expect(args.orderBy).toEqual([
      { field: "status", dir: "desc" },
      { field: "id", dir: "desc" },
    ]);
    expect(args.offset).toBe(3);
    expect(args.limit).toBe(4);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("sorts the localized path on the stored column too", async () => {
    queryRaw.mockImplementation(async () => []);
    await queryLibraryList({
      titleLanguage: "fr",
      page: 1,
      sort_by: "status",
      sort_dir: "asc",
    });
    const text = (
      queryRaw.mock.calls.at(-1)?.[0] as { strings: string[] }
    ).strings.join("?");
    expect(text).toContain('m."status" ASC');
    expect(text).not.toContain("CASE");
  });
});
