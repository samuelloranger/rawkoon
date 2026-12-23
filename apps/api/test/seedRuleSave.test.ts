import { describe, it, expect, mock, afterAll } from "bun:test";
import { fakeDb, type FakeQuery } from "../test/mocks/prisma8";

type Rule = {
  indexerName: string;
  ratio: number | null;
  seedTimeMins: number | null;
};
const store = new Map<string, Rule>();

// Like the real table: upserts on indexerName insert or update one row per name.
const { db } = fakeDb({
  IndexerSeedRule: {
    first: async (q: FakeQuery) => [...store.values()].find(q.matches) ?? null,
    upsert: async (args: { create: Rule; update: Partial<Rule> }) => {
      await Promise.resolve();
      const key = args.create.indexerName;
      const cur = store.get(key);
      const next = cur ? { ...cur, ...args.update } : args.create;
      store.set(key, next);
      return next;
    },
  },
});
mock.module("@rawkoon/api/db/client", () => ({ db }));

mock.module("@rawkoon/api/db", () => ({
  prisma: {
    user: {
      findUnique: async () => ({
        id: "u1",
        email: "test@example.com",
        firstName: "Test",
        lastName: "User",
        isAdmin: true,
        locale: null,
        lastLogin: null,
        createdAt: null,
        lastActivity: null,
        avatarUrl: null,
        navPosition: null,
      }),
    },
  },
}));
mock.module("@rawkoon/api/lib/auth", () => ({
  auth: {
    api: { getSession: async () => ({ user: { id: "u1" } }) },
    handler: async () => new Response("", { status: 404 }),
  },
  refreshOidcProviders: () => {},
}));

const { downloadsRoutes } = await import("@rawkoon/api/routes/downloads");

afterAll(() => mock.restore());

const put = (ratio: number) =>
  downloadsRoutes.request(
    new Request("http://localhost/seed-rules/NewTracker", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ratio, seed_time_mins: null }),
    }),
  );

describe("PUT /seed-rules/:indexer", () => {
  it("lets two concurrent first saves for one indexer both succeed", async () => {
    const [a, b] = await Promise.all([put(1), put(2)]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(store.size).toBe(1);
  });
});
