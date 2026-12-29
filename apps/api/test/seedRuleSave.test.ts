import { describe, it, expect, mock, afterAll } from "bun:test";
import { type FakeQuery, fakeTables } from "./mocks/kysely";

type Rule = {
  id: number;
  indexer_name: string;
  ratio: number | null;
  seed_time_mins: number | null;
};
const store = new Map<string, Rule>();

// Like the real table: an insert for a name already there is a unique violation unless it upserts.
const insertRule = async (q: FakeQuery) => {
  const name = q.values.indexer_name as string;
  await Promise.resolve();
  const cur = store.get(name);
  if (cur && !/on conflict/.test(q.sql))
    throw new Error("Unique constraint failed");
  const next: Rule = {
    id: cur?.id ?? store.size + 1,
    indexer_name: name,
    ratio: (q.values.ratio as number | null) ?? null,
    seed_time_mins: (q.values.seed_time_mins as number | null) ?? null,
  };
  store.set(name, next);
  return next;
};

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select users": async () => ({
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
    // findFirst by name finds nothing, as before: both first saves race to insert.
    "select indexer_seed_rule": async () => null,
    "insert indexer_seed_rule": insertRule,
  }).db,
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
