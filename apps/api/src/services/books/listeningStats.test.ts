import { beforeEach, describe, expect, mock, test } from "bun:test";
import { type FakeQuery, fakeTables } from "../../../test/mocks/kysely";

const upserts: FakeQuery[] = [];

type MockLibraryBook = {
  title: string;
  seriesName: string | null;
  editions: Array<{
    progress: Array<{
      finished: boolean;
      positionSecs: number;
      totalDurationSecs: number;
      updatedAt: Date;
    }>;
  }>;
};

const dailyFindManyRows: Array<{ day: Date; seconds: number }> = [];
const libraryBooks: MockLibraryBook[] = [];

const { db } = fakeTables({
  "insert book_listening_daily": (q) => {
    if (q.values.seconds === 999) throw new Error("disk full");
    upserts.push(q);
    return {};
  },
  "select book_listening_daily": () => dailyFindManyRows,
  "select library_books": () =>
    libraryBooks.map((b, i) => ({
      id: i + 1,
      title: b.title,
      series_name: b.seriesName,
    })),
  "select book_editions": () =>
    libraryBooks.flatMap((b, i) =>
      b.editions.length > 0 ? [{ id: 100 + i, book_id: i + 1 }] : [],
    ),
  "select book_listening_progress": () =>
    libraryBooks.flatMap((b, i) =>
      (b.editions[0]?.progress ?? []).map((p) => ({
        edition_id: 100 + i,
        finished: p.finished,
        position_secs: p.positionSecs,
        total_duration_secs: p.totalDurationSecs,
        updated_at: p.updatedAt,
      })),
    ),
});
mock.module("@rawkoon/api/db/kysely", () => ({ db }));

mock.module("@rawkoon/api/config", () => ({
  loadConfig: () => ({ TZ: "America/Toronto" }),
}));

const { applyListeningCredit, getListeningStats } = await import(
  "@rawkoon/api/services/books/listeningStats"
);

const pinnedNow = new Date("2026-09-06T18:00:00.000Z");

describe("applyListeningCredit", () => {
  beforeEach(() => {
    upserts.length = 0;
  });

  test("first PUT (created) writes nothing", async () => {
    await applyListeningCredit({
      userId: "u1",
      created: true,
      previous: null,
      newPosition: 30,
      receivedAt: new Date("2026-09-06T18:00:00.000Z"),
    });
    expect(upserts).toHaveLength(0);
  });

  test("applied forward delta increments today", async () => {
    await applyListeningCredit({
      userId: "u1",
      created: false,
      previous: {
        positionSecs: 100,
        receivedAt: new Date("2026-09-06T17:59:50.000Z"),
      },
      newPosition: 112,
      receivedAt: new Date("2026-09-06T18:00:00.000Z"),
    });
    expect(upserts).toHaveLength(1);
    expect(upserts[0]!.values).toMatchObject({ user_id: "u1", seconds: 12 });
    expect(upserts[0]!.sql).toMatch(
      /do update set "seconds" = "book_listening_daily"\."seconds" \+ \$\d+/,
    );
  });

  test("increment throw is swallowed", async () => {
    await expect(
      applyListeningCredit({
        userId: "u1",
        created: false,
        previous: {
          positionSecs: 0,
          receivedAt: new Date("2026-09-06T17:00:00.000Z"),
        },
        newPosition: 999,
        receivedAt: new Date("2026-09-06T18:00:00.000Z"),
      }),
    ).resolves.toBeUndefined();
    // Reject happens before the mock records a successful upsert.
    expect(upserts).toHaveLength(0);
  });

  test("credited <= 0 writes nothing", async () => {
    await applyListeningCredit({
      userId: "u1",
      created: false,
      previous: {
        positionSecs: 100,
        receivedAt: new Date("2026-09-06T17:59:50.000Z"),
      },
      newPosition: 90,
      receivedAt: new Date("2026-09-06T18:00:00.000Z"),
    });
    expect(upserts).toHaveLength(0);
  });
});

describe("getListeningStats", () => {
  beforeEach(() => {
    dailyFindManyRows.length = 0;
    libraryBooks.length = 0;
  });

  test("no daily rows and no library books returns zeros", async () => {
    const stats = await getListeningStats("u1", pinnedNow);
    expect(stats.timezone).toBe("America/Toronto");
    expect(stats.today_secs).toBe(0);
    expect(stats.week_secs).toBe(0);
    expect(stats.streak_days).toBe(0);
    expect(stats.since).toBeNull();
    expect(stats.series).toEqual([]);
    expect(stats.week).toHaveLength(7);
  });

  test("two Discworld audiobooks with one finished and no daily rows", async () => {
    libraryBooks.push(
      {
        title: "Mort",
        seriesName: "Discworld",
        editions: [
          {
            progress: [
              {
                finished: true,
                positionSecs: 90,
                totalDurationSecs: 100,
                updatedAt: new Date("2026-09-01T12:00:00.000Z"),
              },
            ],
          },
        ],
      },
      {
        title: "Sourcery",
        seriesName: "Discworld",
        editions: [
          {
            progress: [
              {
                finished: false,
                positionSecs: 50,
                totalDurationSecs: 100,
                updatedAt: new Date("2026-09-05T12:00:00.000Z"),
              },
            ],
          },
        ],
      },
    );

    const stats = await getListeningStats("u1", pinnedNow);
    expect(stats.since).toBeNull();
    expect(stats.series).toHaveLength(1);
    expect(stats.series[0].percent).toBe(75);
  });

  test("daily buckets fill today, ISO week (month-span), streak, and since", async () => {
    // pinnedNow is Sunday 2026-09-06 in America/Toronto; ISO week Mon 08-31..Sun 09-06.
    dailyFindManyRows.push(
      { day: new Date("2026-08-31T00:00:00.000Z"), seconds: 100 },
      { day: new Date("2026-09-01T00:00:00.000Z"), seconds: 50 },
      { day: new Date("2026-09-05T00:00:00.000Z"), seconds: 200 },
    );

    const stats = await getListeningStats("u1", pinnedNow);
    expect(stats.timezone).toBe("America/Toronto");
    expect(stats.since).toBe("2026-08-31");
    expect(stats.today_secs).toBe(0);
    expect(stats.week).toEqual([
      { day: "2026-08-31", seconds: 100 },
      { day: "2026-09-01", seconds: 50 },
      { day: "2026-09-02", seconds: 0 },
      { day: "2026-09-03", seconds: 0 },
      { day: "2026-09-04", seconds: 0 },
      { day: "2026-09-05", seconds: 200 },
      { day: "2026-09-06", seconds: 0 },
    ]);
    expect(stats.week_secs).toBe(350);
    expect(stats.streak_days).toBe(1);
  });
});
