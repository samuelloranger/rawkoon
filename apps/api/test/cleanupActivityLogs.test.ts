import { describe, it, expect, beforeEach, mock } from "bun:test";
import { fakeDb, type FakeQuery } from "./mocks/prisma8";

// Retention pass over activity_logs. The row count is unbounded without it, and
// the only thing that keeps the table small is the createdAt cutoff — so that
// cutoff (30 days) and the fact that a delete actually runs are what matter.

const state: {
  deleteQueries: FakeQuery[];
  deletedCount: number;
  fail: boolean;
} = {
  deleteQueries: [],
  deletedCount: 0,
  fail: false,
};

const { db } = fakeDb({
  ActivityLog: {
    deleteAll: (q: FakeQuery) => {
      if (state.fail) throw new Error("db down");
      state.deleteQueries.push(q);
      return state.deletedCount;
    },
  },
});

mock.module("@rawkoon/api/db/client", () => ({ db }));

const { cleanupOldActivityLogs } = await import(
  "@rawkoon/api/workers/cleanupNotifications"
);

describe("cleanupOldActivityLogs", () => {
  beforeEach(() => {
    state.deleteQueries = [];
    state.deletedCount = 0;
    state.fail = false;
  });

  it("deletes rows older than 30 days and returns the count", async () => {
    state.deletedCount = 58_000;
    const before = Date.now();
    const count = await cleanupOldActivityLogs();
    const after = Date.now();

    expect(count).toBe(58_000);
    expect(state.deleteQueries).toHaveLength(1);

    // The only filter is the createdAt cutoff: `createdAt < cutoff`.
    const [filter] = state.deleteQueries[0].state.filters;
    const cutoff = filter.right.value as Date;
    const cutoffMs = new Date(cutoff).getTime();
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    // Cutoff is ~30 days before now (allow the test's own execution window).
    expect(cutoffMs).toBeGreaterThanOrEqual(before - thirtyDaysMs - 1000);
    expect(cutoffMs).toBeLessThanOrEqual(after - thirtyDaysMs + 1000);
  });

  it("returns 0 and does not throw when the delete fails", async () => {
    // Force the delete to throw for this one call.
    state.fail = true;

    const count = await cleanupOldActivityLogs();
    expect(count).toBe(0);
  });
});
