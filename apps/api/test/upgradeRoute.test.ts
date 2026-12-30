import { describe, expect, it, mock } from "bun:test";
import type { Context, Next } from "hono";
import { fakeTables } from "./mocks/kysely";

mock.module("@rawkoon/api/middleware/hono/auth", () => ({
  requireAdmin: (_c: Context, next: Next) => next(),
  requireUser: (_c: Context, next: Next) => next(),
}));
mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select library_media": () => [
      { id: 3, type: "movie", status: "wanted", qualityProfileId: 1 },
    ],
    "update library_media": () => [],
  }).db,
}));

describe("POST /:id/upgrade", () => {
  it("answers 409 for a movie that is not downloaded", async () => {
    const { libraryGrabRoutes } = await import(
      "@rawkoon/api/routes/library/libraryGrabRoutes"
    );

    const res = await libraryGrabRoutes.request("/3/upgrade", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "auto" }),
    });

    expect(res.status).toBe(409);
  });
});
