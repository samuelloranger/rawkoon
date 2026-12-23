import { afterAll, describe, expect, it, mock } from "bun:test";
import { fakeDb, type FakeQuery } from "./mocks/prisma8";

const realDb = { ...(await import("@rawkoon/api/db/client")) };
let rows: Array<{ mediaId: number | null; releaseTitle: string }> = [];
let lastQuery: FakeQuery = {} as FakeQuery;
let postProcessing = true;
const { db } = fakeDb({
  MediaSettings: {
    first: () => ({ postProcessingEnabled: postProcessing }),
  },
  DownloadHistory: {
    all: (q: FakeQuery) => {
      lastQuery = q;
      return rows;
    },
  },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));
const hour = 60 * 60 * 1000;
// Download rows as the in-flight filter sees them.
const grabRow = (over: Record<string, unknown>) => ({
  mediaId: 1,
  episodeId: null,
  season: null,
  failed: false,
  completedAt: null,
  postProcessDestinationPath: null,
  postProcessSkipReason: null,
  postProcessError: null,
  ...over,
});
const { activeShowGrabCover } = await import(
  "@rawkoon/api/services/activeShowGrab"
);
afterAll(() => {
  mock.module("@rawkoon/api/db/client", () => realDb);
});

describe("activeShowGrabCover", () => {
  it("keeps a completed row in force until its import reports", async () => {
    rows = [];
    await activeShowGrabCover(1);
    expect(lastQuery.eq).toMatchObject({ episodeId: null, season: null });
    // Still queued, or completed within the import window with no outcome yet: in force.
    expect(lastQuery.matches(grabRow({}))).toBe(true);
    expect(
      lastQuery.matches(grabRow({ completedAt: new Date(Date.now() - hour) })),
    ).toBe(true);
    // Completed outside the window, a failed row, or an imported one: not in force.
    expect(
      lastQuery.matches(
        grabRow({ completedAt: new Date(Date.now() - 7 * hour) }),
      ),
    ).toBe(false);
    expect(lastQuery.matches(grabRow({ failed: true }))).toBe(false);
    expect(
      lastQuery.matches(
        grabRow({
          completedAt: new Date(),
          postProcessDestinationPath: "/library/x",
        }),
      ),
    ).toBe(false);
  });

  it("is null without a row, whole-show for a label, ranged for a span", async () => {
    rows = [];
    expect(await activeShowGrabCover(1)).toBeNull();

    rows = [{ mediaId: 1, releaseTitle: "Show.Integrale.MULTi.1080p" }];
    expect((await activeShowGrabCover(1))?.(9)).toBe(true);

    rows = [{ mediaId: 1, releaseTitle: "Show.S01-S03.COMPLETE.1080p" }];
    const cover = await activeShowGrabCover(1);
    expect([cover?.(1), cover?.(3), cover?.(5)]).toEqual([true, true, false]);
  });

  it("has no import grace when post-processing is disabled", async () => {
    postProcessing = false;
    rows = [];
    await activeShowGrabCover(1);
    expect(lastQuery.matches(grabRow({}))).toBe(true);
    expect(lastQuery.matches(grabRow({ completedAt: new Date() }))).toBe(false);
    postProcessing = true;
  });
});
