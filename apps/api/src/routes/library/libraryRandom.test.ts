import { beforeEach, describe, expect, it, mock } from "bun:test";
import { fakeKysely } from "../../../test/mocks/kysely";

let pool: number[] = [];
const { db, queries } = fakeKysely(({ sql, parameters }) => {
  // Excluded ids are the numbers bound inside "not in (…)".
  const list = /not in \(([^)]*)\)/.exec(sql)?.[1] ?? "";
  const excluded = [...list.matchAll(/\$(\d+)/g)].map(
    ([, n]) => parameters[Number(n) - 1],
  );
  return pool
    .filter((id) => !excluded.includes(id))
    .slice(0, parameters.at(-1) as number)
    .map((id) => ({ id }));
});

mock.module("@rawkoon/api/db/kysely", () => ({ db }));
mock.module("@rawkoon/api/middleware/hono/auth", () => ({
  requireUser: async (_c: unknown, next: () => Promise<void>) => next(),
  ensureAdmin: () => null,
}));
mock.module("./libraryHelpers", () => ({
  libraryMediaInclude: {},
  adminView: () => ({ isAdmin: true }),
  mapLibraryMedia: (item: { id: number }) => ({ id: item.id }),
}));

const { libraryListRoutes } = await import("./libraryListRoutes");

async function ids(url: string): Promise<number[]> {
  const response = await libraryListRoutes.request(`http://localhost${url}`);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { items: { id: number }[] };
  return body.items.map((item) => item.id);
}

describe("GET /random", () => {
  beforeEach(() => {
    pool = [1, 2, 3, 4, 5, 6, 7, 8];
    queries.length = 0;
  });

  it("keeps the random order the query returned", async () => {
    pool = [5, 2, 8];
    expect(await ids("/random?limit=3")).toEqual([5, 2, 8]);
  });

  it("only selects titles with something playable", async () => {
    await ids("/random");
    const { sql, parameters } = queries[0]!;
    expect(sql).toContain('"m"."downloaded_episode_count" > $');
    // A downloaded show counts however TMDB labels its airing state.
    expect(sql).toContain('"m"."status" in (');
    expect(parameters).toEqual(
      expect.arrayContaining(["downloaded", "upgrading"]),
    );
    expect(sql).not.toContain('"m"."tmdb_status" in');
    expect(sql).toContain("order by random()");
  });

  it("skips excluded ids while enough others remain", async () => {
    expect(await ids("/random?limit=3&exclude=1,2")).toEqual([3, 4, 5]);
    expect(queries).toHaveLength(1);
  });

  it("tops up from excluded ids when too few others remain", async () => {
    pool = [1, 2, 3];
    expect(await ids("/random?limit=3&exclude=1,2")).toEqual([3, 1, 2]);
  });

  it("clamps the limit", async () => {
    await ids("/random?limit=500");
    expect(queries[0]?.parameters.at(-1)).toBe(24);
  });
});
