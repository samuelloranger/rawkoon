import { describe, expect, it, mock } from "bun:test";
import { encrypt } from "@rawkoon/api/services/crypto";
import { fakeDb, type FakeQuery } from "./mocks/prisma8";

// The webhook token is read from media settings row 1; a pending grab is looked up by exact hash.
let storedToken: string | null = null;
let pendingLookup: FakeQuery | null = null;
const { db } = fakeDb({
  MediaSettings: {
    first: async (q: FakeQuery) => {
      expect(q.eq.id).toBe(1);
      return { downloadHookToken: storedToken };
    },
  },
  DownloadHistory: {
    first: async (q: FakeQuery) => {
      pendingLookup = q;
      return null;
    },
  },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));

const { verifyHookToken } = await import(
  "@rawkoon/api/services/downloadClient/hookToken"
);
const { hasPendingDownloadForHash } = await import(
  "@rawkoon/api/services/downloadClient/hookState"
);

const TOKEN = "t".repeat(43);
const H = "ab".repeat(20);

describe("verifyHookToken", () => {
  it("accepts the stored token and rejects anything else", async () => {
    storedToken = encrypt(TOKEN);
    expect(await verifyHookToken(TOKEN)).toBe(true);
    expect(await verifyHookToken("u".repeat(43))).toBe(false);
    expect(await verifyHookToken(null)).toBe(false);
    storedToken = null;
    expect(await verifyHookToken(TOKEN)).toBe(false);
  });
});

describe("hasPendingDownloadForHash", () => {
  it("counts only a live grab whose hash matches exactly", async () => {
    await hasPendingDownloadForHash(H);
    const row = (over: Record<string, unknown>) => ({
      torrentHash: H,
      completedAt: null,
      failed: false,
      ...over,
    });
    expect(pendingLookup!.matches(row({}))).toBe(true);
    expect(pendingLookup!.matches(row({ torrentHash: H.toUpperCase() }))).toBe(
      false,
    );
    expect(pendingLookup!.matches(row({ completedAt: new Date() }))).toBe(
      false,
    );
    expect(pendingLookup!.matches(row({ failed: true }))).toBe(false);
  });
});
