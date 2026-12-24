import { beforeEach, describe, expect, it, mock } from "bun:test";
import { fakeTables } from "../../../test/mocks/kysely";

type UserRow = {
  id: string;
  locale: string | null;
  calendarToken: string | null;
};
let users: UserRow[] = [];

const movieFind = mock(async () => [
  {
    id: 9,
    title: "The Movie",
    overview: null,
    overrides: null,
    status: "wanted",
    digital_release_date: new Date(),
  },
]);

// Only fills an empty token when the query says so, as the service's guarded update does.
mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select users": (q) => {
      const user =
        "calendar_token" in q.where
          ? users.find((u) => u.calendarToken === q.where.calendar_token)
          : users.find((u) => u.id === q.where.id);
      return user && { ...user, calendar_token: user.calendarToken };
    },
    "update users": (q) => {
      const user = users.find(
        (u) =>
          u.id === q.where.id &&
          (!("calendar_token is" in q.where) || u.calendarToken === null),
      );
      if (!user) return null;
      user.calendarToken = q.values.calendar_token as string;
      return { id: user.id };
    },
    "select library_media": movieFind,
  }).db,
}));
mock.module("@rawkoon/api/middleware/hono/auth", () => ({
  requireUser: async (
    c: { set: (key: string, value: unknown) => void },
    next: () => Promise<void>,
  ) => {
    c.set("user", { id: "u1" });
    await next();
  },
}));

const { calendarRoutes } = await import("./index");

const request = (path: string, init?: RequestInit) =>
  calendarRoutes.request(`http://localhost${path}`, init);

async function subscription(path = "/subscription", init?: RequestInit) {
  const response = await request(path, init);
  expect(response.status).toBe(200);
  return (await response.json()) as { url: string; webcal_url: string };
}

describe("calendar routes", () => {
  beforeEach(() => {
    users = [{ id: "u1", locale: "fr-CA", calendarToken: null }];
    movieFind.mockClear();
  });

  it("creates a token on first view and keeps it after", async () => {
    const first = await subscription();
    expect(first.url).toMatch(
      /^https?:\/\/[^/]+\/api\/calendar\/[A-Za-z0-9_-]{43}\.ics$/,
    );
    expect(first.webcal_url).toBe(first.url.replace(/^https?:/, "webcal:"));
    expect(await subscription()).toEqual(first);
  });

  it("serves the feed in the owner's locale for a valid token", async () => {
    const { url } = await subscription();
    const response = await request(
      new URL(url).pathname.replace("/api/calendar", ""),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/calendar");
    expect(await response.text()).toContain(
      "SUMMARY:The Movie — Sortie numérique",
    );
  });

  it("404s an unknown or malformed token without building anything", async () => {
    for (const path of [
      `/${"a".repeat(43)}.ics`,
      "/short.ics",
      "/no-extension",
    ]) {
      expect((await request(path)).status).toBe(404);
    }
    expect(movieFind).not.toHaveBeenCalled();
  });

  it("regenerate kills the old URL", async () => {
    const old = await subscription();
    const fresh = await subscription("/subscription/regenerate", {
      method: "POST",
    });
    expect(fresh.url).not.toBe(old.url);
    const oldPath = new URL(old.url).pathname.replace("/api/calendar", "");
    const newPath = new URL(fresh.url).pathname.replace("/api/calendar", "");
    expect((await request(oldPath)).status).toBe(404);
    expect((await request(newPath)).status).toBe(200);
  });
});
