import { describe, expect, it, mock } from "bun:test";
import { fakeDb, type FakeQuery } from "../../../test/mocks/prisma8";

const sessionDeleteMany = mock(async (_q: FakeQuery) => 0);
const { db } = fakeDb({
  User: {
    first: async () => ({ id: "u1", passwordHash: "hash" }),
    updateFirst: async () => ({}),
  },
  BaAccount: { updateAll: async () => 1 },
  BaSession: { deleteAll: sessionDeleteMany },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));
mock.module("@rawkoon/api/utils/password", () => ({
  hashPassword: async () => "new-hash",
  verifyPassword: async () => true,
}));

const { changeUserPassword } = await import("./passwordChange");

describe("changeUserPassword", () => {
  it("revokes other sessions but keeps the one making the change", async () => {
    await changeUserPassword("u1", "old", "new", "s1");
    expect(sessionDeleteMany).toHaveBeenCalledTimes(1);
    const q = sessionDeleteMany.mock.calls[0]?.[0];
    expect(q?.eq).toEqual({ userId: "u1" });
    expect(q?.matches({ id: "s1", userId: "u1" })).toBe(false);
    expect(q?.matches({ id: "s2", userId: "u1" })).toBe(true);
  });

  it("revokes every session when no session is kept", async () => {
    sessionDeleteMany.mockClear();
    await changeUserPassword("u1", "old", "new");
    const q = sessionDeleteMany.mock.calls[0]?.[0];
    expect(q?.eq).toEqual({ userId: "u1" });
    expect(q?.matches({ id: "s1", userId: "u1" })).toBe(true);
  });
});
