import { describe, expect, it, mock } from "bun:test";
import { ensureAdmin } from "@rawkoon/api/middleware/ensureAdmin";
import { fakeTables } from "./mocks/kysely";

mock.module("@rawkoon/api/middleware/auth", () => ({
  resolveUser: async () => ({ id: "admin", is_admin: true }),
  ensureAdmin,
}));
mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({ "select book_editions": () => ({ id: 4 }) }).db,
}));
const real = {
  ...(await import("@rawkoon/api/services/books/bookGrabber")),
};
mock.module("@rawkoon/api/services/books/bookGrabber", () => ({
  ...real,
  searchBookReleases: async () => ({
    releases: [],
    indexerWarnings: [{ id: "x", name: "Jackett", error: "check the API key" }],
    error: "Couldn't reach the indexer",
    unreachable: true,
  }),
}));

const { bookRoutes } = await import("@rawkoon/api/routes/books");

describe("book release search during an outage", () => {
  it("answers 502 and says which indexer failed", async () => {
    const res = await bookRoutes.fetch(
      new Request("http://localhost/1/editions/ebook/search"),
    );
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "Jackett: check the API key" });
  });
});
