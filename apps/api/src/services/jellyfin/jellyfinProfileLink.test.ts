import { expect, mock, test } from "bun:test";
import { fakeDb, type FakeQuery } from "../../../test/mocks/prisma8";

const sessions = [
  { id: "provider", userId: "u1", providerId: "jellyfin", userAgent: null },
  { id: "agent", userId: "u1", providerId: null, userAgent: "" },
  { id: "password", userId: "u1", providerId: null, userAgent: "Mozilla" },
  { id: "unmarked", userId: "u1", providerId: null, userAgent: null },
  { id: "second user", userId: "u2", providerId: "jellyfin", userAgent: null },
  { id: "other user", userId: "u3", providerId: "jellyfin", userAgent: null },
];

const { db } = fakeDb({
  BaSession: { all: (q: FakeQuery) => sessions.filter(q.matches) },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));

const { JELLYFIN_SESSION_AGENT_PREFIX } = await import("./jellyfinUsers");
const { jellyfinSessionsOf } = await import("./jellyfinProfileLink");
sessions[1].userAgent = `${JELLYFIN_SESSION_AGENT_PREFIX} client`;

const ids = async (userIds: string | string[]) =>
  (await jellyfinSessionsOf(db, userIds).all()).map((s) => s.id);

test("selects only the marked sessions of the given users", async () => {
  expect(await ids("u1")).toEqual(["provider", "agent"]);
  expect(await ids(["u1", "u2"])).toEqual(["provider", "agent", "second user"]);
  expect(await ids([])).toEqual([]);
});
