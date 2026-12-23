import { describe, expect, it, mock } from "bun:test";
import { fakeDb, type FakeQuery } from "./mocks/prisma8";

// A torrent another live row, or an adopted one, still needs must never be released.
let captured: FakeQuery | null = null;
const { db } = fakeDb({
  DownloadHistory: {
    all: async (q: FakeQuery) => {
      captured = q;
      return [];
    },
  },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));

const { protectedHashes } = await import(
  "@rawkoon/api/services/seeding/seedSweep"
);

const H = "ab".repeat(20);
const row = (over: Record<string, unknown>) => ({
  id: 1,
  torrentHash: H,
  failed: false,
  seedReleasedAt: null,
  seedReleaseReason: null,
  ...over,
});

describe("protectedHashes", () => {
  it("protects a live row of a listed hash, ignoring case, unless that row is the excluded grab", async () => {
    await protectedHashes([H], [5]);
    const matches = (r: Record<string, unknown>) => captured!.matches(r);
    expect(matches(row({ torrentHash: H.toUpperCase() }))).toBe(true);
    expect(matches(row({ id: 5 }))).toBe(false);
    expect(matches(row({ id: 5, seedReleaseReason: "adopted" }))).toBe(true);
    expect(matches(row({ failed: true }))).toBe(false);
    expect(matches(row({ seedReleasedAt: new Date() }))).toBe(false);
    expect(matches(row({ torrentHash: "cd".repeat(20) }))).toBe(false);
  });

  it("protects every live row of the hash when no id is excluded", async () => {
    await protectedHashes([H], []);
    expect(captured!.matches(row({ id: 5 }))).toBe(true);
  });
});
