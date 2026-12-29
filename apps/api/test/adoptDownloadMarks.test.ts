import { describe, expect, it, mock } from "bun:test";
import { fakeTables } from "./mocks/kysely";
import { recordingEffects } from "./mocks/outcomeEffects";

// An adopted torrent was added by the user, not Rawkoon; the seeding lifecycle must never remove it.
const updates: Array<Record<string, unknown>> = [];

mock.module("@rawkoon/api/services/queueService", () => ({
  QUEUE_NAMES: { LIBRARY_POST_PROCESS: "library-post-process" },
  POST_PROCESS_JOB_NAME: "post-process",
  addJob: () => Promise.resolve({}),
}));

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "update download_history": (q) => {
      updates.push(q.values);
      return { id: 1 };
    },
    "update library_media": () => ({ id: 5 }),
    "update library_episodes": () => ({ id: 1 }),
    "update book_editions": () => ({ book_id: 1 }),
  }).db,
}));

const { adoptDownload } = await import(
  "@rawkoon/api/services/downloads/downloadOutcome"
);

describe("adoptDownload", () => {
  it("marks the row adopted so its torrent is never released by Rawkoon", async () => {
    await adoptDownload({
      dh: { id: 1, mediaId: 5, episodeId: null },
      torrentHash: "ab".repeat(20),
      completed: false,
    });
    expect(updates[0]).toMatchObject({ seed_release_reason: "adopted" });
    expect(updates[0]?.seed_released_at).toBeInstanceOf(Date);
  });

  it("tells open pages when the adopted torrent is still downloading", async () => {
    const effects = recordingEffects();
    await adoptDownload({
      dh: { id: 1, mediaId: 5, episodeId: null },
      torrentHash: "ab".repeat(20),
      completed: false,
      effects,
    });
    expect(effects.named("libraryChanged")).toEqual([[5]]);
  });
});
