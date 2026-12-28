import { describe, expect, it, mock } from "bun:test";
import { fakeTables } from "../../../test/mocks/kysely";

let isAdmin = false;
const now = new Date("2026-01-01T00:00:00Z");

mock.module("@rawkoon/api/middleware/hono/auth", () => ({
  requireUser: async (
    c: { set: (key: string, value: unknown) => void },
    next: () => Promise<void>,
  ) => {
    c.set("user", { id: "u1", is_admin: isAdmin });
    await next();
  },
  ensureAdmin: () => null,
}));
mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select library_media": async () => ({ id: 1, type: "movie" }),
    "select download_history": async () => [
      {
        id: 1,
        release_title: "Some.Release.1080p",
        indexer: "tracker",
        torrent_hash: null,
        grabbed_at: now,
        completed_at: now,
        failed: true,
        fail_reason: "boom",
        episode_id: null,
        post_process_error: "bad",
        post_process_destination_path: "/lib/x",
        ai_picked: false,
        seed_released_at: now,
        seed_released_bytes: null,
        quality_parsed: null,
      },
    ],
    "select media_files": async () => [
      {
        id: 1,
        file_name: "a.mkv",
        file_path: "/lib/a.mkv",
        size_bytes: 1n,
        scanned_at: now,
        audio_tracks: [],
        subtitle_tracks: [],
        episode_id: null,
      },
    ],
  }).db,
}));
const { libraryFilesRoutes } = await import("./libraryFilesRoutes");

describe("library files/downloads redaction", () => {
  it("redacts operator detail for non-admins", async () => {
    isAdmin = false;
    const d = (await (
      await libraryFilesRoutes.request("/1/downloads")
    ).json()) as any;
    expect(d.items[0].release_title).toBe("");
    expect(d.items[0].indexer).toBeNull();
    expect(d.items[0].fail_reason).toBeNull();
    const f = (await (
      await libraryFilesRoutes.request("/1/files")
    ).json()) as any;
    expect(f.files[0].file_path).toBe("");
    expect(f.files[0].file_name).toBe("a.mkv");
  });

  it("returns full rows for admins", async () => {
    isAdmin = true;
    const d = (await (
      await libraryFilesRoutes.request("/1/downloads")
    ).json()) as any;
    expect(d.items[0].release_title).toBe("Some.Release.1080p");
    expect(d.items[0].indexer).toBe("tracker");
    expect(d.items[0].fail_reason).toBe("boom");
    const f = (await (
      await libraryFilesRoutes.request("/1/files")
    ).json()) as any;
    expect(f.files[0].file_path).toBe("/lib/a.mkv");
  });
});
