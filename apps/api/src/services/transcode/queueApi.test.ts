import { describe, expect, it, mock } from "bun:test";
import { fakeTables } from "../../../test/mocks/kysely";

let status = "queued";
const cancelled: number[] = [];
let ticks = 0;
const settingsRow: Record<string, unknown> = {
  paused: false,
  window_enabled: true,
  window_start: "01:00",
  window_end: "08:00",
  ssim_threshold: 0.97,
  ssim_clip_min: 0.95,
  cpu_threads: null,
};
mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select transcode_jobs": () => ({ status }),
    // The dispatcher claims the row between our read and our write.
    "update transcode_jobs": (q) => {
      status = "running";
      return q.where.status === status ? { id: 1 } : null;
    },
    "insert transcode_settings": () => settingsRow,
    "update transcode_settings": (q) => {
      for (const [k, v] of Object.entries(q.values))
        if (v !== undefined) Object.assign(settingsRow, { [k]: v });
      return { id: 1 };
    },
  }).db,
}));
mock.module("@rawkoon/api/services/transcode/index", () => ({
  transcodeDispatcher: {
    cancel: (id: number) => {
      cancelled.push(id);
      return true;
    },
    live: () => null,
    tick: async () => {
      ticks++;
    },
  },
}));

const { cancelOrRemove, updateQueueSettings } = await import(
  "@rawkoon/api/services/transcode/queueApi"
);

describe("cancelOrRemove", () => {
  it("cancels the running job when the dispatcher claimed it mid-request", async () => {
    expect(await cancelOrRemove(5)).toBe("cancelled");
    expect(cancelled).toEqual([5]);
  });
});

describe("updateQueueSettings", () => {
  it("kicks the dispatcher when the run window is turned off", async () => {
    ticks = 0;
    await updateQueueSettings({ window_enabled: false });
    await new Promise((r) => setTimeout(r, 0));
    expect(ticks).toBe(1);
  });

  it("kicks the dispatcher when the queue is resumed", async () => {
    ticks = 0;
    await updateQueueSettings({ paused: false });
    await new Promise((r) => setTimeout(r, 0));
    expect(ticks).toBe(1);
  });

  it("leaves the dispatcher alone for threshold changes", async () => {
    ticks = 0;
    await updateQueueSettings({ ssim_threshold: 0.98 });
    await new Promise((r) => setTimeout(r, 0));
    expect(ticks).toBe(0);
  });
});
