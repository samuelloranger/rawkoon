import { describe, it, expect, beforeEach, mock } from "bun:test";
import { type FakeQuery, fakeTables } from "./mocks/kysely";

// Retention pass over activity_logs. The row count is unbounded without it, and
// the only thing that keeps the table small is the createdAt cutoff — so that
// cutoff (30 days) and the fact that a delete actually runs are what matter.

const state: {
  deleteArgs: FakeQuery[];
  deletedCount: number;
  fail: boolean;
} = {
  deleteArgs: [],
  deletedCount: 0,
  fail: false,
};

// The delete answers with one row per deleted row, which is what numDeletedRows counts.
mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "delete activity_logs": (q) => {
      if (state.fail) throw new Error("db down");
      state.deleteArgs.push(q);
      return Array.from({ length: state.deletedCount }, () => ({}));
    },
  }).db,
}));

const { cleanupOldActivityLogs } = await import(
  "@rawkoon/api/workers/cleanupNotifications"
);

describe("cleanupOldActivityLogs", () => {
  beforeEach(() => {
    state.deleteArgs = [];
    state.deletedCount = 0;
    state.fail = false;
  });

  it("deletes rows older than 30 days and returns the count", async () => {
    state.deletedCount = 58_000;
    const before = Date.now();
    const count = await cleanupOldActivityLogs();
    const after = Date.now();

    expect(count).toBe(58_000);
    expect(state.deleteArgs).toHaveLength(1);

    const cutoff = state.deleteArgs[0]?.where["created_at <"] as Date;
    const cutoffMs = new Date(cutoff).getTime();
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    // Cutoff is ~30 days before now (allow the test's own execution window).
    expect(cutoffMs).toBeGreaterThanOrEqual(before - thirtyDaysMs - 1000);
    expect(cutoffMs).toBeLessThanOrEqual(after - thirtyDaysMs + 1000);
  });

  it("returns 0 and does not throw when the delete fails", async () => {
    state.deleteArgs = [];
    // Force the delete to fail for this one call.
    state.fail = true;

    const count = await cleanupOldActivityLogs();
    expect(count).toBe(0);

    state.fail = false;
  });
});
