import { describe, expect, it, mock } from "bun:test";

import { ensureAdmin } from "@rawkoon/api/middleware/ensureAdmin";

let viewerIsAdmin = true;
mock.module("@rawkoon/api/middleware/auth", () => ({
  resolveUser: async () => ({ id: "u1", is_admin: viewerIsAdmin }),
  ensureAdmin,
}));

const createdAt = new Date("2026-01-01T00:00:00.000Z");
mock.module("@rawkoon/api/services/dashboard/activityLogs", () => ({
  findRecentActivityLogs: async () => [
    ...[
      { firstName: null, lastName: null, name: "solo@example.com" },
      { firstName: null, lastName: null, name: "old@example.com" },
      { firstName: null, lastName: "Lovelace", name: "solo@example.com" },
    ].map((user, i) => ({
      id: 10 + i,
      userId: "u2",
      type: "media_grab",
      payload: {},
      createdAt,
      user: { ...user, email: "solo@example.com" },
    })),
    {
      id: 3,
      userId: null,
      type: "book_grab",
      payload: { editionId: 4, releaseTitle: "Book.Release.EPUB" },
      createdAt,
      user: null,
    },
    {
      id: 2,
      userId: "u1",
      type: "book_deleted",
      payload: { book_id: 3, title: "Book", year: 2010 },
      createdAt,
      user: { firstName: "Admin", email: null },
    },
    {
      id: 1,
      userId: "u1",
      type: "media_deleted",
      payload: {
        media_id: 7,
        tmdb_id: 603,
        media_type: "movie",
        title: "Name",
        year: 1999,
        delete_files: true,
        release_torrents: false,
        files_removed: 2,
        torrents_released: 0,
      },
      createdAt,
      user: {
        name: "Admin Person",
        firstName: null,
        lastName: null,
        email: "admin@example.com",
      },
    },
  ],
}));

const { dashboardActivitiesRoutes } = await import(
  "@rawkoon/api/routes/dashboard/activities"
);

describe("activity feed deletion entries", () => {
  it("maps both types to the library service and passes the fields through", async () => {
    const res = await dashboardActivitiesRoutes.fetch(
      new Request("http://localhost/activities/feed"),
    );
    const body = (await res.json()) as {
      activities: Record<string, unknown>[];
    };
    const media = body.activities.find((a) => a.type === "media_deleted");
    const book = body.activities.find((a) => a.type === "book_deleted");

    expect(media).toMatchObject({
      service: "library",
      media_id: 7,
      tmdb_id: 603,
      media_type: "movie",
      title: "Name",
      year: 1999,
      delete_files: true,
      release_torrents: false,
      files_removed: 2,
      torrents_released: 0,
      username: "Admin",
    });
    expect(book).toMatchObject({
      service: "library",
      book_id: 3,
      title: "Book",
      year: 2010,
    });
  });
});

describe("activity feed book grabs", () => {
  it("lists a book grab under the library with its release title", async () => {
    const res = await dashboardActivitiesRoutes.fetch(
      new Request("http://localhost/activities/feed"),
    );
    const { activities } = (await res.json()) as {
      activities: Record<string, unknown>[];
    };
    expect(activities.find((a) => a.type === "book_grab")).toMatchObject({
      service: "library",
      release_title: "Book.Release.EPUB",
    });
  });
});

describe("activity feed usernames", () => {
  const usernames = async (isAdmin: boolean) => {
    viewerIsAdmin = isAdmin;
    const res = await dashboardActivitiesRoutes.fetch(
      new Request("http://localhost/activities/feed"),
    );
    const { activities } = (await res.json()) as {
      activities: { id: number; username?: string }[];
    };
    return [10, 11, 12].map(
      (id) => activities.find((a) => a.id === id)?.username,
    );
  };

  it("never shows members an email, current or outdated", async () => {
    expect(await usernames(false)).toEqual([undefined, undefined, "Lovelace"]);
  });

  it("falls back to the email for admins", async () => {
    expect(await usernames(true)).toEqual([
      "solo@example.com",
      "old@example.com",
      "Lovelace",
    ]);
  });
});
