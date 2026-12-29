import { describe, expect, it, mock } from "bun:test";
import { type FakeQuery, fakeTables } from "../../../test/mocks/kysely";

const deleteSessions = mock((_q: FakeQuery) => []);
mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select users": () => ({ password_hash: "hash" }),
    "update users": () => ({ id: "u1" }),
    "delete ba_sessions": deleteSessions,
  }).db,
}));
mock.module("@rawkoon/api/utils/password", () => ({
  hashPassword: async () => "new-hash",
  verifyPassword: async () => true,
}));

const { changeUserPassword } = await import("./passwordChange");

describe("changeUserPassword", () => {
  it("revokes other sessions but keeps the one making the change", async () => {
    await changeUserPassword("u1", "old", "new", "s1");
    expect(deleteSessions.mock.calls[0]![0].where).toEqual({
      user_id: "u1",
      "id !=": "s1",
    });
  });
});
