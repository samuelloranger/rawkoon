import { describe, expect, it, mock } from "bun:test";
import { fakeDb } from "./mocks/prisma8";

// An adopted torrent was added by the user, not Rawkoon; the seeding lifecycle must never remove it.
const updates: Array<Record<string, unknown>> = [];

mock.module("@rawkoon/api/services/queueService", () => ({
  QUEUE_NAMES: { LIBRARY_POST_PROCESS: "library-post-process" },
  POST_PROCESS_JOB_NAME: "post-process",
  addJob: () => Promise.resolve({}),
}));

const { db } = fakeDb({
  DownloadHistory: {
    updateFirst: (data: Record<string, unknown>) => {
      updates.push(data);
      return { id: 1 };
    },
  },
  LibraryMedia: { updateFirst: () => ({ id: 5 }) },
  LibraryEpisode: { updateFirst: () => ({ id: 9 }) },
  BookEdition: { updateFirst: () => ({ bookId: 1 }) },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));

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
    expect(updates[0]).toMatchObject({ seedReleaseReason: "adopted" });
    expect(updates[0]?.seedReleasedAt).toBeInstanceOf(Date);
  });
});
