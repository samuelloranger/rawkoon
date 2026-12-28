import { beforeEach, describe, expect, it, mock } from "bun:test";
import { type FakeQuery, fakeTables } from "../../../test/mocks/kysely";

let files: Array<{ filePath: string }> = [];
let movies: Array<{ id: number }> = [{ id: 1 }];
const mediaUpdate = mock(async (_arg: unknown) => ({}));
const mediaUpdateMany = mock(async (_arg: unknown) => ({ count: 2 }));
const episodeUpdate = mock(async (_arg: unknown) => ({}));
const episodeUpdateMany = mock(async (_arg: unknown) => ({ count: 1 }));
const dhCount = mock(async (_arg: unknown) => 0);

// Writes made by the Kysely services under test: a row per changed row.
const mediaWrites: FakeQuery[] = [];
const episodeWrites: FakeQuery[] = [];
/**
 * The rows a write touches: its `in` list or its id, none when the list is
 * empty. A write matched by season (retry of skipped episodes) changes episode 7.
 */
function changedRows(q: FakeQuery) {
  const ids =
    (q.where["id in"] as number[] | undefined) ??
    (q.where.id !== undefined
      ? [q.where.id]
      : q.where.season !== undefined
        ? [7]
        : []);
  return (ids as number[]).map((id) => ({ id }));
}

const { db } = fakeTables({
  "select media_files": () => files,
  "select library_media": (q) =>
    "id" in q.where && q.where.id === 1 && !("status" in q.where)
      ? { id: 1, quality_profile_id: null }
      : movies,
  "select library_episodes": () => [{ id: 7, mediaId: 1 }],
  "update library_media": (q) => {
    mediaWrites.push(q);
    return changedRows(q);
  },
  "update library_episodes": (q) => {
    episodeWrites.push(q);
    return changedRows(q);
  },
});

mock.module("@rawkoon/api/db/kysely", () => ({ db }));
mock.module("@rawkoon/api/db", () => ({
  prisma: {
    downloadHistory: { count: dhCount },
    libraryMedia: { update: mediaUpdate, updateMany: mediaUpdateMany },
    libraryEpisode: { update: episodeUpdate, updateMany: episodeUpdateMany },
  },
}));
mock.module("@rawkoon/api/services/queueService", () => ({
  addJob: async () => {},
  QUEUE_NAMES: {},
  SCHEDULED_JOB_NAMES: {},
}));

const {
  resetMovieForManualSearch,
  resetEpisodeForManualSearch,
  retrySkippedEpisodes,
} = await import("./libraryGrabQueries");
const { updateLibraryStatus, setEpisodeStatus } = await import(
  "./libraryMetaMutations"
);
const { revertToWantedIfNoActiveGrabs } = await import(
  "@rawkoon/api/services/downloads/downloadOutcome"
);
const { healWantedWithFiles } = await import("./healWantedWithFiles");

// stat() succeeds for the test runner's own entry point.
const onDisk = [{ filePath: import.meta.path }];
const statusOf = (m: { mock: { calls: unknown[][] } }) =>
  (m.mock.calls[0]![0] as { data: { status: string } }).data.status;
const lastStatus = (writes: FakeQuery[]) => writes.at(-1)?.values.status;

beforeEach(() => {
  files = [];
  movies = [{ id: 1 }];
  mediaWrites.length = 0;
  episodeWrites.length = 0;
  for (const m of [
    mediaUpdate,
    mediaUpdateMany,
    episodeUpdate,
    episodeUpdateMany,
  ]) {
    m.mockClear();
  }
});

describe("writers that reopen a movie or episode", () => {
  it("manual-search reset keeps a movie with a file downloaded", async () => {
    files = onDisk;
    await resetMovieForManualSearch(1);
    expect(lastStatus(mediaWrites)).toBe("downloaded");
  });

  it("manual-search reset makes a movie without a file wanted", async () => {
    await resetMovieForManualSearch(1);
    expect(lastStatus(mediaWrites)).toBe("wanted");
  });

  it("manual-search reset never overwrites an in-flight grab", async () => {
    await resetMovieForManualSearch(1);
    await resetEpisodeForManualSearch(1, 7);
    for (const writes of [mediaWrites, episodeWrites]) {
      const write = writes.at(-1)!;
      expect(write.where["status not in"]).toEqual([
        "downloading",
        "upgrading",
      ]);
    }
  });

  it("manual-search reset keeps an episode with a file downloaded", async () => {
    files = onDisk;
    await resetEpisodeForManualSearch(1, 7);
    expect(lastStatus(episodeWrites)).toBe("downloaded");
  });

  it("manual status wanted on a movie or episode with a file stays downloaded", async () => {
    files = onDisk;
    await updateLibraryStatus(1, "wanted");
    await setEpisodeStatus(1, 7, "wanted");
    expect(lastStatus(mediaWrites)).toBe("downloaded");
    expect(lastStatus(episodeWrites)).toBe("downloaded");
  });

  it("manual status skipped is untouched by a file", async () => {
    files = onDisk;
    await updateLibraryStatus(1, "skipped");
    expect(lastStatus(mediaWrites)).toBe("skipped");
  });

  it("reverting a failed grab restores downloaded when a file exists", async () => {
    files = onDisk;
    await revertToWantedIfNoActiveGrabs({ id: 9, mediaId: 1, episodeId: null });
    expect(statusOf(mediaUpdateMany)).toBe("downloaded");
    await revertToWantedIfNoActiveGrabs({ id: 9, mediaId: 1, episodeId: 7 });
    expect(statusOf(episodeUpdateMany)).toBe("downloaded");
  });

  it("reverting a failed grab makes an empty target wanted", async () => {
    await revertToWantedIfNoActiveGrabs({ id: 9, mediaId: 1, episodeId: null });
    expect(statusOf(mediaUpdateMany)).toBe("wanted");
  });

  it("the sync heal flips wanted rows whose file is on disk", async () => {
    files = onDisk;
    movies = [{ id: 1 }, { id: 2 }];
    expect(await healWantedWithFiles()).toBe(3);
    // A row that left "wanted" since the read is not overwritten.
    expect(mediaWrites[0]!.where).toEqual({
      "id in": [1, 2],
      status: "wanted",
    });
    expect(episodeWrites[0]!.where.status).toBe("wanted");
    expect(lastStatus(episodeWrites)).toBe("downloaded");
  });

  it("the sync heal leaves a wanted row whose file is gone from disk", async () => {
    files = [{ filePath: "/nonexistent/stale.mkv" }];
    movies = [{ id: 1 }];
    expect(await healWantedWithFiles()).toBe(0);
    // An empty list becomes a condition that matches nothing.
    for (const write of [...mediaWrites, ...episodeWrites]) {
      expect(write.where["id in"]).toBeUndefined();
      expect(write.sql).toContain("where 1 = 0");
    }
  });

  it("retrying skipped episodes sends ones with files to downloaded", async () => {
    expect(await retrySkippedEpisodes(1, 2)).toBe(2);
    expect(episodeWrites).toHaveLength(2);
    expect(
      episodeWrites.find((w) => w.sql.includes("not exists"))?.values.status,
    ).toBe("wanted");
    expect(
      episodeWrites.find((w) => !w.sql.includes("not exists"))?.values.status,
    ).toBe("downloaded");
  });
});
