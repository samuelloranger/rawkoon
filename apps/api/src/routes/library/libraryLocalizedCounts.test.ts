import { describe, expect, it, mock } from "bun:test";
import { fakeDb, type FakeQuery } from "../../../test/mocks/prisma8";

// Both reads must search the French titles, so each answers only when it does.
const searchesFrench = (q: FakeQuery) => {
  const sql = JSON.stringify(q.state.filters);
  return sql.includes("%parrain%") && sql.includes('"fr"');
};
const { db } = fakeDb({
  LibraryMedia: {
    all: (q: FakeQuery) =>
      searchesFrench(q) ? [{ id: 7, title: "The Godfather" }] : [],
    groupBy: (_fields: string[], q: FakeQuery) =>
      searchesFrench(q) ? [{ type: "movie", count: 1 }] : [],
  },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));
mock.module("@rawkoon/api/middleware/hono/auth", () => ({
  requireUser: async (_c: unknown, next: () => Promise<void>) => next(),
  ensureAdmin: () => null,
}));
mock.module("./libraryHelpers", () => ({
  adminView: () => ({ isAdmin: true }),
  mapLibraryMedia: (item: { id: number }) => ({
    id: item.id,
    title: "Le Parrain",
  }),
}));

const { libraryListRoutes } = await import("./libraryListRoutes");

describe("localized library search counts", () => {
  it("counts the French match returned in the result list", async () => {
    const response = await libraryListRoutes.request(
      "http://localhost/?q=parrain&title_language=fr&page=1",
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      items: { id: number }[];
      movie_count: number;
    };
    expect(body.items.map((item) => item.id)).toEqual([7]);
    expect(body.movie_count).toBe(1);
  });
});
