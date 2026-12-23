import { describe, expect, it, mock } from "bun:test";
import { fakeDb, type FakeQuery } from "../../../test/mocks/prisma8";

type ChannelRow = {
  id: number;
  userId: string;
  type: string;
  label: string;
  config: unknown;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
};

const rows: ChannelRow[] = [
  {
    id: 1,
    userId: "u1",
    type: "ntfy",
    label: "Phone",
    config: {},
    enabled: true,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  },
];
let writes: Record<string, unknown>[] = [];

const { db } = fakeDb({
  NotificationChannel: {
    first: (q: FakeQuery) => rows.find(q.matches) ?? null,
    updateAll: (data: Record<string, unknown>, q: FakeQuery) => {
      writes.push(data);
      const hit = rows.filter(q.matches);
      for (const row of hit) Object.assign(row, data);
      return hit.length;
    },
  },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));

const { updateChannel } = await import("./notificationChannels");

describe("updateChannel", () => {
  it("returns the channel for an empty patch, stamping updatedAt", async () => {
    writes = [];
    const before = rows[0]?.updatedAt.getTime();
    const channel = await updateChannel(1, "u1", {});
    expect(channel?.id).toBe(1);
    expect(writes[0]?.updatedAt).toBeInstanceOf(Date);
    expect((writes[0]?.updatedAt as Date).getTime()).toBeGreaterThan(
      before ?? 0,
    );
  });

  it("updates only the owner's channel, and answers null for anyone else's", async () => {
    writes = [];
    expect(await updateChannel(1, "other", { label: "Hijack" })).toBeNull();
    expect(rows[0]?.label).toBe("Phone");
    const channel = await updateChannel(1, "u1", { label: "Laptop" });
    expect(String(channel?.label)).toBe("Laptop");
  });
});
