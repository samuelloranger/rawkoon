/**
 * Route tests for /api/custom-formats.
 *
 * Uses an in-memory stub Kysely client (no database) so the suite is
 * fully isolated and never needs DATABASE_URL. Mirrors the downloadsScanner
 * pattern: top-level mock.module() + describe.serial().
 *
 * Auth is controlled by mocking @rawkoon/api/lib/auth (BetterAuth) and
 * the "select users" query — so the REAL requireUser middleware runs but
 * resolves to our injected fake user. This survives test/index.test.ts
 * pre-loading the entire app because mock.module updates live ESM bindings.
 */
import { describe, it, expect, beforeEach, mock } from "bun:test";
import { Hono } from "hono";
import { type FakeQuery, fakeTables } from "../../../test/mocks/kysely";

// ── In-memory stub state ──────────────────────────────────────────────────────

const EPOCH = new Date(0);

let nextId = 1;
let formatRows: Map<
  number,
  {
    id: number;
    name: string;
    conditions: unknown[];
    createdAt: Date;
    updatedAt: Date;
  }
> = new Map();
let simulateDuplicate = false;
let qualityProfileCustomFormatRows: {
  id: number;
  customFormatId: number;
  qualityProfileId: number;
}[] = [];

// ── Auth state ────────────────────────────────────────────────────────────────

type FakeUser = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  isAdmin: boolean | null;
  locale: string | null;
  lastLogin: Date | null;
  createdAt: Date | null;
  lastActivity: Date | null;
  avatarUrl: string | null;
  navPosition: string | null;
} | null;

// The currently-injected user. Set to null to simulate unauthenticated.
let injectedDbUser: FakeUser = null;

// ── Kysely stub ───────────────────────────────────────────────────────────────

type StoredFormat = {
  id: number;
  name: string;
  conditions: unknown[];
  createdAt: Date;
  updatedAt: Date;
};

/** A stored format as the store reads it: snake_case columns. */
const asColumns = (row: StoredFormat) => ({
  id: row.id,
  name: row.name,
  conditions: row.conditions,
  created_at: row.createdAt,
  updated_at: row.updatedAt,
});

/** The conditions parameter of a jsonb write: the one bound as a JSON string. */
const conditionsParam = (q: FakeQuery, index: number) =>
  JSON.parse(String(q.parameters[index])) as unknown[];

const customFormatTables = {
  "select custom_formats": (q: FakeQuery) => {
    if ("id" in q.where) {
      const row = formatRows.get(Number(q.where.id));
      return row ? asColumns(row) : null;
    }
    const rows = [...formatRows.values()];
    if (q.sql.includes('order by "name" asc'))
      rows.sort((a, b) => a.name.localeCompare(b.name));
    return rows.map(asColumns);
  },
  "insert custom_formats": (q: FakeQuery) => {
    if (simulateDuplicate) {
      simulateDuplicate = false;
      throw Object.assign(new Error("Unique constraint failed"), {
        code: "23505",
      });
    }
    const id = nextId++;
    const row = {
      id,
      name: String(q.values.name),
      conditions: conditionsParam(q, 1),
      createdAt: EPOCH,
      updatedAt: EPOCH,
    };
    formatRows.set(id, row);
    return asColumns(row);
  },
  "update custom_formats": (q: FakeQuery) => {
    const id = Number(q.where.id);
    const row = formatRows.get(id);
    if (!row) return null;
    const updated = {
      ...row,
      name: String(q.values.name),
      conditions: conditionsParam(q, 2),
      updatedAt: new Date(),
    };
    formatRows.set(id, updated);
    return asColumns(updated);
  },
  "delete custom_formats": (q: FakeQuery) => {
    const id = Number(q.where.id);
    const row = formatRows.get(id);
    if (!row) return null;
    formatRows.delete(id);
    return { id };
  },
  "select quality_profile_custom_formats": (q: FakeQuery) => ({
    n: qualityProfileCustomFormatRows.filter(
      (r) => r.customFormatId === Number(q.where.custom_format_id),
    ).length,
  }),
};

// ── Top-level mocks ───────────────────────────────────────────────────────────

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select users": async () => injectedDbUser,
    ...customFormatTables,
  }).db,
}));

// Stub Better Auth so requireUser's resolveUser reads from injectedDbUser.
// auth.api.getSession returns a fake session when injectedDbUser is set, or
// null when it's null (→ 401). Uses a stable session user id "stub-user".
mock.module("@rawkoon/api/lib/auth", () => ({
  auth: {
    api: {
      getSession: async () =>
        injectedDbUser ? { user: { id: injectedDbUser.id } } : null,
    },
    handler: async () => new Response("", { status: 404 }),
  },
}));

// ── Lazy-import the route ─────────────────────────────────────────────────────

const { customFormatsRoutes } = await import("./index");

// Mount at /api/custom-formats to drive it through the full paths.
const app = new Hono().route("/api/custom-formats", customFormatsRoutes);

// ── Helpers ───────────────────────────────────────────────────────────────────

const VALID_CONDITION = { type: "source", operator: "equals", value: "WEB-DL" };

const ADMIN_DB_USER: FakeUser = {
  id: "admin-id",
  email: "admin@test.local",
  firstName: "Admin",
  lastName: null,
  isAdmin: true,
  locale: null,
  lastLogin: null,
  createdAt: EPOCH,
  lastActivity: null,
  avatarUrl: null,
  navPosition: null,
};

