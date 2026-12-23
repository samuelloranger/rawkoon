import { describe, it, expect, beforeEach, mock } from "bun:test";
import { dbModule } from "../test/mocks/prisma";
import { fakeDb, type FakeQuery } from "../test/mocks/prisma8";

// Quick search is the one place a user types a title without first choosing a
// section, so a books install that answers movie titles only feels broken. The
// behaviours that carry weight: books are absent when the feature is off (and
// the table is not even queried), present when it is on, and a too-short query
// still returns a well-formed empty payload rather than undefined.

const state: {
  booksEnabled: boolean;
  bookQueries: unknown[];
  books: Array<{
    id: number;
    title: string;
    authors: string[];
    listYear: number | null;
  }>;
  users: unknown[];
  userQueries: unknown[];
} = {
  booksEnabled: true,
  bookQueries: [],
  books: [],
  users: [],
  userQueries: [],
};

// Quick search reads through the Prisma 8 client; the fake records each query's AST for the assertions below.
const { db } = fakeDb({
  AppSettings: {
    first: () => ({ booksEnabled: state.booksEnabled }),
  },
  User: {
    all: (q: FakeQuery) => {
      state.userQueries.push(q.state);
      return state.users;
    },
  },
  LibraryMedia: { all: () => [] },
  LibraryBook: {
    all: (q: FakeQuery) => {
      state.bookQueries.push(q.state);
      return state.books;
    },
  },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));
mock.module("@rawkoon/api/db", () => dbModule({ prisma: {} }));

// requireUser resolves the session user; stub it so the route runs as a signed-in
// non-admin without a real better-auth session.
mock.module("@rawkoon/api/middleware/auth", () => ({
  resolveUser: () => Promise.resolve({ id: "1", is_admin: false }),
}));

const { searchRoutes } = await import("@rawkoon/api/routes/search/index");

// Drive the Hono router through its test client; the prefix is stripped by the
// edge mount, so paths here are relative to the router root.
const call = async (
  q: string,
): Promise<{
  books?: Array<{
    id: number;
    title: string;
    authors: string[];
    year: number | null;
  }>;
  users?: Array<{ id: string; name: string }>;
}> => {
  const res = await searchRoutes.request(`/quick?q=${encodeURIComponent(q)}`);
  return res.json();
};

describe("GET /api/search/quick — books", () => {
  beforeEach(() => {
    state.booksEnabled = true;
    state.bookQueries = [];
    state.books = [
      {
        id: 7,
        title: "La voisine",
        authors: ["Nora Whitfield"],
        listYear: 2025,
      },
    ];
  });

  it("returns matching books when books are enabled", async () => {
    const result = await call("voisine");

    expect(result.books).toEqual([
      { id: 7, title: "La voisine", authors: ["Nora Whitfield"], year: 2025 },
    ]);
    expect(state.bookQueries.length).toBe(1);
  });

  it("returns no books and skips the query when books are disabled", async () => {
    state.booksEnabled = false;

    const result = await call("voisine");

    expect(result.books).toEqual([]);
    expect(state.bookQueries.length).toBe(0);
  });

  it("returns an empty books array for a too-short query", async () => {
    const result = await call("a");

    expect(result.books).toEqual([]);
    expect(state.bookQueries.length).toBe(0);
  });
});

describe("GET /api/search/quick — users", () => {
  it("names an account that only carries `name`, without searching emails", async () => {
    state.userQueries = [];
    state.users = [
      {
        id: "2",
        name: "Ada Lovelace",
        firstName: null,
        lastName: null,
        email: "ada@example.com",
      },
    ];

    const result = await call("lovelace");

    expect(result.users).toEqual([{ id: "2", name: "Ada Lovelace" }]);
    const where = JSON.stringify(state.userQueries[0]?.filters);
    expect(where).toContain('"%@%"');
    expect(where).not.toContain('"email"');
  });
});
