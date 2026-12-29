/**
 * Route tests for /api/quality-profiles.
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

let nextProfileId = 1;
let nextFormatId = 100;
let nextAssignmentId = 1;

type CfRow = {
  id: number;
  name: string;
  conditions: unknown[];
  createdAt: Date;
  updatedAt: Date;
};

type AssignmentRow = {
  id: number;
  qualityProfileId: number;
  customFormatId: number;
  score: number;
  required: boolean;
  forbidden: boolean;
};

/** A quality_profiles row with its snake_case columns. */
type ProfileRow = Record<string, unknown> & { id: number };

let profileRows: Map<number, ProfileRow> = new Map();
let assignmentRows: AssignmentRow[] = [];
let formatRows: Map<number, CfRow> = new Map();

let simulateProfileDuplicate = false;
let simulateFkError = false;

// ── Auth state ────────────────────────────────────────────────────────────────

type FakeDbUser = {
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

let injectedDbUser: FakeDbUser = null;

// ── Helpers ───────────────────────────────────────────────────────────────────

const formatColumns = (row: CfRow) => ({
  id: row.id,
  name: row.name,
  conditions: row.conditions,
  created_at: row.createdAt,
  updated_at: row.updatedAt,
});

const assignmentColumns = (row: AssignmentRow) => ({
  id: row.id,
  quality_profile_id: row.qualityProfileId,
  custom_format_id: row.customFormatId,
  score: row.score,
  required: row.required,
  forbidden: row.forbidden,
});

/** A multi-row insert: the parameters, grouped by row. */
function insertedRows(q: FakeQuery, width: number): unknown[][] {
  const rows: unknown[][] = [];
  for (let i = 0; i < q.parameters.length; i += width)
    rows.push(q.parameters.slice(i, i + width));
  return rows;
}

const qualityProfileTables = {
  "select quality_profiles": (q: FakeQuery) => {
    if ("id" in q.where) return profileRows.get(Number(q.where.id)) ?? null;
    const ids = q.where["id in"] as number[] | undefined;
    const rows = [...profileRows.values()].filter(
      (row) => !ids || ids.includes(row.id),
    );
    if (q.sql.includes('order by "name" asc'))
      rows.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return rows;
  },
  "insert quality_profiles": (q: FakeQuery) => {
    if (simulateProfileDuplicate) {
      simulateProfileDuplicate = false;
      throw Object.assign(new Error("Unique constraint failed"), {
        code: "23505",
      });
    }
    const id = nextProfileId++;
    const row: ProfileRow = {
      ...q.values,
      id,
      created_at: EPOCH,
      updated_at: new Date(),
    };
    profileRows.set(id, row);
    return row;
  },
  "update quality_profiles": (q: FakeQuery) => {
    const id = Number(q.where.id);
    const row = profileRows.get(id);
    if (!row) return null;
    profileRows.set(id, { ...row, ...q.values, updated_at: new Date() });
    return { id };
  },
  "delete quality_profiles": (q: FakeQuery) => {
    const id = Number(q.where.id);
    if (!profileRows.has(id)) return null;
    profileRows.delete(id);
    return { id };
  },
  "select quality_profile_custom_formats": (q: FakeQuery) => {
    const ids =
      (q.where["quality_profile_id in"] as number[] | undefined) ?? [];
    return assignmentRows
      .filter((row) => ids.includes(row.qualityProfileId))
      .sort((a, b) => a.id - b.id)
      .map(assignmentColumns);
  },
  "insert quality_profile_custom_formats": (q: FakeQuery) => {
    if (simulateFkError) {
      simulateFkError = false;
      throw Object.assign(new Error("FK constraint failed"), {
        code: "23503",
      });
    }
    // Columns: quality_profile_id, custom_format_id, score, required, forbidden.
    for (const [
      qualityProfileId,
      customFormatId,
      score,
      required,
      forbidden,
    ] of insertedRows(q, 5))
      assignmentRows.push({
        id: nextAssignmentId++,
        qualityProfileId: Number(qualityProfileId),
        customFormatId: Number(customFormatId),
        score: Number(score),
        required: required === true,
        forbidden: forbidden === true,
      });
    return null;
  },
  "delete quality_profile_custom_formats": (q: FakeQuery) => {
    const id = Number(q.where.quality_profile_id);
    assignmentRows = assignmentRows.filter((a) => a.qualityProfileId !== id);
    return null;
  },
  "select custom_formats": (q: FakeQuery) => {
    const ids = (q.where["id in"] as number[] | undefined) ?? [];
    return [...formatRows.values()]
      .filter((row) => ids.includes(row.id))
      .map(formatColumns);
  },
  "select library_media": () => ({ n: 0 }),
};

// ── Top-level mocks ───────────────────────────────────────────────────────────

mock.module("@rawkoon/api/db/kysely", () => ({
  db: fakeTables({
    "select users": async () => injectedDbUser,
    ...qualityProfileTables,
  }).db,
}));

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

const { qualityProfilesRoutes } = await import("./index");

// Mount at /api/quality-profiles to drive it through the full paths.
const app = new Hono().route("/api/quality-profiles", qualityProfilesRoutes);

// ── Helpers ───────────────────────────────────────────────────────────────────

const ADMIN_DB_USER: FakeDbUser = {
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

const REGULAR_DB_USER: FakeDbUser = {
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

const BASE_PROFILE = {
  name: "Test Profile",
  min_resolution: 1080,
  preferred_sources: ["WEB-DL"],
  preferred_codecs: ["H.264"],
  require_hdr: false,
  prefer_hdr: false,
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

function seedCustomFormat(name: string): CfRow {
  const id = nextFormatId++;
  const row: CfRow = {
    id,
    name,
    conditions: [{ type: "source", operator: "equals", value: "WEB-DL" }],
    createdAt: EPOCH,
    updatedAt: EPOCH,
  };
  formatRows.set(id, row);
  return row;
}

async function createProfile(overrides: Record<string, unknown> = {}) {
  const res = await app.request(
    jsonReq("/api/quality-profiles", "POST", {
      ...BASE_PROFILE,
      ...overrides,
    }),
  );
  return ((await res.json()) as any).profile as { id: number; name: string };
}

// ── Suite ─────────────────────────────────────────────────────────────────────

describe.serial("Quality Profiles API", () => {
  beforeEach(() => {
    injectedDbUser = ADMIN_DB_USER;
    nextProfileId = 1;
    nextFormatId = 100;
    nextAssignmentId = 1;
    profileRows = new Map();
    assignmentRows = [];
    formatRows = new Map();
    simulateProfileDuplicate = false;
    simulateFkError = false;
  });

  it("POST basic profile → 201 with min_seeders default 0 and empty custom_formats", async () => {
    const res = await app.request(
      jsonReq("/api/quality-profiles", "POST", BASE_PROFILE),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    const p = body.profile;
    expect(typeof p.id).toBe("number");
    expect(p.name).toBe("Test Profile");
    expect(p.min_seeders).toBe(0);
    expect(Array.isArray(p.custom_formats)).toBe(true);
    expect(p.custom_formats.length).toBe(0);
    expect(p.preferred_search_language).toBeNull();
  });

  it("POST with preferred_search_language → stored and returned", async () => {
    const res = await app.request(
      jsonReq("/api/quality-profiles", "POST", {
        ...BASE_PROFILE,
        name: "FR Search",
        preferred_search_language: "fr",
      }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body.profile.preferred_search_language).toBe("fr");
  });

  it("POST with invalid preferred_search_language → 400", async () => {
    const res = await app.request(
      jsonReq("/api/quality-profiles", "POST", {
        ...BASE_PROFILE,
        preferred_search_language: "VFQ",
      }),
    );
    expect(res.status).toBe(400);
  });

  it("POST with min_seeders + custom_format assignment → 201, correct values in GET", async () => {
    const fmt = seedCustomFormat("WEB-DL Format");
    const res = await app.request(
      jsonReq("/api/quality-profiles", "POST", {
        ...BASE_PROFILE,
        name: "Seeded Profile",
        min_seeders: 3,
        custom_formats: [
          {
            custom_format_id: fmt.id,
            score: 200,
            required: false,
            forbidden: true,
          },
        ],
      }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    const p = body.profile;
    expect(p.min_seeders).toBe(3);
    expect(p.custom_formats.length).toBe(1);
    expect(p.custom_formats[0].custom_format_id).toBe(fmt.id);
    expect(p.custom_formats[0].name).toBe("WEB-DL Format");
    expect(p.custom_formats[0].score).toBe(200);
    expect(p.custom_formats[0].required).toBe(false);
    expect(p.custom_formats[0].forbidden).toBe(true);

    // Verify GET list also reflects the data
    const listRes = await app.request(req("/api/quality-profiles"));
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as any;
    const found = listBody.profiles.find((x: any) => x.id === p.id);
    expect(found).toBeDefined();
    expect(found.min_seeders).toBe(3);
    expect(found.custom_formats[0].score).toBe(200);
    expect(found.custom_formats[0].forbidden).toBe(true);
  });

  it("POST with unknown custom_format_id → 400 unknown custom_format_id", async () => {
    simulateFkError = true;
    const res = await app.request(
      jsonReq("/api/quality-profiles", "POST", {
        ...BASE_PROFILE,
        name: "Bad Format Profile",
        custom_formats: [{ custom_format_id: 999999, score: 1 }],
      }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.error).toContain("unknown custom_format_id");
  });

  it("PUT with custom_formats: [] → clears assignments, min_seeders change persists", async () => {
    const fmt = seedCustomFormat("ClearMe");
    const profile = await createProfile({
      name: "Update Profile",
      min_seeders: 5,
      custom_formats: [{ custom_format_id: fmt.id, score: 100 }],
    });

    const putRes = await app.request(
      jsonReq(`/api/quality-profiles/${profile.id}`, "PUT", {
        ...BASE_PROFILE,
        name: "Update Profile",
        min_seeders: 10,
        custom_formats: [],
      }),
    );
    expect(putRes.status).toBe(200);
    const putBody = (await putRes.json()) as any;
    expect(putBody.profile.min_seeders).toBe(10);
    expect(putBody.profile.custom_formats.length).toBe(0);

    // Confirm via GET list
    const listRes = await app.request(req("/api/quality-profiles"));
    const listBody = (await listRes.json()) as any;
    const found = listBody.profiles.find((x: any) => x.id === profile.id);
    expect(found.min_seeders).toBe(10);
    expect(found.custom_formats.length).toBe(0);
  });

  it("PUT omitting custom_formats leaves assignments untouched", async () => {
    const fmt = seedCustomFormat("Sticky");
    const profile = await createProfile({
      name: "Sticky Profile",
      custom_formats: [{ custom_format_id: fmt.id, score: 50 }],
    });

    // PUT without custom_formats field
    const putRes = await app.request(
      jsonReq(`/api/quality-profiles/${profile.id}`, "PUT", {
        ...BASE_PROFILE,
        name: "Sticky Profile",
      }),
    );
    expect(putRes.status).toBe(200);
    const putBody = (await putRes.json()) as any;
    // Assignments should be preserved (route only touches when custom_formats is provided)
    expect(putBody.profile.custom_formats.length).toBe(1);
    expect(putBody.profile.custom_formats[0].score).toBe(50);
  });

  it("POST duplicate name → 409", async () => {
    await createProfile({ name: "Dup" });
    simulateProfileDuplicate = true;
    const res = await app.request(
      jsonReq("/api/quality-profiles", "POST", {
        ...BASE_PROFILE,
        name: "Dup",
      }),
    );
    expect(res.status).toBe(409);
  });

  it("returns 401 when unauthenticated", async () => {
    injectedDbUser = null;
    const res = await app.request(req("/api/quality-profiles"));
    expect(res.status).toBe(401);
  });

  it("POST returns 403 when non-admin", async () => {
    injectedDbUser = REGULAR_DB_USER;
    const res = await app.request(
      jsonReq("/api/quality-profiles", "POST", BASE_PROFILE),
    );
    expect(res.status).toBe(403);
  });
});