const REGULAR_DB_USER: FakeUser = {
  id: "user-id",
  email: "user@test.local",
  firstName: "User",
  lastName: null,
  isAdmin: false,
  locale: null,
  lastLogin: null,
  createdAt: EPOCH,
  lastActivity: null,
  avatarUrl: null,
  navPosition: null,
};

function req(path: string, init?: RequestInit) {
  return new Request(`http://localhost${path}`, init);
}

function jsonReq(path: string, method: string, body: unknown) {
  return req(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function createFormat(name: string) {
  const res = await app.request(
    jsonReq("/api/custom-formats", "POST", {
      name,
      conditions: [VALID_CONDITION],
    }),
  );
  return ((await res.json()) as any).custom_format as {
    id: number;
    name: string;
  };
}

// ── Suite ─────────────────────────────────────────────────────────────────────

describe.serial("Custom Formats API", () => {
  beforeEach(() => {
    injectedDbUser = ADMIN_DB_USER;
    nextId = 1;
    formatRows = new Map();
    simulateDuplicate = false;
    qualityProfileCustomFormatRows = [];
  });

  it("POST valid → 201 returns id and snake_case fields", async () => {
    const res = await app.request(
      jsonReq("/api/custom-formats", "POST", {
        name: "WEB-DL",
        conditions: [VALID_CONDITION],
      }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(typeof body.custom_format.id).toBe("number");
    expect(body.custom_format.name).toBe("WEB-DL");
    expect(Array.isArray(body.custom_format.conditions)).toBe(true);
    expect(typeof body.custom_format.created_at).toBe("string");
    expect(typeof body.custom_format.updated_at).toBe("string");
  });

  it("GET / lists formats ordered by name asc", async () => {
    await createFormat("Zebra");
    await createFormat("Alpha");

    const res = await app.request(req("/api/custom-formats"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(Array.isArray(body.custom_formats)).toBe(true);
    expect(body.custom_formats.length).toBe(2);
    expect(body.custom_formats[0].name).toBe("Alpha");
    expect(body.custom_formats[1].name).toBe("Zebra");
  });

  it("PUT :id renames format → 200", async () => {
    const created = await createFormat("Original");

    const res = await app.request(
      jsonReq(`/api/custom-formats/${created.id}`, "PUT", {
        name: "Renamed",
        conditions: [VALID_CONDITION],
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.custom_format.name).toBe("Renamed");
  });

  it("DELETE :id → { deleted: true }", async () => {
    const created = await createFormat("ToDelete");

    const res = await app.request(
      req(`/api/custom-formats/${created.id}`, { method: "DELETE" }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.deleted).toBe(true);
  });

  it("DELETE returns 409 conflict when custom format is in use by a quality profile", async () => {
    const created = await createFormat("InUseFormat");
    qualityProfileCustomFormatRows.push({
      id: 1,
      customFormatId: created.id,
      qualityProfileId: 10,
    });

    const res = await app.request(
      req(`/api/custom-formats/${created.id}`, { method: "DELETE" }),
    );
    expect(res.status).toBe(409);
    const body = (await res.json()) as any;
    expect(body.error).toBe(
      "Cannot delete custom format while quality profiles are using it",
    );
  });

  it("POST with operator_invalid_for_type → 400 with code", async () => {
    const res = await app.request(
      jsonReq("/api/custom-formats", "POST", {
        name: "Bad",
        conditions: [{ type: "source", operator: "matches", value: "x" }],
      }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.error).toBe("operator_invalid_for_type");
  });

  it("returns 401 when unauthenticated", async () => {
    injectedDbUser = null;
    const res = await app.request(req("/api/custom-formats"));
    expect(res.status).toBe(401);
  });

  it("POST returns 403 when non-admin", async () => {
    injectedDbUser = REGULAR_DB_USER;
    const res = await app.request(
      jsonReq("/api/custom-formats", "POST", {
        name: "Nope",
        conditions: [VALID_CONDITION],
      }),
    );
    expect(res.status).toBe(403);
  });

  it("PUT returns 403 when non-admin", async () => {
    const created = await createFormat("Guarded");
    injectedDbUser = REGULAR_DB_USER;
    const res = await app.request(
      jsonReq(`/api/custom-formats/${created.id}`, "PUT", {
        name: "Renamed",
        conditions: [VALID_CONDITION],
      }),
    );
    expect(res.status).toBe(403);
  });

  it("DELETE returns 403 when non-admin", async () => {
    const created = await createFormat("GuardedDel");
    injectedDbUser = REGULAR_DB_USER;
    const res = await app.request(
      req(`/api/custom-formats/${created.id}`, { method: "DELETE" }),
    );
    expect(res.status).toBe(403);
  });

  it("DELETE non-existent id → 404", async () => {
    const res = await app.request(
      req("/api/custom-formats/999999", { method: "DELETE" }),
    );
    expect(res.status).toBe(404);
  });

  it("PUT with invalid conditions → 400 with code", async () => {
    const created = await createFormat("ToBreak");
    const res = await app.request(
      jsonReq(`/api/custom-formats/${created.id}`, "PUT", {
        name: "ToBreak",
        conditions: [{ type: "source", operator: "matches", value: "x" }],
      }),
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toBe("operator_invalid_for_type");
  });

  it("POST duplicate name → 409", async () => {
    await createFormat("Dup");
    simulateDuplicate = true;
    const res = await app.request(
      jsonReq("/api/custom-formats", "POST", {
        name: "Dup",
        conditions: [VALID_CONDITION],
      }),
    );
    expect(res.status).toBe(409);
  });
});
