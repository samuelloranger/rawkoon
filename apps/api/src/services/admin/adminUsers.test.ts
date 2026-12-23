import { beforeEach, describe, expect, it, mock } from "bun:test";
import { fakeDb, type FakeQuery } from "../../../test/mocks/prisma8";

type Row = Record<string, unknown>;
const userFindFirst = mock(async (_a: unknown): Promise<Row | null> => null);
const userCount = mock(async (_a: unknown) => 0);
const userUpdate = mock(async (a: { data: Row }) => ({ id: "u1", ...a.data }));
const userDeleteMany = mock(async (_a: unknown) => ({ count: 1 }));
const invitationFindFirst = mock(
  async (_q: FakeQuery): Promise<Row | null> => null,
);
// updateAndCount hands the handler the data and the query, and reads a count back.
const invitationUpdateMany = mock(
  async (_data: unknown, _q: FakeQuery) => 1,
);

const executeRaw = mock(async (..._a: unknown[]) => 1);
const prismaMock: Record<string, unknown> = {
  $executeRaw: executeRaw,
  $transaction: async (fn: (tx: unknown) => unknown) => fn(prismaMock),
};
mock.module("@rawkoon/api/db", () => ({
  prisma: Object.assign(prismaMock, {
    user: {
      findFirst: userFindFirst,
      count: userCount,
      update: userUpdate,
      deleteMany: userDeleteMany,
    },
  }),
}));

const { db } = fakeDb({
  Invitation: {
    first: (q: FakeQuery) => invitationFindFirst(q),
    updateAll: invitationUpdateMany,
  },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));

const { setUserRole, deleteUser } = await import("./adminUsers");
const { regenerateInvitation, revokeInvitation } = await import(
  "./adminInvitations"
);

beforeEach(() => {
  for (const m of [
    executeRaw,
    userFindFirst,
    userCount,
    userUpdate,
    userDeleteMany,
    invitationFindFirst,
    invitationUpdateMany,
  ]) {
    m.mockClear();
  }
  userFindFirst.mockImplementation(async () => null);
  userCount.mockImplementation(async () => 0);
  userDeleteMany.mockImplementation(async () => ({ count: 1 }));
  invitationFindFirst.mockImplementation(async () => null);
  invitationUpdateMany.mockImplementation(async () => 1);
});

describe("setUserRole", () => {
  it("reports a missing user", async () => {
    expect(await setUserRole("u1", true)).toEqual({ kind: "not_found" });
  });

  it("refuses to demote the last admin", async () => {
    userFindFirst.mockImplementation(async () => ({ id: "u1", isAdmin: true }));
    expect(await setUserRole("u1", false)).toEqual({ kind: "last_admin" });
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it("takes the advisory lock before counting admins", async () => {
    userFindFirst.mockImplementation(async () => ({ id: "u1", isAdmin: true }));
    userCount.mockImplementation(async () => 1);
    await setUserRole("u1", false);
    expect(executeRaw).toHaveBeenCalledTimes(1);
  });

  it("demotes an admin when another one remains", async () => {
    userFindFirst.mockImplementation(async () => ({ id: "u1", isAdmin: true }));
    userCount.mockImplementation(async () => 1);
    const result = await setUserRole("u1", false);
    expect(result.kind).toBe("updated");
  });
});

describe("deleteUser", () => {
  it("reports not_found when the row vanished before the delete", async () => {
    userFindFirst.mockImplementation(async () => ({
      id: "u1",
      email: "a@b.c",
    }));
    userDeleteMany.mockImplementation(async () => ({ count: 0 }));
    expect(await deleteUser("u1")).toEqual({ kind: "not_found" });
  });

  it("returns the deleted email", async () => {
    userFindFirst.mockImplementation(async () => ({
      id: "u1",
      email: "a@b.c",
    }));
    expect(await deleteUser("u1")).toEqual({ kind: "deleted", email: "a@b.c" });
  });
});

describe("invitation state changes", () => {
  it("rejects non-pending invitations", async () => {
    invitationFindFirst.mockImplementation(async () => ({ status: "revoked" }));
    expect(await regenerateInvitation(1)).toEqual({ kind: "not_pending" });
    expect(await revokeInvitation(1)).toEqual({ kind: "not_pending" });
  });

  it("reports a lost race on the guarded update", async () => {
    invitationFindFirst.mockImplementation(async () => ({ status: "pending" }));
    invitationUpdateMany.mockImplementation(async () => 0);
    expect(await regenerateInvitation(1)).toEqual({ kind: "raced" });
    expect(await revokeInvitation(1)).toEqual({ kind: "raced" });
  });

  it("returns a fresh token on regenerate", async () => {
    invitationFindFirst.mockImplementation(async () => ({ status: "pending" }));
    const result = await regenerateInvitation(1);
    expect(result.kind).toBe("ok");
  });
});
