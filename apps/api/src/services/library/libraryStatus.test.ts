import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { type FakeQuery, fakeTables } from "../../../test/mocks/kysely";
import {
  type BookUpdateEvent,
  libraryEventBus,
  type LibraryUpdateEvent,
} from "@rawkoon/api/services/libraryEvents";

type Write = {
  table: string;
  values: Record<string, unknown>;
  where: Record<string, unknown>;
  sql: string;
};

let mediaFilePaths: Array<{ filePath: string }> = [];
let pendingCount = 0;
let updateRow: Record<string, unknown> | null = { id: 1 };
let bookUpdateRow: Record<string, unknown> | null = { id: 11, book_id: 9 };
const writes: Write[] = [];
const selects: FakeQuery[] = [];

function record(q: FakeQuery, table: string): void {
  writes.push({
    table,
    values: q.values,
    where: q.where,
    sql: q.sql,
  });
}

const { db } = fakeTables({
  "select media_files": () => mediaFilePaths,
  "select download_history": (q) => {
    selects.push(q);
    return { count: pendingCount };
  },
  "select book_editions": () => ({ id: 11, book_id: 9 }),
  "update library_media": (q) => {
    record(q, "libraryMedia");
    return updateRow;
  },
  "update library_episodes": (q) => {
    record(q, "libraryEpisodes");
    return { id: 7 };
  },
  "update book_editions": (q) => {
    record(q, "bookEditions");
    return bookUpdateRow;
  },
});
mock.module("@rawkoon/api/db/kysely", () => ({ db }));

const {
  recordSearchMiss,
  setCompleted,
  setFailed,
  setGrabbed,
  setRejected,
  setSkipped,
} = await import("@rawkoon/api/services/library/libraryStatus");

const mediaEvents: number[] = [];
const bookEvents: number[] = [];
const onMedia = (e: LibraryUpdateEvent) => mediaEvents.push(e.mediaId);
const onBook = (e: BookUpdateEvent) => bookEvents.push(e.bookId);
libraryEventBus.on("update", onMedia);
libraryEventBus.on("book-update", onBook);

afterAll(() => {
  libraryEventBus.off("update", onMedia);
  libraryEventBus.off("book-update", onBook);
});

beforeEach(() => {
  writes.length = 0;
  selects.length = 0;
  mediaEvents.length = 0;
  bookEvents.length = 0;
  mediaFilePaths = [];
  pendingCount = 0;
  updateRow = { id: 1 };
  bookUpdateRow = { id: 11, book_id: 9 };
});

describe("libraryStatus transitions", () => {
  it("setGrabbed allows an upgrade grab (already upgrading) and emits a live update", async () => {
    await setGrabbed({ mediaId: 5, isUpgrade: true });
    expect(writes).toHaveLength(1);
    expect(writes[0]?.values).toMatchObject({ status: "upgrading" });
    expect(writes[0]?.where["status not in"]).toBeUndefined();
    expect(mediaEvents).toEqual([5]);
  });

  it("setGrabbed on a book bumps searchAttempts and emits a book update", async () => {
    await setGrabbed({ bookEditionId: 11, isUpgrade: true });
    expect(writes).toHaveLength(1);
    expect(writes[0]?.values).toMatchObject({ status: "upgrading" });
    expect(writes[0]?.sql).toContain('"search_attempts" = "search_attempts" +');
    expect(bookEvents).toEqual([9]);
  });

  it("setCompleted does not throw or emit when no row matched", async () => {
    updateRow = null;
    await setCompleted({ mediaId: 5 });
    expect(mediaEvents).toEqual([]);
  });

  it("setRejected leaves an upgrade alone", async () => {
    await setRejected({ mediaId: 5, isUpgrade: true });
    expect(writes).toEqual([]);
    expect(mediaEvents).toEqual([]);
  });

  it("setFailed waits while another grab is pending", async () => {
    pendingCount = 1;
    await setFailed({ mediaId: 5 });
    expect(writes).toEqual([]);
    expect(mediaEvents).toEqual([]);
  });

  it("setFailed only counts show-level grabs as pending for a media item", async () => {
    await setFailed({ mediaId: 5 });
    const pending = selects.find((q) => q.sql.includes("count"));
    expect(pending?.where["episode_id is"]).toBeNull();
  });

  it("setFailed waits while another book grab is pending", async () => {
    pendingCount = 1;
    const changed = await setFailed({
      bookEditionId: 11,
      downloadHistoryId: 1,
    });
    expect(changed).toBe(false);
    expect(writes).toEqual([]);
  });

  it("setCompleted works for an episode without a mediaId", async () => {
    await setCompleted({ episodeId: 7 });
    expect(writes[0]?.values).toMatchObject({ status: "downloaded" });
  });

  it("setFailed reopens an episode with a file on disk and emits once", async () => {
    mediaFilePaths = [{ filePath: import.meta.path }];
    await setFailed({ mediaId: 5, episodeId: 7 });
    expect(writes.length).toBeGreaterThan(0);
    expect(writes[0]?.values).toMatchObject({ status: "downloaded" });
    expect(writes[0]?.where["status"]).toBe("downloading");
    expect(mediaEvents).toEqual([5]);
  });

  it("setSkipped guards in-flight grabs and emits once", async () => {
    await setSkipped({ mediaId: 5 });
    expect(writes[0]?.where["status not in"]).toEqual([
      "downloading",
      "upgrading",
    ]);
    expect(writes[0]?.values).toMatchObject({ status: "skipped" });
    expect(mediaEvents).toEqual([5]);
  });

  it("recordSearchMiss writes counters and skipped status together", async () => {
    await recordSearchMiss({
      mediaId: 5,
      episodeId: 7,
      searchAttempts: 40,
      lastMissAt: new Date(),
      reachedCap: true,
    });
    expect(writes[0]?.values).toMatchObject({
      search_attempts: 40,
      status: "skipped",
    });
    expect(mediaEvents).toEqual([5]);
  });
});
