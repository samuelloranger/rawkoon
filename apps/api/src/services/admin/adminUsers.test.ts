import { beforeEach, describe, expect, it, mock } from "bun:test";
import { type FakeQuery, fakeTables } from "../../../test/mocks/kysely";

type Row = Record<string, unknown>;
const findUser = mock(async (): Promise<Row | null> => null);
const findOtherAdmin = mock(async (): Promise<Row | null> => null);
const updateUser = mock(async (q: FakeQuery) => ({ id: "u1", ...q.values }));
const removeUser = mock(async (): Promise<Row | null> => ({ id: "u1" }));
const invitationFind = mock(async (): Promise<Row | null> => null);
// A guarded update answers with the row it changed, or nothing when it lost the race.
const invitationUpdate = mock(
  async (_q: FakeQuery): Promise<Row | null> => ({
    id: 1,
  }),
);

const { db, queries } = fakeTables({
  "select users": (q) => ("id !=" in q.where ? findOtherAdmin() : findUser()),
  "update users": updateUser,
  "delete users": removeUser,
  "select invitations": invitationFind,
  "update invitations": invitationUpdate,
});
mock.module("@rawkoon/api/db/kysely", () => ({ db }));

const { setUserRole, deleteUser } = await import("./adminUsers");
const { regenerateInvitation, revokeInvitation } = await import(
  "./adminInvitations"
);

beforeEach(() => {
  for (const m of [
    findUser,
    findOtherAdmin,
    updateUser,
    removeUser,
    invitationFind,
    invitationUpdate,
  ]) {
    m.mockClear();
  }
  queries.length = 0;
  findUser.mockImplementation(async () => null);
  findOtherAdmin.mockImplementation(async () => null);
  removeUser.mockImplementation(async () => ({ id: "u1" }));
  invitationFind.mockImplementation(async () => null);
  invitationUpdate.mockImplementation(async () => ({ id: 1 }));
});

describe("setUserRole", () => {
  it("reports a missing user", async () => {
    expect(await setUserRole("u1", true)).toEqual({ kind: "not_found" });
  });

  it("refuses to demote the last admin", async () => {
    findUser.mockImplementation(async () => ({ id: "u1", isAdmin: true }));
    expect(await setUserRole("u1", false)).toEqual({ kind: "last_admin" });
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("takes the advisory lock before counting admins", async () => {
    findUser.mockImplementation(async () => ({ id: "u1", isAdmin: true }));
    findOtherAdmin.mockImplementation(async () => ({ id: "u2" }));
    await setUserRole("u1", false);
    expect(queries[0]!.sql).toContain("pg_advisory_xact_lock");
  });

  it("demotes an admin when another one remains", async () => {
    findUser.mockImplementation(async () => ({ id: "u1", isAdmin: true }));
    findOtherAdmin.mockImplementation(async () => ({ id: "u2" }));
    const result = await setUserRole("u1", false);
    expect(result.kind).toBe("updated");
  });
});

describe("deleteUser", () => {
  it("reports not_found when the row vanished before the delete", async () => {
    findUser.mockImplementation(async () => ({
      id: "u1",
      email: "a@b.c",
    }));
    removeUser.mockImplementation(async () => null);
    expect(await deleteUser("u1")).toEqual({ kind: "not_found" });
  });

  it("returns the deleted email", async () => {
    findUser.mockImplementation(async () => ({
      id: "u1",
      email: "a@b.c",
    }));
    expect(await deleteUser("u1")).toEqual({ kind: "deleted", email: "a@b.c" });
  });
});

describe("invitation state changes", () => {
  it("rejects non-pending invitations", async () => {
    invitationFind.mockImplementation(async () => ({ status: "revoked" }));
    expect(await regenerateInvitation(1)).toEqual({ kind: "not_pending" });
    expect(await revokeInvitation(1)).toEqual({ kind: "not_pending" });
  });

  it("reports a lost race on the guarded update", async () => {
    invitationFind.mockImplementation(async () => ({ status: "pending" }));
    invitationUpdate.mockImplementation(async () => null);
    expect(await regenerateInvitation(1)).toEqual({ kind: "raced" });
    expect(await revokeInvitation(1)).toEqual({ kind: "raced" });
  });

  it("returns a fresh token on regenerate", async () => {
    invitationFind.mockImplementation(async () => ({ status: "pending" }));
    const result = await regenerateInvitation(1);
    expect(result.kind).toBe("ok");
    expect(invitationUpdate.mock.calls.at(-1)?.[0].where).toMatchObject({
      id: 1,
      status: "pending",
    });
  });
});
